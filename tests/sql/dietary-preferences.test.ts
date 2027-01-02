import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { describe, expect, it } from 'vitest';
import { buildStaffMember } from '../fixtures/factories';
import { rows, setupSchema } from './setup';

const customerA = buildStaffMember({ role: 'CUSTOMER' }, 1);
const customerB = buildStaffMember({ role: 'CUSTOMER' }, 2);

describe('customer dietary preferences SQL & RLS', () => {
  it('persists preferences privately per customer account and enforces RLS', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await setupSchema(db);
    await db.exec(readFileSync('supabase/migrations/00053_customer_dietary_preferences.sql', 'utf8'));

    for (const c of [customerA, customerB]) {
      await rows(db, 'INSERT INTO auth.users(id) VALUES ($1)', [c.user_id]);
      await rows(db, 'INSERT INTO profiles(id, full_name) VALUES ($1, $2)', [
        c.user_id,
        'Customer',
      ]);
    }

    await db.exec(`
      SET LOCAL ROLE authenticated;
      SELECT set_config('test.uid', '${customerA.user_id}', true);
      INSERT INTO public.customer_dietary_preferences (customer_id, dietary_tags, filter_enabled)
      VALUES ('${customerA.user_id}', ARRAY['VEG', 'VEGAN'], true);
    `);

    // Customer B cannot read or overwrite Customer A's preferences
    await db.exec(`
      BEGIN;
      SET LOCAL ROLE authenticated;
      SELECT set_config('test.uid', '${customerB.user_id}', true);
    `);
    const visibleToB = await rows(
      db,
      'SELECT * FROM public.customer_dietary_preferences WHERE customer_id = $1',
      [customerA.user_id]
    );
    expect(visibleToB).toHaveLength(0);

    await expect(
      rows(
        db,
        `INSERT INTO public.customer_dietary_preferences (customer_id, dietary_tags)
         VALUES ($1, ARRAY['NON_VEG'])`,
        [customerA.user_id]
      )
    ).rejects.toThrow();
    await db.exec('ROLLBACK;');
  }, 15000);

  it('allows server-side SELECT, INSERT, and UPDATE through service_role', async () => {
    const db = new PGlite({ extensions: { pgcrypto } });
    await setupSchema(db);
    await db.exec(readFileSync('supabase/migrations/00053_customer_dietary_preferences.sql', 'utf8'));

    await rows(db, 'INSERT INTO auth.users(id) VALUES ($1)', [customerA.user_id]);
    await rows(db, 'INSERT INTO profiles(id, full_name) VALUES ($1, $2)', [
      customerA.user_id,
      'Customer A',
    ]);

    await db.exec('BEGIN; SET LOCAL ROLE service_role;');
    await rows(
      db,
      `INSERT INTO public.customer_dietary_preferences (customer_id, dietary_tags, filter_enabled)
       VALUES ($1, ARRAY['VEG'], true)
       ON CONFLICT (customer_id) DO UPDATE
         SET dietary_tags = EXCLUDED.dietary_tags,
             filter_enabled = EXCLUDED.filter_enabled`,
      [customerA.user_id]
    );

    const inserted = await rows(
      db,
      'SELECT dietary_tags, filter_enabled FROM public.customer_dietary_preferences WHERE customer_id = $1',
      [customerA.user_id]
    );
    expect(inserted).toEqual([{ dietary_tags: ['VEG'], filter_enabled: true }]);

    await rows(
      db,
      `INSERT INTO public.customer_dietary_preferences (customer_id, dietary_tags, filter_enabled)
       VALUES ($1, ARRAY['VEGAN'], false)
       ON CONFLICT (customer_id) DO UPDATE
         SET dietary_tags = EXCLUDED.dietary_tags,
             filter_enabled = EXCLUDED.filter_enabled`,
      [customerA.user_id]
    );

    const updated = await rows(
      db,
      'SELECT dietary_tags, filter_enabled FROM public.customer_dietary_preferences WHERE customer_id = $1',
      [customerA.user_id]
    );
    expect(updated).toEqual([{ dietary_tags: ['VEGAN'], filter_enabled: false }]);
    await db.exec('ROLLBACK;');
  }, 15000);
});
