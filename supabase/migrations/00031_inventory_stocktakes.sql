-- Guided stocktakes: count what is on the shelf, review the differences, then post them.
--
-- Rollout: purely additive, no backfill. Needs 00025_ingredient_batch_expiry.sql.
-- Apply before deploying the application code that calls these functions. Balances,
-- movements and batches stay untouched until a manager posts a stocktake.

CREATE TABLE IF NOT EXISTS public.stocktakes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  -- Chosen by the browser, so a retried "start" returns the same stocktake.
  request_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'POSTED', 'CANCELLED')),
  notes TEXT CHECK (char_length(notes) BETWEEN 1 AND 500),
  -- Raised by every change, so nobody submits or posts from an out-of-date screen.
  version INT NOT NULL DEFAULT 1,
  started_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  submitted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  posted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  cancelled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, request_id)
);

-- Two open stocktakes could both post the same missing stock, so allow one at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stocktakes_open
  ON public.stocktakes (restaurant_id) WHERE status IN ('DRAFT', 'SUBMITTED');
CREATE INDEX IF NOT EXISTS idx_stocktakes_history
  ON public.stocktakes (restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.stocktake_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL,
  stocktake_id UUID NOT NULL,
  ingredient_id UUID NOT NULL,
  ingredient_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  unit_cost_paise INT NOT NULL,
  -- On hand when the stocktake started. Never changes.
  snapshot_quantity NUMERIC(12,3) NOT NULL,
  -- On hand when this line was last counted. Sales between the start and the count
  -- are already in it, so they are not mistaken for missing stock.
  expected_quantity NUMERIC(12,3) NOT NULL,
  counted_quantity NUMERIC(12,3) CHECK (counted_quantity >= 0 AND counted_quantity <> 'NaN'::numeric),
  variance_quantity NUMERIC(13,3) GENERATED ALWAYS AS (counted_quantity - expected_quantity) STORED,
  variance_cost_paise BIGINT GENERATED ALWAYS AS
    (ROUND((counted_quantity - expected_quantity) * unit_cost_paise)::bigint) STORED,
  -- At least 10% of the expected quantity, or at least Rs 500.
  is_material BOOLEAN GENERATED ALWAYS AS (
    counted_quantity IS NOT NULL AND counted_quantity <> expected_quantity AND (
      ABS(counted_quantity - expected_quantity) >= expected_quantity * 0.1
      OR ABS(counted_quantity - expected_quantity) * unit_cost_paise >= 50000
    )
  ) STORED,
  note TEXT CHECK (char_length(note) BETWEEN 1 AND 300),
  counted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  counted_at TIMESTAMPTZ,
  movement_id UUID REFERENCES public.stock_movements(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  UNIQUE (stocktake_id, ingredient_id),
  FOREIGN KEY (restaurant_id, stocktake_id)
    REFERENCES public.stocktakes (restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, ingredient_id)
    REFERENCES public.ingredients (restaurant_id, id) ON DELETE CASCADE
);

-- No policies on purpose: browsers only reach these tables through the server
-- routes, which use the service role.
ALTER TABLE public.stocktakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktake_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stocktakes, public.stocktake_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.stocktakes, public.stocktake_lines TO service_role;

CREATE OR REPLACE FUNCTION public.internal_assert_stocktake_actor(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM 1 FROM public.restaurant_members
  WHERE id = p_actor_member_id AND restaurant_id = p_restaurant_id AND user_id = p_actor_user_id
    AND status::text = 'ACTIVE' AND role::text IN ('OWNER', 'MANAGER')
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:You are not authorized to manage stocktakes.' USING ERRCODE = 'P0001';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_create_stocktake(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_request_id UUID,
  p_ingredient_ids UUID[] DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_lines INT;
BEGIN
  PERFORM public.internal_assert_stocktake_actor(p_restaurant_id, p_actor_user_id, p_actor_member_id);

  INSERT INTO public.stocktakes (restaurant_id, request_id, notes, started_by)
  VALUES (p_restaurant_id, p_request_id, NULLIF(btrim(COALESCE(p_notes, '')), ''), p_actor_user_id)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.stocktakes
    WHERE restaurant_id = p_restaurant_id AND request_id = p_request_id;
    IF FOUND THEN
      RETURN jsonb_build_object('id', v_id, 'replayed', true);
    END IF;
    RAISE EXCEPTION 'RESTRO_ERR:409:Another stocktake is still open. Post or cancel it first.' USING ERRCODE = 'P0001';
  END IF;

  -- One statement, so every line comes from the same moment.
  INSERT INTO public.stocktake_lines (
    restaurant_id, stocktake_id, ingredient_id, ingredient_name, unit, unit_cost_paise,
    snapshot_quantity, expected_quantity
  )
  SELECT p_restaurant_id, v_id, ing.id, ing.name, ing.unit, ing.cost_per_unit_paise,
    inv.current_quantity, inv.current_quantity
  FROM public.ingredients ing
  JOIN public.inventory inv ON inv.ingredient_id = ing.id AND inv.restaurant_id = ing.restaurant_id
  WHERE ing.restaurant_id = p_restaurant_id AND ing.is_active
    AND (p_ingredient_ids IS NULL OR ing.id = ANY (p_ingredient_ids));
  GET DIAGNOSTICS v_lines = ROW_COUNT;

  IF v_lines = 0 THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:There are no active ingredients to count.' USING ERRCODE = 'P0001';
  END IF;
  IF p_ingredient_ids IS NOT NULL
     AND v_lines <> (SELECT COUNT(DISTINCT selected) FROM unnest(p_ingredient_ids) AS selected) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Some selected ingredients are no longer available. Refresh and try again.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id, p_actor_user_id, p_actor_member_id, 'STOCKTAKE_STARTED', 'stocktake', v_id::text,
    jsonb_build_object('status', 'DRAFT', 'ingredientCount', v_lines), p_ip_address
  );

  RETURN jsonb_build_object('id', v_id, 'replayed', false);
END;
$$;

-- p_counts: [{ lineId, expectedVersion, countedQuantity?, note? }]. A missing key leaves
-- that value alone; a null countedQuantity clears the count.
CREATE OR REPLACE FUNCTION public.rpc_save_stocktake_counts(
  p_restaurant_id UUID,
  p_stocktake_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_counts JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT;
  v_version INT;
  v_item JSONB;
  v_line public.stocktake_lines%ROWTYPE;
  v_recount BOOLEAN;
  v_counted NUMERIC(12,3);
BEGIN
  PERFORM public.internal_assert_stocktake_actor(p_restaurant_id, p_actor_user_id, p_actor_member_id);

  -- Every writer locks the stocktake first, so its lines need no lock of their own.
  SELECT status INTO v_status FROM public.stocktakes
  WHERE id = p_stocktake_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Stocktake not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Counting is closed for this stocktake. Refresh to see its state.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_counts) LOOP
    SELECT * INTO v_line FROM public.stocktake_lines
    WHERE id = (v_item->>'lineId')::uuid AND stocktake_id = p_stocktake_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Stocktake line not found.' USING ERRCODE = 'P0001';
    END IF;
    IF v_line.version IS DISTINCT FROM (v_item->>'expectedVersion')::int THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:% was counted by someone else in the meantime. Refresh and check it.', v_line.ingredient_name
        USING ERRCODE = 'P0001';
    END IF;

    v_recount := v_item ? 'countedQuantity';
    v_counted := CASE WHEN v_recount THEN (v_item->>'countedQuantity')::numeric ELSE v_line.counted_quantity END;

    UPDATE public.stocktake_lines SET
      counted_quantity = v_counted,
      expected_quantity = CASE
        WHEN NOT v_recount THEN expected_quantity
        WHEN v_counted IS NULL THEN snapshot_quantity
        ELSE (SELECT current_quantity FROM public.inventory
              WHERE restaurant_id = p_restaurant_id AND ingredient_id = v_line.ingredient_id)
      END,
      counted_by = CASE WHEN NOT v_recount THEN counted_by WHEN v_counted IS NULL THEN NULL ELSE p_actor_user_id END,
      counted_at = CASE WHEN NOT v_recount THEN counted_at WHEN v_counted IS NULL THEN NULL ELSE NOW() END,
      note = CASE WHEN v_item ? 'note' THEN NULLIF(btrim(COALESCE(v_item->>'note', '')), '') ELSE note END,
      version = version + 1
    WHERE id = v_line.id;
  END LOOP;

  UPDATE public.stocktakes SET version = version + 1, updated_at = NOW()
  WHERE id = p_stocktake_id
  RETURNING version INTO v_version;
  RETURN jsonb_build_object('id', p_stocktake_id, 'version', v_version);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_transition_stocktake(
  p_restaurant_id UUID,
  p_stocktake_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_expected_version INT,
  p_action TEXT,
  p_confirm_material BOOLEAN DEFAULT FALSE,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_stocktake public.stocktakes%ROWTYPE;
  v_next TEXT;
  v_line RECORD;
  v_note TEXT;
  v_result JSONB;
  v_movement UUID;
  v_adjusted INT := 0;
  v_low_stock JSONB := '[]'::jsonb;
BEGIN
  v_next := CASE p_action
    WHEN 'SUBMIT' THEN 'SUBMITTED'
    WHEN 'REOPEN' THEN 'DRAFT'
    WHEN 'POST' THEN 'POSTED'
    WHEN 'CANCEL' THEN 'CANCELLED'
  END;
  IF v_next IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Unknown stocktake action.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.internal_assert_stocktake_actor(p_restaurant_id, p_actor_user_id, p_actor_member_id);

  SELECT * INTO v_stocktake FROM public.stocktakes
  WHERE id = p_stocktake_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Stocktake not found.' USING ERRCODE = 'P0001';
  END IF;

  -- A second click, or a retry after a lost answer, must not move stock again.
  IF p_action = 'POST' AND v_stocktake.status = 'POSTED' THEN
    RETURN jsonb_build_object('id', p_stocktake_id, 'status', 'POSTED', 'version', v_stocktake.version,
      'replayed', true, 'adjusted', 0, 'lowStock', v_low_stock);
  END IF;
  -- IS DISTINCT FROM also rejects a NULL version.
  IF v_stocktake.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This stocktake has changed. Refresh and try again.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT (v_stocktake.status = 'SUBMITTED' AND p_action IN ('POST', 'REOPEN', 'CANCEL')
          OR v_stocktake.status = 'DRAFT' AND p_action IN ('SUBMIT', 'CANCEL')) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This stocktake is %, so that is not possible.', lower(v_stocktake.status) USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'SUBMIT' AND NOT EXISTS (
    SELECT 1 FROM public.stocktake_lines WHERE stocktake_id = p_stocktake_id AND counted_quantity IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Count at least one ingredient first.' USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'POST' THEN
    IF p_confirm_material IS NOT TRUE AND EXISTS (
      SELECT 1 FROM public.stocktake_lines
      WHERE stocktake_id = p_stocktake_id AND is_material
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Confirm the large differences before posting.' USING ERRCODE = 'P0001';
    END IF;

    -- Take every balance up front without waiting. Accepting an order locks ingredients in
    -- its own order, so waiting here while holding some of them could deadlock with it.
    BEGIN
      PERFORM 1 FROM public.inventory inv
      JOIN public.stocktake_lines line
        ON line.ingredient_id = inv.ingredient_id AND line.restaurant_id = inv.restaurant_id
      WHERE line.stocktake_id = p_stocktake_id AND line.variance_quantity <> 0
      ORDER BY inv.ingredient_id
      FOR UPDATE OF inv NOWAIT;
    EXCEPTION WHEN lock_not_available THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Stock is being updated right now. Nothing was posted, so try again.' USING ERRCODE = 'P0001';
    END;

    FOR v_line IN
      SELECT line.*, inv.current_quantity
      FROM public.stocktake_lines line
      JOIN public.inventory inv
        ON inv.ingredient_id = line.ingredient_id AND inv.restaurant_id = line.restaurant_id
      WHERE line.stocktake_id = p_stocktake_id AND line.variance_quantity <> 0
      ORDER BY line.ingredient_id
    LOOP
      IF v_line.current_quantity + v_line.variance_quantity < 0 THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:% has moved too much since it was counted. Reopen the stocktake and count it again.', v_line.ingredient_name
          USING ERRCODE = 'P0001';
      END IF;

      -- Post the difference, not the counted total: anything sold or received since the
      -- count keeps its effect on the balance.
      v_note := 'Stocktake ' || left(p_stocktake_id::text, 8) || ': counted ' || v_line.counted_quantity
        || ', expected ' || v_line.expected_quantity;
      v_result := public.internal_adjust_inventory_stock(
        p_restaurant_id, v_line.ingredient_id, p_actor_user_id, p_actor_member_id,
        'ADJUSTMENT', v_line.variance_quantity, NULL, v_note, p_ip_address, NULL
      );
      -- The balance is locked, so this transaction's row is the only match.
      SELECT id INTO STRICT v_movement FROM public.stock_movements
      WHERE restaurant_id = p_restaurant_id AND ingredient_id = v_line.ingredient_id
        AND created_at = NOW() AND notes = v_note;
      UPDATE public.stocktake_lines SET movement_id = v_movement WHERE id = v_line.id;

      v_adjusted := v_adjusted + 1;
      IF (v_result->>'nextQty')::numeric <= (v_result->>'nextThreshold')::numeric THEN
        v_low_stock := v_low_stock || jsonb_build_object(
          'ingredientId', v_line.ingredient_id, 'name', v_line.ingredient_name, 'unit', v_line.unit,
          'quantity', v_result->'nextQty', 'threshold', v_result->'nextThreshold');
      END IF;
    END LOOP;
  END IF;

  UPDATE public.stocktakes SET
    status = v_next,
    version = version + 1,
    updated_at = NOW(),
    submitted_by = CASE p_action WHEN 'SUBMIT' THEN p_actor_user_id WHEN 'REOPEN' THEN NULL ELSE submitted_by END,
    submitted_at = CASE p_action WHEN 'SUBMIT' THEN NOW() WHEN 'REOPEN' THEN NULL ELSE submitted_at END,
    posted_by = CASE WHEN p_action = 'POST' THEN p_actor_user_id END,
    posted_at = CASE WHEN p_action = 'POST' THEN NOW() END,
    cancelled_by = CASE WHEN p_action = 'CANCEL' THEN p_actor_user_id END,
    cancelled_at = CASE WHEN p_action = 'CANCEL' THEN NOW() END
  WHERE id = p_stocktake_id;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id, p_actor_user_id, p_actor_member_id,
    'STOCKTAKE_' || CASE WHEN p_action = 'REOPEN' THEN 'REOPENED' ELSE v_next END,
    'stocktake', p_stocktake_id::text,
    jsonb_build_object('status', v_next)
      || CASE WHEN p_action = 'POST' THEN jsonb_build_object('ingredientCount', v_adjusted) ELSE '{}'::jsonb END,
    p_ip_address
  );

  RETURN jsonb_build_object('id', p_stocktake_id, 'status', v_next, 'version', v_stocktake.version + 1,
    'replayed', false, 'adjusted', v_adjusted, 'lowStock', v_low_stock);
END;
$$;

REVOKE ALL ON FUNCTION public.internal_assert_stocktake_actor(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_assert_stocktake_actor(UUID, UUID, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_create_stocktake(UUID, UUID, UUID, UUID, UUID[], TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_stocktake(UUID, UUID, UUID, UUID, UUID[], TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_save_stocktake_counts(UUID, UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_save_stocktake_counts(UUID, UUID, UUID, UUID, JSONB) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_transition_stocktake(UUID, UUID, UUID, UUID, INT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_transition_stocktake(UUID, UUID, UUID, UUID, INT, TEXT, BOOLEAN, TEXT) TO service_role;
