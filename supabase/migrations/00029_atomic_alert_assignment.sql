-- Make operational alert assignment and its ALERT_ASSIGNED audit log atomic,
-- and authoritatively revalidate both actor authorization and target eligibility
-- under row locks inside the transaction to prevent TOCTOU gaps.
--
-- Rollout: purely additive. No table, column, policy or data changes and no
-- backfill are required. Apply this file before deploying the application code
-- that calls public.rpc_assign_alert().

CREATE OR REPLACE FUNCTION public.rpc_assign_alert(
  p_restaurant_id UUID,
  p_alert_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_assignee_user_id UUID,
  p_expected_assignee_id UUID,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_alert public.alerts%ROWTYPE;
  v_member_row public.restaurant_members%ROWTYPE;
  v_actor public.restaurant_members%ROWTYPE;
  v_target public.restaurant_members%ROWTYPE;
  v_actor_found BOOLEAN := FALSE;
  v_target_found BOOLEAN := FALSE;
  v_recipient_roles TEXT[];
  v_actor_has_alerts_manage BOOLEAN := FALSE;
  v_target_has_alerts_manage BOOLEAN := FALSE;
  v_updated public.alerts%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF p_restaurant_id IS NULL
     OR p_alert_id IS NULL
     OR p_actor_user_id IS NULL
     OR p_actor_member_id IS NULL
     OR p_assignee_user_id IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid alert assignment parameters.' USING ERRCODE = 'P0001';
  END IF;

  -- Lock the alert row so competing assignment requests serialize cleanly.
  SELECT *
  INTO v_alert
  FROM public.alerts
  WHERE id = p_alert_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Alert not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_alert.status = 'RESOLVED' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Cannot assign a resolved alert.' USING ERRCODE = 'P0001';
  END IF;

  -- Mirror ALERT_TYPE_RECIPIENTS in src/services/alerts/logic.ts.
  v_recipient_roles := CASE v_alert.type::text
    WHEN 'NEW_ORDER' THEN ARRAY['KITCHEN', 'WAITER', 'OWNER', 'MANAGER']
    WHEN 'ORDER_READY' THEN ARRAY['WAITER', 'OWNER', 'MANAGER']
    WHEN 'CALL_WAITER' THEN ARRAY['WAITER', 'OWNER', 'MANAGER']
    WHEN 'BILL_REQUEST' THEN ARRAY['WAITER', 'OWNER', 'MANAGER']
    WHEN 'LOW_STOCK' THEN ARRAY['KITCHEN', 'OWNER', 'MANAGER']
    WHEN 'PAYMENT_FAILED' THEN ARRAY['OWNER', 'MANAGER', 'WAITER']
    WHEN 'ORDER_DELAYED' THEN ARRAY['KITCHEN', 'WAITER', 'OWNER', 'MANAGER']
    WHEN 'CUSTOMER_FEEDBACK' THEN ARRAY['OWNER', 'MANAGER']
    ELSE ARRAY['OWNER', 'MANAGER']
  END;

  -- Lock actor and target membership rows together in deterministic id order
  -- (FOR SHARE) to prevent AB-BA deadlocks and close role/permission TOCTOU gaps.
  FOR v_member_row IN
    SELECT *
    FROM public.restaurant_members
    WHERE restaurant_id = p_restaurant_id
      AND (id = p_actor_member_id OR user_id = p_assignee_user_id)
    ORDER BY id
    FOR SHARE
  LOOP
    IF v_member_row.id = p_actor_member_id
       AND v_member_row.user_id = p_actor_user_id THEN
      v_actor := v_member_row;
      v_actor_found := TRUE;
    END IF;
    IF v_member_row.user_id = p_assignee_user_id THEN
      v_target := v_member_row;
      v_target_found := TRUE;
    END IF;
  END LOOP;

  -- Revalidate acting member authorization against committed DB state.
  IF NOT v_actor_found THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Acting staff member is not authorized for this restaurant.' USING ERRCODE = 'P0001';
  END IF;

  IF v_actor.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Acting staff member is not active.' USING ERRCODE = 'P0001';
  END IF;

  -- Mirror hasPermission(..., 'ALERTS_MANAGE') in src/lib/permissions/rbac.ts.
  v_actor_has_alerts_manage :=
    v_actor.role::text IN ('OWNER', 'MANAGER', 'WAITER')
    OR COALESCE(
      jsonb_typeof(v_actor.permissions) = 'array'
      AND v_actor.permissions ? 'ALERTS_MANAGE',
      FALSE
    );

  IF NOT v_actor_has_alerts_manage THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Missing required permission: ALERTS_MANAGE' USING ERRCODE = 'P0001';
  END IF;

  IF v_actor.role::text IN ('OWNER', 'MANAGER') THEN
    -- Authorised to assign or reassign any eligible target member.
    NULL;
  ELSIF v_actor.role::text = 'WAITER' THEN
    IF p_assignee_user_id <> p_actor_user_id THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:Waiters can only assign alerts to themselves.' USING ERRCODE = 'P0001';
    END IF;
    IF NOT ('WAITER' = ANY(v_recipient_roles)) THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:This alert type is not routed to floor staff.' USING ERRCODE = 'P0001';
    END IF;
    IF p_expected_assignee_id IS NOT NULL OR v_alert.assigned_to IS NOT NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Waiters can only self-assign unassigned alerts.' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:403:Role % is not authorized to assign alerts.', v_actor.role USING ERRCODE = 'P0001';
  END IF;

  -- IS DISTINCT FROM handles NULL vs NULL and NULL vs UUID safely.
  IF v_alert.assigned_to IS DISTINCT FROM p_expected_assignee_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Alert assignment has changed. Refresh and try again.' USING ERRCODE = 'P0001';
  END IF;

  -- Revalidate target member status, permissions, and alert-type suitability.
  IF NOT v_target_found THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Target staff member does not belong to this restaurant.' USING ERRCODE = 'P0001';
  END IF;

  IF v_target.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Target staff member is not active.' USING ERRCODE = 'P0001';
  END IF;

  v_target_has_alerts_manage :=
    v_target.role::text IN ('OWNER', 'MANAGER', 'WAITER')
    OR COALESCE(
      jsonb_typeof(v_target.permissions) = 'array'
      AND v_target.permissions ? 'ALERTS_MANAGE',
      FALSE
    );

  IF NOT v_target_has_alerts_manage
     OR NOT (v_target.role::text = ANY(v_recipient_roles)) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Target staff member is not eligible to handle this alert type.' USING ERRCODE = 'P0001';
  END IF;

  -- No-op reassignment: return current row without writing a duplicate audit log.
  IF v_alert.assigned_to IS NOT DISTINCT FROM p_assignee_user_id THEN
    RETURN to_jsonb(v_alert);
  END IF;

  UPDATE public.alerts
  SET assigned_to = p_assignee_user_id,
      updated_at = v_now
  WHERE id = v_alert.id
    AND restaurant_id = p_restaurant_id
    AND status <> 'RESOLVED'
    AND assigned_to IS NOT DISTINCT FROM p_expected_assignee_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Alert assignment has changed or the alert was resolved. Refresh and try again.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.staff_audit_logs (
    restaurant_id,
    actor_user_id,
    actor_member_id,
    action,
    entity_type,
    entity_id,
    metadata,
    ip_address
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'ALERT_ASSIGNED',
    'alert',
    v_alert.id::text,
    jsonb_build_object(
      'alertId', v_alert.id::text,
      'alertType', v_alert.type,
      'previousAssigneeId', v_alert.assigned_to,
      'newAssigneeId', p_assignee_user_id,
      'relatedEntityId', v_alert.related_entity_id
    ),
    p_ip_address
  );

  RETURN to_jsonb(v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_assign_alert(UUID, UUID, UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_assign_alert(UUID, UUID, UUID, UUID, UUID, UUID, TEXT) TO service_role;
