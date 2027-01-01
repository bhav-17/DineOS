#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# Hard-coded local Supabase connection; reject supplied remote DB settings.
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGSERVICE PGPASSFILE PGOPTIONS
export PGCONNECT_TIMEOUT=5
DB_PORT="${SUPABASE_DB_PORT:-54322}"
if [[ ! "$DB_PORT" =~ ^[0-9]+$ ]] || (( DB_PORT < 1 || DB_PORT > 65535 )); then
  echo "Invalid SUPABASE_DB_PORT: $DB_PORT" >&2
  exit 1
fi

run_sql() {
  PGPASSWORD=postgres PGOPTIONS='-c rls.test.local_only=yes' \
    psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$DB_PORT" -U postgres -d postgres "$@"
}

# Fixed synthetic UUIDs isolated from tenant-isolation.sql fixtures.
OWNER_ID='f1111111-1111-4111-8111-111111111111'
WAITER_ID='f2222222-2222-4222-8222-222222222222'
REST_ID='f0000000-0000-4000-8000-000000000001'
TABLE_ID='f0000000-0000-4000-8000-000000000002'
CAT_ID='f0000000-0000-4000-8000-000000000003'
MENU_ID='f0000000-0000-4000-8000-000000000004'
ING_ID='f0000000-0000-4000-8000-000000000005'
INV_ID='f0000000-0000-4000-8000-000000000006'
RECIPE_ID='f0000000-0000-4000-8000-000000000007'
ORDER_ID='f0000000-0000-4000-8000-000000000008'
ITEM_ID='f0000000-0000-4000-8000-000000000009'
ORDER_ID_2='f0000000-0000-4000-8000-000000000010'
ITEM_ID_2='f0000000-0000-4000-8000-000000000011'

TMPDIR_TEST="$(mktemp -d)"
cleanup() {
  run_sql -c "
    DELETE FROM public.order_item_voids WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.stock_movements WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.order_status_history WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.payments WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.order_items WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.orders WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.recipe_ingredients WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.recipes WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.inventory WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.ingredients WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.menu_items WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.menu_categories WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.restaurant_tables WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.restaurant_members WHERE restaurant_id = '${REST_ID}';
    DELETE FROM public.restaurants WHERE id = '${REST_ID}';
    DELETE FROM public.profiles WHERE id IN ('${OWNER_ID}', '${WAITER_ID}');
    DELETE FROM auth.users WHERE id IN ('${OWNER_ID}', '${WAITER_ID}');
  " >/dev/null 2>&1 || true
  rm -rf "$TMPDIR_TEST"
}
trap cleanup EXIT

# Apply pending void migration (kept outside supabase/migrations/ until #85 lands).
run_sql -f docs/pending-migrations/order_item_voids.sql >/dev/null

# Seed committed fixture rows so two independent psql connections contend on real row locks.
run_sql <<SQL >/dev/null
BEGIN;
INSERT INTO auth.users(id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) VALUES
  ('${OWNER_ID}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'void-owner@example.invalid', '', now(), now(), now()),
  ('${WAITER_ID}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'void-waiter@example.invalid', '', now(), now(), now());
INSERT INTO public.profiles(id, full_name) VALUES
  ('${OWNER_ID}', 'Void Test Owner'),
  ('${WAITER_ID}', 'Void Test Waiter');
INSERT INTO public.restaurants(id, slug, name, address, phone, tax_config) VALUES
  ('${REST_ID}', 'void-concurrency-fixture', 'Void Fixture', 'Local', '000',
   '{"taxRatePercent":5,"serviceChargePercent":0,"pricesIncludeTax":false}'::jsonb);
INSERT INTO public.restaurant_members(restaurant_id, user_id, role, status) VALUES
  ('${REST_ID}', '${OWNER_ID}', 'OWNER', 'ACTIVE'),
  ('${REST_ID}', '${WAITER_ID}', 'WAITER', 'ACTIVE');
INSERT INTO public.restaurant_tables(id, restaurant_id, table_number, qr_token) VALUES
  ('${TABLE_ID}', '${REST_ID}', '99', 'void-fixture-qr-99');
INSERT INTO public.menu_categories(id, restaurant_id, name, is_active) VALUES
  ('${CAT_ID}', '${REST_ID}', 'Void Fixture Cat', true);
INSERT INTO public.menu_items(id, restaurant_id, category_id, name, price_paise, is_available) VALUES
  ('${MENU_ID}', '${REST_ID}', '${CAT_ID}', 'Fixture Pizza', 20000, true);
INSERT INTO public.ingredients(id, restaurant_id, name, unit) VALUES
  ('${ING_ID}', '${REST_ID}', 'Fixture Cheese', 'kg');
INSERT INTO public.inventory(id, restaurant_id, ingredient_id, current_quantity) VALUES
  ('${INV_ID}', '${REST_ID}', '${ING_ID}', 10.000);
INSERT INTO public.recipes(id, restaurant_id, menu_item_id) VALUES
  ('${RECIPE_ID}', '${REST_ID}', '${MENU_ID}');
INSERT INTO public.recipe_ingredients(restaurant_id, recipe_id, ingredient_id, quantity_required) VALUES
  ('${REST_ID}', '${RECIPE_ID}', '${ING_ID}', 0.250);
INSERT INTO public.orders(id, restaurant_id, table_id, order_number, status, subtotal_paise, tax_amount_paise, total_amount_paise, inventory_deducted_at) VALUES
  ('${ORDER_ID}', '${REST_ID}', '${TABLE_ID}', 99001, 'ACCEPTED', 40000, 2000, 42000, now()),
  ('${ORDER_ID_2}', '${REST_ID}', '${TABLE_ID}', 99002, 'ACCEPTED', 40000, 2000, 42000, now());
INSERT INTO public.order_items(id, restaurant_id, order_id, menu_item_id, item_name_snapshot, quantity, unit_price_snapshot_paise, total_price_paise) VALUES
  ('${ITEM_ID}', '${REST_ID}', '${ORDER_ID}', '${MENU_ID}', 'Fixture Pizza', 2, 20000, 40000),
  ('${ITEM_ID_2}', '${REST_ID}', '${ORDER_ID_2}', '${MENU_ID}', 'Fixture Pizza', 2, 20000, 40000);
COMMIT;
SQL

# 1. Two concurrent duplicate void calls (SAME idempotency key) against ORDER_ID.
DUP_SQL="SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.rpc_void_order_item('${REST_ID}', '${ORDER_ID}', '${ITEM_ID}', '${OWNER_ID}', 2, 'Concurrent duplicate test', 'pg-dup-void-key-001', false);"

run_sql -t -A -c "$DUP_SQL" > "$TMPDIR_TEST/dup_a.out" 2> "$TMPDIR_TEST/dup_a.err" &
PID_A=$!
run_sql -t -A -c "$DUP_SQL" > "$TMPDIR_TEST/dup_b.out" 2> "$TMPDIR_TEST/dup_b.err" &
PID_B=$!

RC_A=0; wait "$PID_A" || RC_A=$?
RC_B=0; wait "$PID_B" || RC_B=$?

if [ "$RC_A" -ne 0 ] || [ "$RC_B" -ne 0 ]; then
  echo "FAIL: concurrent duplicate void failed (rc_a=$RC_A rc_b=$RC_B)" >&2
  cat "$TMPDIR_TEST/dup_a.err" "$TMPDIR_TEST/dup_b.err" >&2
  exit 1
fi

run_sql -t -A <<SQL
DO \$\$
DECLARE
  v_voids integer;
  v_mvs integer;
  v_qty numeric(12,3);
  v_status text;
BEGIN
  SELECT count(*) INTO v_voids FROM public.order_item_voids WHERE order_id = '${ORDER_ID}';
  SELECT count(*) INTO v_mvs FROM public.stock_movements WHERE reference_order_id = '${ORDER_ID}';
  SELECT current_quantity INTO v_qty FROM public.inventory WHERE id = '${INV_ID}';
  SELECT status::text INTO v_status FROM public.orders WHERE id = '${ORDER_ID}';

  IF v_voids <> 1 THEN RAISE EXCEPTION 'Expected 1 void row, got %', v_voids; END IF;
  IF v_mvs <> 1 THEN RAISE EXCEPTION 'Expected 1 stock movement, got %', v_mvs; END IF;
  IF v_qty <> 10.500 THEN RAISE EXCEPTION 'Expected inventory 10.500, got %', v_qty; END IF;
  IF v_status <> 'CANCELLED' THEN RAISE EXCEPTION 'Expected CANCELLED, got %', v_status; END IF;
  RAISE NOTICE 'PASS concurrent duplicate void (1 void row, 1 restore, qty=10.500, status=CANCELLED)';
END \$\$;
SQL

# 2. Two concurrent void calls (DISTINCT idempotency keys, qty 2 each) against ORDER_ID_2.
# Exactly one must succeed and the other must fail with RESTRO_ERR:409.
run_sql -t -A -c "SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.rpc_void_order_item('${REST_ID}', '${ORDER_ID_2}', '${ITEM_ID_2}', '${OWNER_ID}', 2, 'Race key 1', 'pg-race-key-0001', false);" \
  > "$TMPDIR_TEST/race_a.out" 2> "$TMPDIR_TEST/race_a.err" &
PID_A=$!
run_sql -t -A -c "SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.rpc_void_order_item('${REST_ID}', '${ORDER_ID_2}', '${ITEM_ID_2}', '${OWNER_ID}', 2, 'Race key 2', 'pg-race-key-0002', false);" \
  > "$TMPDIR_TEST/race_b.out" 2> "$TMPDIR_TEST/race_b.err" &
PID_B=$!

RC_A=0; wait "$PID_A" || RC_A=$?
RC_B=0; wait "$PID_B" || RC_B=$?

if ! { { [ "$RC_A" -eq 0 ] && [ "$RC_B" -ne 0 ]; } || { [ "$RC_B" -eq 0 ] && [ "$RC_A" -ne 0 ]; }; }; then
  echo "FAIL: expected exactly one winner and one 409 loser (rc_a=$RC_A rc_b=$RC_B)" >&2
  cat "$TMPDIR_TEST/race_a.err" "$TMPDIR_TEST/race_b.err" >&2
  exit 1
fi

if ! grep -q "RESTRO_ERR:409" "$TMPDIR_TEST/race_a.err" "$TMPDIR_TEST/race_b.err"; then
  echo "FAIL: losing concurrent call did not fail with RESTRO_ERR:409" >&2
  cat "$TMPDIR_TEST/race_a.err" "$TMPDIR_TEST/race_b.err" >&2
  exit 1
fi

run_sql -t -A <<SQL
DO \$\$
DECLARE
  v_voids integer;
  v_mvs integer;
  v_qty numeric(12,3);
BEGIN
  SELECT count(*) INTO v_voids FROM public.order_item_voids WHERE order_id = '${ORDER_ID_2}';
  SELECT count(*) INTO v_mvs FROM public.stock_movements WHERE reference_order_id = '${ORDER_ID_2}';
  SELECT current_quantity INTO v_qty FROM public.inventory WHERE id = '${INV_ID}';

  IF v_voids <> 1 THEN RAISE EXCEPTION 'Expected 1 void row on order 2, got %', v_voids; END IF;
  IF v_mvs <> 1 THEN RAISE EXCEPTION 'Expected 1 stock movement on order 2, got %', v_mvs; END IF;
  IF v_qty <> 11.000 THEN RAISE EXCEPTION 'Expected inventory 11.000 (0.5 + 0.5), got %', v_qty; END IF;
  RAISE NOTICE 'PASS distinct-key concurrent overflow race (1 winner, 1 RESTRO_ERR:409, qty=11.000)';
END \$\$;
SQL

# 3. Verify WAITER role is rejected by in-function membership check.
if run_sql -c "SELECT set_config('request.jwt.claim.role', 'service_role', false);
  SELECT public.rpc_void_order_item('${REST_ID}', '${ORDER_ID}', '${ITEM_ID}', '${WAITER_ID}', 1, 'Waiter attempt', 'pg-waiter-key-001', false);" \
  2> "$TMPDIR_TEST/waiter.err"; then
  echo "FAIL: WAITER was permitted to execute rpc_void_order_item" >&2
  exit 1
fi
grep -q "RESTRO_ERR:403" "$TMPDIR_TEST/waiter.err"
echo "PASS WAITER rejected with RESTRO_ERR:403"
