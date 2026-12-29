-- 00029_customer_loyalty_programme.sql
-- Restaurant-scoped customer loyalty points programme & append-only ledger

-- 1. Loyalty Programme Configuration (per restaurant, disabled by default)
CREATE TABLE IF NOT EXISTS public.loyalty_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL UNIQUE REFERENCES public.restaurants(id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  points_per_unit INTEGER NOT NULL DEFAULT 1 CHECK (points_per_unit > 0 AND points_per_unit <= 1000),
  currency_unit_paise INTEGER NOT NULL DEFAULT 10000 CHECK (currency_unit_paise >= 100 AND currency_unit_paise <= 10000000),
  min_order_paise INTEGER NOT NULL DEFAULT 0 CHECK (min_order_paise >= 0 AND min_order_paise <= 10000000),
  point_value_paise INTEGER NOT NULL DEFAULT 100 CHECK (point_value_paise > 0 AND point_value_paise <= 100000),
  min_redeem_points INTEGER NOT NULL DEFAULT 100 CHECK (min_redeem_points >= 1 AND min_redeem_points <= 1000000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Append-Only Customer Loyalty Ledger (source of truth)
CREATE TABLE IF NOT EXISTS public.loyalty_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  payment_refund_id UUID REFERENCES public.payment_refunds(id) ON DELETE SET NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('earn', 'redeem', 'adjustment', 'refund_reversal')),
  points_delta INTEGER NOT NULL CHECK (points_delta <> 0),
  idempotency_key TEXT,
  description TEXT NOT NULL DEFAULT '',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_loyalty_ledger_restaurant_customer_created
  ON public.loyalty_ledger (restaurant_id, customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_loyalty_ledger_order_id
  ON public.loyalty_ledger (order_id)
  WHERE order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_ledger_idempotency
  ON public.loyalty_ledger (restaurant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. Order columns for redeemed loyalty points & discount
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points_redeemed >= 0),
  ADD COLUMN IF NOT EXISTS loyalty_discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_discount_paise >= 0);

-- 4. Row Level Security
ALTER TABLE public.loyalty_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_ledger ENABLE ROW LEVEL SECURITY;

-- Anyone authenticated can read enabled loyalty programs (or any program for their restaurant)
DROP POLICY IF EXISTS "loyalty_programs_select_policy" ON public.loyalty_programs;
CREATE POLICY "loyalty_programs_select_policy" ON public.loyalty_programs
  FOR SELECT TO authenticated
  USING (
    is_enabled = true
    OR EXISTS (
      SELECT 1 FROM public.restaurant_members m
      WHERE m.restaurant_id = loyalty_programs.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
    )
  );

-- Only active owners/managers of the restaurant can insert/update loyalty_programs
DROP POLICY IF EXISTS "loyalty_programs_insert_policy" ON public.loyalty_programs;
CREATE POLICY "loyalty_programs_insert_policy" ON public.loyalty_programs
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.restaurant_members m
      WHERE m.restaurant_id = loyalty_programs.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
        AND m.role IN ('OWNER', 'MANAGER')
    )
  );

DROP POLICY IF EXISTS "loyalty_programs_update_policy" ON public.loyalty_programs;
CREATE POLICY "loyalty_programs_update_policy" ON public.loyalty_programs
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.restaurant_members m
      WHERE m.restaurant_id = loyalty_programs.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
        AND m.role IN ('OWNER', 'MANAGER')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.restaurant_members m
      WHERE m.restaurant_id = loyalty_programs.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
        AND m.role IN ('OWNER', 'MANAGER')
    )
  );

-- Customers can read their own ledger; active restaurant staff/managers/owners can read their restaurant's ledger
DROP POLICY IF EXISTS "loyalty_ledger_select_policy" ON public.loyalty_ledger;
CREATE POLICY "loyalty_ledger_select_policy" ON public.loyalty_ledger
  FOR SELECT TO authenticated
  USING (
    customer_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.restaurant_members m
      WHERE m.restaurant_id = loyalty_ledger.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
        AND m.role IN ('OWNER', 'MANAGER')
    )
  );

-- Ledger is append-only; no direct INSERT/UPDATE/DELETE by authenticated users (handled by SECURITY DEFINER RPCs)

-- 5. Atomic RPC Functions (service_role only)

CREATE OR REPLACE FUNCTION public.rpc_get_customer_loyalty_balance(
  p_restaurant_id UUID,
  p_customer_id UUID
)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(points_delta), 0)::INTEGER
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id;
$$;

CREATE OR REPLACE FUNCTION public.rpc_redeem_loyalty_points(
  p_restaurant_id UUID,
  p_customer_id UUID,
  p_order_id UUID,
  p_points INTEGER,
  p_idempotency_key TEXT,
  p_description TEXT DEFAULT 'Points redeemed at checkout'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_balance INTEGER;
  v_new_balance INTEGER;
  v_entry_id UUID;
BEGIN
  IF p_points IS NULL OR p_points <= 0 THEN
    RAISE EXCEPTION 'Redemption points must be positive';
  END IF;

  -- Serialize concurrent loyalty mutations for this (restaurant, customer)
  PERFORM pg_advisory_xact_lock(hashtext('loyalty:' || p_restaurant_id::TEXT || ':' || p_customer_id::TEXT));

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id, points_delta INTO v_existing
    FROM public.loyalty_ledger
    WHERE restaurant_id = p_restaurant_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
      FROM public.loyalty_ledger
      WHERE restaurant_id = p_restaurant_id
        AND customer_id = p_customer_id;

      RETURN jsonb_build_object(
        'entry_id', v_existing.id,
        'points_delta', v_existing.points_delta,
        'balance', v_balance,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id;

  IF v_balance < p_points THEN
    RAISE EXCEPTION 'Insufficient loyalty points balance (available: %, requested: %)', v_balance, p_points;
  END IF;

  INSERT INTO public.loyalty_ledger (
    restaurant_id,
    customer_id,
    order_id,
    transaction_type,
    points_delta,
    idempotency_key,
    description,
    created_by
  ) VALUES (
    p_restaurant_id,
    p_customer_id,
    p_order_id,
    'redeem',
    -p_points,
    p_idempotency_key,
    COALESCE(NULLIF(p_description, ''), 'Points redeemed at checkout'),
    p_customer_id
  )
  RETURNING id INTO v_entry_id;

  v_new_balance := v_balance - p_points;

  RETURN jsonb_build_object(
    'entry_id', v_entry_id,
    'points_delta', -p_points,
    'balance', v_new_balance,
    'idempotent_replay', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_earn_loyalty_points(
  p_restaurant_id UUID,
  p_customer_id UUID,
  p_order_id UUID,
  p_payment_id UUID,
  p_points INTEGER,
  p_idempotency_key TEXT,
  p_description TEXT DEFAULT 'Points earned from order'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_balance INTEGER;
  v_entry_id UUID;
BEGIN
  IF p_points IS NULL OR p_points <= 0 THEN
    RAISE EXCEPTION 'Earned points must be positive';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('loyalty:' || p_restaurant_id::TEXT || ':' || p_customer_id::TEXT));

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id, points_delta INTO v_existing
    FROM public.loyalty_ledger
    WHERE restaurant_id = p_restaurant_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
      FROM public.loyalty_ledger
      WHERE restaurant_id = p_restaurant_id
        AND customer_id = p_customer_id;

      RETURN jsonb_build_object(
        'entry_id', v_existing.id,
        'points_delta', v_existing.points_delta,
        'balance', v_balance,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  INSERT INTO public.loyalty_ledger (
    restaurant_id,
    customer_id,
    order_id,
    payment_id,
    transaction_type,
    points_delta,
    idempotency_key,
    description
  ) VALUES (
    p_restaurant_id,
    p_customer_id,
    p_order_id,
    p_payment_id,
    'earn',
    p_points,
    p_idempotency_key,
    COALESCE(NULLIF(p_description, ''), 'Points earned from order')
  )
  RETURNING id INTO v_entry_id;

  SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id;

  RETURN jsonb_build_object(
    'entry_id', v_entry_id,
    'points_delta', p_points,
    'balance', v_balance,
    'idempotent_replay', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_reverse_loyalty_points(
  p_restaurant_id UUID,
  p_customer_id UUID,
  p_order_id UUID,
  p_payment_refund_id UUID,
  p_refunded_amount_paise INTEGER,
  p_order_total_paise INTEGER,
  p_idempotency_key TEXT,
  p_description TEXT DEFAULT 'Points reversed due to refund'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_balance INTEGER;
  v_order_earned INTEGER;
  v_order_reversed INTEGER;
  v_target_reversal INTEGER;
  v_actual_reversal INTEGER;
  v_entry_id UUID;
BEGIN
  IF p_refunded_amount_paise IS NULL OR p_refunded_amount_paise <= 0 OR p_order_total_paise IS NULL OR p_order_total_paise <= 0 THEN
    RETURN jsonb_build_object(
      'entry_id', NULL,
      'points_delta', 0,
      'balance', 0,
      'idempotent_replay', false
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('loyalty:' || p_restaurant_id::TEXT || ':' || p_customer_id::TEXT));

  IF p_idempotency_key IS NOT NULL THEN
    SELECT id, points_delta INTO v_existing
    FROM public.loyalty_ledger
    WHERE restaurant_id = p_restaurant_id
      AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
      FROM public.loyalty_ledger
      WHERE restaurant_id = p_restaurant_id
        AND customer_id = p_customer_id;

      RETURN jsonb_build_object(
        'entry_id', v_existing.id,
        'points_delta', v_existing.points_delta,
        'balance', v_balance,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_balance
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id;

  SELECT COALESCE(SUM(points_delta), 0)::INTEGER INTO v_order_earned
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id
    AND order_id = p_order_id
    AND transaction_type = 'earn';

  SELECT COALESCE(SUM(ABS(points_delta)), 0)::INTEGER INTO v_order_reversed
  FROM public.loyalty_ledger
  WHERE restaurant_id = p_restaurant_id
    AND customer_id = p_customer_id
    AND order_id = p_order_id
    AND transaction_type = 'refund_reversal';

  IF p_refunded_amount_paise >= p_order_total_paise THEN
    v_target_reversal := GREATEST(0, v_order_earned - v_order_reversed);
  ELSE
    v_target_reversal := GREATEST(0, FLOOR((v_order_earned::NUMERIC * p_refunded_amount_paise) / p_order_total_paise)::INTEGER - v_order_reversed);
  END IF;

  -- Never reverse more than remaining points earned on this order or available balance
  v_actual_reversal := LEAST(
    v_target_reversal,
    GREATEST(0, v_order_earned - v_order_reversed),
    GREATEST(0, v_balance)
  );

  IF v_actual_reversal <= 0 THEN
    RETURN jsonb_build_object(
      'entry_id', NULL,
      'points_delta', 0,
      'balance', v_balance,
      'idempotent_replay', false
    );
  END IF;

  INSERT INTO public.loyalty_ledger (
    restaurant_id,
    customer_id,
    order_id,
    payment_refund_id,
    transaction_type,
    points_delta,
    idempotency_key,
    description
  ) VALUES (
    p_restaurant_id,
    p_customer_id,
    p_order_id,
    p_payment_refund_id,
    'refund_reversal',
    -v_actual_reversal,
    p_idempotency_key,
    COALESCE(NULLIF(p_description, ''), 'Points reversed due to refund')
  )
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'entry_id', v_entry_id,
    'points_delta', -v_actual_reversal,
    'balance', v_balance - v_actual_reversal,
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_customer_loyalty_balance(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_redeem_loyalty_points(UUID, UUID, UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_earn_loyalty_points(UUID, UUID, UUID, UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_reverse_loyalty_points(UUID, UUID, UUID, UUID, INTEGER, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_get_customer_loyalty_balance(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_redeem_loyalty_points(UUID, UUID, UUID, INTEGER, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_earn_loyalty_points(UUID, UUID, UUID, UUID, INTEGER, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_reverse_loyalty_points(UUID, UUID, UUID, UUID, INTEGER, INTEGER, TEXT, TEXT) TO service_role;

-- Atomic RPC: Place customer order and redeem loyalty points in the same transaction
CREATE OR REPLACE FUNCTION public.rpc_place_customer_order_with_loyalty(
  p_restaurant_id UUID,
  p_table_id UUID,
  p_table_session_id UUID,
  p_customer_id UUID,
  p_guest_session_id TEXT,
  p_initial_status TEXT,
  p_subtotal_paise INTEGER,
  p_tax_amount_paise INTEGER,
  p_service_charge_paise INTEGER,
  p_discount_amount_paise INTEGER,
  p_total_amount_paise INTEGER,
  p_payment_method TEXT,
  p_special_instructions TEXT,
  p_items JSONB,
  p_pricing_snapshot JSONB,
  p_idempotency_key TEXT,
  p_payload_hash TEXT,
  p_ttl_seconds INTEGER,
  p_redeem_points INTEGER DEFAULT 0,
  p_loyalty_discount_paise INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_result JSONB;
  v_order_id UUID;
  v_order_number INTEGER;
BEGIN
  v_order_result := public.rpc_place_customer_order_with_pricing_snapshot(
    p_restaurant_id,
    p_table_id,
    p_table_session_id,
    p_customer_id,
    p_guest_session_id,
    p_initial_status,
    p_subtotal_paise,
    p_tax_amount_paise,
    p_service_charge_paise,
    p_discount_amount_paise,
    p_total_amount_paise,
    p_payment_method,
    p_special_instructions,
    p_items,
    p_pricing_snapshot,
    p_idempotency_key,
    p_payload_hash,
    p_ttl_seconds
  );

  IF COALESCE((v_order_result->>'idempotentReplay')::BOOLEAN, false) = false
     AND COALESCE(p_redeem_points, 0) > 0
     AND p_customer_id IS NOT NULL THEN
    v_order_id := (v_order_result->'order'->>'id')::UUID;
    v_order_number := COALESCE((v_order_result->'order'->>'order_number')::INTEGER, 0);

    PERFORM public.rpc_redeem_loyalty_points(
      p_restaurant_id,
      p_customer_id,
      v_order_id,
      p_redeem_points,
      'redeem:order:' || v_order_id::TEXT,
      'Redeemed ' || p_redeem_points || ' points on order #' || v_order_number
    );

    UPDATE public.orders
    SET loyalty_points_redeemed = p_redeem_points,
        loyalty_discount_paise = COALESCE(p_loyalty_discount_paise, 0)
    WHERE id = v_order_id
      AND restaurant_id = p_restaurant_id;
  END IF;

  RETURN v_order_result;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_place_customer_order_with_loyalty(
  UUID, UUID, UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, INTEGER, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_place_customer_order_with_loyalty(
  UUID, UUID, UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT, INTEGER, INTEGER, INTEGER
) TO service_role;
