-- Order support requests: a customer reports a problem with one order and staff triage it.
-- Kept apart from feedback (post-meal rating) and alerts (operational signals).
--
-- Rollout: purely additive, no backfill. Apply before deploying the application code
-- that calls these functions. Nothing here changes orders, payments or refunds.

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_restaurant_id_id ON public.orders (restaurant_id, id);

CREATE TABLE IF NOT EXISTS public.support_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL,
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  guest_session_id TEXT,
  category TEXT NOT NULL CHECK (category IN ('MISSING_ITEM', 'INCORRECT_ITEM', 'DELAY', 'PAYMENT', 'OTHER')),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  -- Raised by every staff change, so a stale screen cannot overwrite a newer one.
  version INT NOT NULL DEFAULT 1,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (restaurant_id, id),
  UNIQUE (order_id, idempotency_key),
  -- The request can only belong to the restaurant that owns the order.
  FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id) ON DELETE CASCADE
);

-- One unresolved request per problem type and order.
CREATE UNIQUE INDEX IF NOT EXISTS uq_support_requests_unresolved
  ON public.support_requests (order_id, category) WHERE status <> 'RESOLVED';
CREATE INDEX IF NOT EXISTS idx_support_requests_queue
  ON public.support_requests (restaurant_id, status, created_at);

CREATE TABLE IF NOT EXISTS public.support_request_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL,
  request_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('CREATED', 'ASSIGNED', 'RESPONDED', 'NOTE_ADDED', 'RESOLVED', 'REOPENED')),
  -- Only rows with is_public = true may be shown to the customer.
  is_public BOOLEAN NOT NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  message TEXT CHECK (char_length(message) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT (is_public AND kind IN ('ASSIGNED', 'NOTE_ADDED'))),
  FOREIGN KEY (restaurant_id, request_id)
    REFERENCES public.support_requests (restaurant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_support_request_events_history
  ON public.support_request_events (request_id, created_at);

-- No policies on purpose: internal notes live here, so browsers only reach these
-- tables through the server routes, which use the service role.
ALTER TABLE public.support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_request_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_requests, public.support_request_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.support_requests TO service_role;
GRANT SELECT, INSERT ON public.support_request_events TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_create_support_request(
  p_order_id UUID,
  p_table_session_id UUID,
  p_customer_id UUID,
  p_guest_session_id TEXT,
  p_category TEXT,
  p_description TEXT,
  p_idempotency_key TEXT,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request public.support_requests%ROWTYPE;
  v_description TEXT := btrim(COALESCE(p_description, ''));
BEGIN
  -- The lock makes parallel submissions for one order wait for each other.
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;

  -- Same answer for a missing order and someone else's order. COALESCE because
  -- comparing with a NULL identity gives NULL, which must not count as a match.
  IF NOT FOUND OR NOT COALESCE(
    (p_table_session_id IS NOT NULL AND v_order.table_session_id = p_table_session_id)
    OR (p_customer_id IS NOT NULL AND v_order.customer_id = p_customer_id)
    OR (p_guest_session_id IS NOT NULL AND v_order.guest_session_id = p_guest_session_id),
    FALSE
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Order not found.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_request FROM public.support_requests
  WHERE order_id = v_order.id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_request.category <> p_category OR v_request.description <> v_description THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This idempotency key was already used for a different report.' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('request', to_jsonb(v_request), 'replayed', TRUE);
  END IF;

  -- Mirror reportableCategories() in src/services/support/logic.ts.
  IF v_order.status::text IN ('COMPLETED', 'CANCELLED')
     AND v_order.updated_at < NOW() - INTERVAL '24 hours' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This order closed too long ago to report a problem.' USING ERRCODE = 'P0001';
  END IF;
  IF v_order.status::text = 'CANCELLED' AND p_category <> 'PAYMENT' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only payment concerns can be reported for a cancelled order.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.support_requests
    WHERE order_id = v_order.id AND category = p_category AND status <> 'RESOLVED'
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:The restaurant is already looking into this problem.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.support_requests (
    restaurant_id, order_id, customer_id, guest_session_id, category, description, idempotency_key
  ) VALUES (
    v_order.restaurant_id, v_order.id, p_customer_id, p_guest_session_id, p_category, v_description, p_idempotency_key
  ) RETURNING * INTO v_request;

  INSERT INTO public.support_request_events (restaurant_id, request_id, kind, is_public, actor_user_id)
  VALUES (v_request.restaurant_id, v_request.id, 'CREATED', TRUE, p_customer_id);

  -- The actor stays empty: this is the staff log and the reporter is a customer.
  INSERT INTO public.staff_audit_logs (restaurant_id, action, entity_type, entity_id, metadata, ip_address)
  VALUES (
    v_request.restaurant_id, 'SUPPORT_REQUEST_CREATED', 'support_request', v_request.id::text,
    jsonb_build_object('orderId', v_order.id, 'orderNumber', v_order.order_number, 'category', p_category),
    p_ip_address
  );

  RETURN jsonb_build_object('request', to_jsonb(v_request), 'replayed', FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_update_support_request(
  p_restaurant_id UUID,
  p_request_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_expected_version INT,
  p_action TEXT,
  p_message TEXT DEFAULT NULL,
  p_assignee_user_id UUID DEFAULT NULL,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.support_requests%ROWTYPE;
  v_updated public.support_requests%ROWTYPE;
  v_member public.restaurant_members%ROWTYPE;
  v_actor public.restaurant_members%ROWTYPE;
  v_target public.restaurant_members%ROWTYPE;
  v_can_manage BOOLEAN;
  v_message TEXT := NULLIF(btrim(COALESCE(p_message, '')), '');
  v_kind TEXT;
BEGIN
  v_kind := CASE p_action
    WHEN 'ASSIGN' THEN 'ASSIGNED'
    WHEN 'RESPOND' THEN 'RESPONDED'
    WHEN 'ADD_NOTE' THEN 'NOTE_ADDED'
    WHEN 'RESOLVE' THEN 'RESOLVED'
    WHEN 'REOPEN' THEN 'REOPENED'
  END;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Unknown support request action.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_request FROM public.support_requests
  WHERE id = p_request_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Support request not found.' USING ERRCODE = 'P0001';
  END IF;

  -- Lock actor and assignee in id order so two assignments cannot deadlock.
  FOR v_member IN
    SELECT * FROM public.restaurant_members
    WHERE restaurant_id = p_restaurant_id
      AND (id = p_actor_member_id OR (p_action = 'ASSIGN' AND user_id = p_assignee_user_id))
    ORDER BY id
    FOR SHARE
  LOOP
    -- Mirror SUPPORT_ROLES in src/services/support/logic.ts. Each of these roles
    -- has ALERTS_MANAGE by default, which the route checks as well.
    v_can_manage := v_member.status::text = 'ACTIVE'
      AND v_member.role::text IN ('OWNER', 'MANAGER', 'WAITER');
    IF v_member.id = p_actor_member_id AND v_member.user_id = p_actor_user_id AND v_can_manage THEN
      v_actor := v_member;
    END IF;
    IF v_member.user_id = p_assignee_user_id AND v_can_manage THEN
      v_target := v_member;
    END IF;
  END LOOP;

  IF v_actor.id IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:You are not authorized to handle support requests.' USING ERRCODE = 'P0001';
  END IF;

  -- IS DISTINCT FROM also rejects a NULL version.
  IF v_request.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This request has changed. Refresh and try again.' USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'REOPEN' AND v_request.status <> 'RESOLVED' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only a resolved request can be reopened.' USING ERRCODE = 'P0001';
  END IF;
  IF p_action IN ('ASSIGN', 'RESPOND', 'RESOLVE') AND v_request.status = 'RESOLVED' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This request is resolved. Reopen it first.' USING ERRCODE = 'P0001';
  END IF;
  IF p_action IN ('RESPOND', 'ADD_NOTE') AND v_message IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Enter a message.' USING ERRCODE = 'P0001';
  END IF;
  IF p_action IN ('ASSIGN', 'REOPEN') THEN
    v_message := NULL;
  END IF;

  IF p_action = 'ASSIGN' THEN
    IF v_actor.role::text = 'WAITER'
       AND (p_assignee_user_id IS DISTINCT FROM p_actor_user_id OR v_request.assigned_to IS NOT NULL) THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:Floor staff can only take unassigned requests themselves.' USING ERRCODE = 'P0001';
    END IF;
    IF v_target.id IS NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Choose an active team member who can handle support requests.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_action = 'REOPEN' AND EXISTS (
    SELECT 1 FROM public.support_requests
    WHERE order_id = v_request.order_id AND category = v_request.category AND status <> 'RESOLVED'
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:The customer has a newer open report for this problem.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.support_requests SET
    status = CASE p_action
      WHEN 'RESOLVE' THEN 'RESOLVED'
      WHEN 'REOPEN' THEN 'OPEN'
      WHEN 'ADD_NOTE' THEN status
      ELSE 'IN_PROGRESS'
    END,
    assigned_to = CASE WHEN p_action = 'ASSIGN' THEN p_assignee_user_id ELSE assigned_to END,
    resolved_at = CASE p_action WHEN 'RESOLVE' THEN NOW() WHEN 'REOPEN' THEN NULL ELSE resolved_at END,
    version = version + 1,
    updated_at = NOW()
  WHERE id = v_request.id
  RETURNING * INTO v_updated;

  INSERT INTO public.support_request_events (restaurant_id, request_id, kind, is_public, actor_user_id, message)
  VALUES (p_restaurant_id, v_request.id, v_kind, p_action NOT IN ('ASSIGN', 'ADD_NOTE'), p_actor_user_id, v_message);

  -- Message text is left out of the audit log.
  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id, p_actor_user_id, p_actor_member_id, 'SUPPORT_REQUEST_' || v_kind, 'support_request',
    v_request.id::text,
    jsonb_build_object('orderId', v_request.order_id, 'category', v_request.category, 'status', v_updated.status)
      || CASE WHEN p_action = 'ASSIGN' THEN jsonb_build_object(
           'previousAssigneeId', v_request.assigned_to, 'newAssigneeId', p_assignee_user_id)
         ELSE '{}'::jsonb END,
    p_ip_address
  );

  RETURN to_jsonb(v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_support_request(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_support_request(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.rpc_update_support_request(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_support_request(UUID, UUID, UUID, UUID, INT, TEXT, TEXT, UUID, TEXT) TO service_role;
