-- PENDING MIGRATION: customer_service_recovery.sql
-- Version 00048 is assigned to issue #198 in issue #85. The final name will be
-- supabase/migrations/00048_customer_service_recovery.sql. Move and rename this file only
-- when it is ready for integration, and never use another version.
--
-- Goodwill gestures made after a service problem. Informational only: nothing here changes
-- orders, payments, refunds or loyalty.
--
-- Rollout: purely additive, no backfill. Apply before deploying the application code
-- that calls these functions.

-- Targets for the composite foreign keys below. The first one also exists in 00030 and 00038.
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_restaurant_id_id ON public.orders (restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_restaurant_order_id ON public.feedback (restaurant_id, order_id, id);

CREATE TABLE IF NOT EXISTS public.service_recovery_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL,
  feedback_id UUID,
  category TEXT NOT NULL CHECK (category IN ('COMPLIMENTARY_ITEM', 'GOODWILL_CREDIT')),
  reason TEXT NOT NULL CHECK (reason ~ '[^[:space:]]' AND char_length(reason) <= 300),
  details TEXT NOT NULL CHECK (details ~ '[^[:space:]]' AND char_length(details) <= 1000),
  -- What the gesture was worth, for information. It is never charged, credited or refunded.
  value_paise INT CHECK (value_paise > 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_by UUID REFERENCES public.profiles(id),
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT CHECK (cancel_reason ~ '[^[:space:]]' AND char_length(cancel_reason) <= 300),
  idempotency_key TEXT NOT NULL,
  UNIQUE (restaurant_id, idempotency_key),
  CHECK ((status = 'CANCELLED') = (cancelled_by IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancel_reason IS NOT NULL)),
  -- The order must be from the same restaurant and the feedback from that same order.
  -- No ON DELETE action on purpose: deleting an order or feedback that has a record is
  -- refused, so history cannot disappear silently. Deleting the whole restaurant still works.
  FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id),
  FOREIGN KEY (restaurant_id, order_id, feedback_id) REFERENCES public.feedback (restaurant_id, order_id, id)
);
CREATE INDEX IF NOT EXISTS idx_service_recovery_records_history
  ON public.service_recovery_records (restaurant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_service_recovery_records_order
  ON public.service_recovery_records (restaurant_id, order_id);

-- No policies and no table grants, not even for the server. The functions below are the only
-- way in, so a record cannot be edited or deleted.
ALTER TABLE public.service_recovery_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_recovery_records FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rpc_create_service_recovery(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_order_number INT,
  p_link_feedback BOOLEAN,
  p_category TEXT,
  p_reason TEXT,
  p_details TEXT,
  p_value_paise INT,
  p_idempotency_key TEXT,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_feedback_id UUID;
  v_record public.service_recovery_records%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.restaurant_members
  WHERE id = p_actor_member_id AND restaurant_id = p_restaurant_id AND user_id = p_actor_user_id
    AND status = 'ACTIVE' AND role IN ('OWNER', 'MANAGER')
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:You are not authorized to manage service recovery records.' USING ERRCODE = 'P0001';
  END IF;

  SELECT id INTO v_order_id FROM public.orders
  WHERE restaurant_id = p_restaurant_id AND order_number = p_order_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Order not found.' USING ERRCODE = 'P0001';
  END IF;

  IF p_link_feedback THEN
    -- uq_feedback_order allows one feedback per order.
    SELECT id INTO v_feedback_id FROM public.feedback
    WHERE restaurant_id = p_restaurant_id AND order_id = v_order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This order has no feedback to link.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- A parallel request with the same key waits here, then finds the first record below.
  INSERT INTO public.service_recovery_records (
    restaurant_id, order_id, feedback_id, category, reason, details, value_paise, created_by, idempotency_key
  ) VALUES (
    p_restaurant_id, v_order_id, v_feedback_id, p_category, p_reason, p_details, p_value_paise,
    p_actor_user_id, p_idempotency_key
  )
  ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_record;

  IF NOT FOUND THEN
    SELECT * INTO v_record FROM public.service_recovery_records
    WHERE restaurant_id = p_restaurant_id AND idempotency_key = p_idempotency_key;
    IF (v_record.order_id, v_record.feedback_id, v_record.category, v_record.reason, v_record.details, v_record.value_paise)
       IS DISTINCT FROM (v_order_id, v_feedback_id, p_category, p_reason, p_details, p_value_paise) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This form was already saved with different content. Check the history first.' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('id', v_record.id, 'status', v_record.status, 'replayed', TRUE);
  END IF;

  -- Reason, details and value are left out of the audit log.
  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id, p_actor_user_id, p_actor_member_id, 'SERVICE_RECOVERY_CREATED', 'service_recovery',
    v_record.id::text,
    jsonb_build_object('orderId', v_order_id, 'orderNumber', p_order_number, 'category', p_category, 'status', 'ACTIVE'),
    p_ip_address
  );
  RETURN jsonb_build_object('id', v_record.id, 'status', v_record.status, 'replayed', FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_cancel_service_recovery(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_record_id UUID,
  p_reason TEXT,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_record public.service_recovery_records%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.restaurant_members
  WHERE id = p_actor_member_id AND restaurant_id = p_restaurant_id AND user_id = p_actor_user_id
    AND status = 'ACTIVE' AND role IN ('OWNER', 'MANAGER')
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:You are not authorized to manage service recovery records.' USING ERRCODE = 'P0001';
  END IF;

  IF p_reason IS NULL OR p_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Enter a reason for cancelling.' USING ERRCODE = 'P0001';
  END IF;

  -- The status check is part of the update, so of two parallel requests only one matches.
  UPDATE public.service_recovery_records
  SET status = 'CANCELLED', cancelled_by = p_actor_user_id, cancelled_at = NOW(), cancel_reason = p_reason
  WHERE id = p_record_id AND restaurant_id = p_restaurant_id AND status = 'ACTIVE'
  RETURNING * INTO v_record;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.service_recovery_records WHERE id = p_record_id AND restaurant_id = p_restaurant_id
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This record is already cancelled.' USING ERRCODE = 'P0001';
    END IF;
    RAISE EXCEPTION 'RESTRO_ERR:404:Service recovery record not found.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id, p_actor_user_id, p_actor_member_id, 'SERVICE_RECOVERY_CANCELLED', 'service_recovery',
    v_record.id::text,
    jsonb_build_object(
      'orderId', v_record.order_id,
      'orderNumber', (SELECT order_number FROM public.orders WHERE id = v_record.order_id),
      'category', v_record.category, 'previousStatus', 'ACTIVE', 'status', 'CANCELLED'),
    p_ip_address
  );
  RETURN jsonb_build_object('id', v_record.id, 'status', v_record.status);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_list_service_recovery(
  p_restaurant_id UUID,
  p_page INT,
  p_limit INT
) RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  -- One extra row tells whether there is an older page.
  WITH recent AS (
    SELECT * FROM public.service_recovery_records
    WHERE restaurant_id = p_restaurant_id
    ORDER BY created_at DESC, id DESC
    LIMIT p_limit + 1 OFFSET (p_page - 1) * p_limit
  ), items AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', r.id, 'orderNumber', o.order_number, 'category', r.category, 'reason', r.reason,
      'details', r.details, 'valuePaise', r.value_paise, 'status', r.status,
      'feedbackRating', f.overall_rating,
      'createdAt', r.created_at, 'createdBy', NULLIF(btrim(creator.full_name), ''),
      'cancelledAt', r.cancelled_at, 'cancelledBy', NULLIF(btrim(canceller.full_name), ''),
      'cancelReason', r.cancel_reason
    ) ORDER BY r.created_at DESC, r.id DESC), '[]'::jsonb) AS list
    FROM recent r
    JOIN public.orders o ON o.id = r.order_id
    LEFT JOIN public.feedback f ON f.id = r.feedback_id
    LEFT JOIN public.profiles creator ON creator.id = r.created_by
    LEFT JOIN public.profiles canceller ON canceller.id = r.cancelled_by
  )
  SELECT jsonb_build_object('records', list - p_limit, 'hasMore', jsonb_array_length(list) > p_limit) FROM items;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_service_recovery(UUID, UUID, UUID, INT, BOOLEAN, TEXT, TEXT, TEXT, INT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_service_recovery(UUID, UUID, UUID, INT, BOOLEAN, TEXT, TEXT, TEXT, INT, TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_cancel_service_recovery(UUID, UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_service_recovery(UUID, UUID, UUID, UUID, TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_list_service_recovery(UUID, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_list_service_recovery(UUID, INT, INT) TO service_role;
