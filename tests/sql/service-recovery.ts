import { readFileSync } from 'node:fs';
import { other, owner, setupHandovers } from './handovers';
import { type Db, one, rows } from './setup';

// The only reference to the file. Issue #85 assigns its final name: 00048_customer_service_recovery.sql.
const MIGRATION_PATH = 'supabase/migrations/00048_customer_service_recovery.sql';

/** Orders 1 to 3 in the first restaurant, order 1 in the second. Order 3 has no feedback. */
export async function setupServiceRecovery(db: Db) {
  await setupHandovers(db);
  // Supabase grants these by default, so the migration has to take them away.
  await db.exec(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`);
  const sql = readFileSync(MIGRATION_PATH, 'utf8');
  await db.exec(sql);
  // Applied twice to prove it can be re-run.
  await db.exec(sql);

  const order = async (restaurantId: string, number: number, withFeedback = true) => {
    const { id } = await one(
      db,
      `INSERT INTO orders (restaurant_id, order_number, status, subtotal_paise, total_amount_paise, payment_status)
       VALUES ($1, $2, 'COMPLETED', 50000, 50000, 'SUCCESS') RETURNING id`,
      [restaurantId, number]
    );
    const payment = await one(
      db,
      `INSERT INTO payments (restaurant_id, order_id, amount_paise, method, status, idempotency_key, refunded_amount_paise)
       VALUES ($1, $2, 50000, 'CASH', 'SUCCESS', gen_random_uuid()::text, 1000) RETURNING id`,
      [restaurantId, id]
    );
    await rows(
      db,
      "INSERT INTO payment_refunds (restaurant_id, payment_id, amount_paise, reason, status) VALUES ($1, $2, 1000, 'Seed', 'PROCESSED')",
      [restaurantId, payment.id]
    );
    const feedback = withFeedback
      ? await one(
          db,
          `INSERT INTO feedback (restaurant_id, order_id, overall_rating, food_rating, service_rating, wait_time_rating)
           VALUES ($1, $2, 2, 2, 2, 2) RETURNING id`,
          [restaurantId, id]
        )
      : null;
    return { id: id as string, feedbackId: feedback?.id as string };
  };
  return {
    order1: await order(owner.restaurant_id, 1),
    order2: await order(owner.restaurant_id, 2),
    order3: await order(owner.restaurant_id, 3, false),
    otherOrder1: await order(other.restaurant_id, 1),
  };
}
