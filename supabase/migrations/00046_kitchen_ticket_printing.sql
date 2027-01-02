-- The audit log records requests to print, not physical printer delivery.
-- Use the station ticket as the entity when an order has multiple destinations.
CREATE INDEX idx_kitchen_print_requests
  ON public.staff_audit_logs (restaurant_id, entity_id, (metadata->>'requestId'))
  WHERE action IN ('KITCHEN_TICKET_PRINT', 'KITCHEN_TICKET_REPRINT');

CREATE FUNCTION public.rpc_kitchen_ticket_print(
  p_restaurant_id uuid, p_actor_user_id uuid, p_actor_member_id uuid,
  p_order_id uuid, p_station_ticket_id uuid, p_request_id uuid, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  actor_role public.member_role;
  ticket_key text := coalesce(p_station_ticket_id, p_order_id)::text;
  station_name text;
  order_row public.orders%ROWTYPE;
  table_number text;
  lines jsonb;
  printed boolean;
  prior public.staff_audit_logs%ROWTYPE;
BEGIN
  SELECT role INTO actor_role FROM public.restaurant_members
    WHERE restaurant_id = p_restaurant_id AND id = p_actor_member_id
      AND user_id = p_actor_user_id AND status = 'ACTIVE';
  IF actor_role IS NULL OR actor_role NOT IN ('KITCHEN', 'OWNER', 'MANAGER') THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Kitchen access required.';
  END IF;
  IF p_reason IS NOT NULL AND (p_request_id IS NULL OR p_reason NOT IN ('LOST', 'UNREADABLE', 'DAMAGED')) THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid reprint reason.';
  END IF;

  -- Serialize print requests on the parent order. A preview is read-only.
  IF p_request_id IS NOT NULL THEN
    PERFORM 1 FROM public.orders WHERE id = p_order_id AND restaurant_id = p_restaurant_id FOR UPDATE;
  END IF;
  SELECT * INTO order_row FROM public.orders WHERE id = p_order_id AND restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:404:Kitchen ticket not found.'; END IF;

  IF p_station_ticket_id IS NULL THEN
    -- Never let a station-managed order fall back to an unrestricted legacy print.
    IF EXISTS (SELECT 1 FROM public.preparation_station_tickets
      WHERE restaurant_id = p_restaurant_id AND order_id = p_order_id) THEN
      RAISE EXCEPTION 'RESTRO_ERR:403:Select a permitted station ticket.';
    END IF;
  ELSE
    SELECT s.name INTO station_name
    FROM public.preparation_station_tickets t
    JOIN public.preparation_stations s ON s.id = t.station_id AND s.restaurant_id = t.restaurant_id
    WHERE t.id = p_station_ticket_id AND t.restaurant_id = p_restaurant_id AND t.order_id = p_order_id
      AND (actor_role IN ('OWNER', 'MANAGER') OR EXISTS (
        SELECT 1 FROM public.preparation_station_members sm
        WHERE sm.restaurant_id = t.restaurant_id AND sm.station_id = t.station_id
          AND sm.member_id = p_actor_member_id
      ));
    IF NOT FOUND THEN RAISE EXCEPTION 'RESTRO_ERR:403:Station ticket unavailable.'; END IF;
  END IF;

  SELECT t.table_number INTO table_number FROM public.restaurant_tables t
    WHERE t.restaurant_id = p_restaurant_id AND t.id = order_row.table_id;
  -- Allowlist at the database boundary, including nested modifiers. Older schemas
  -- lack voided_quantity, so use zero if the optional void migration is absent.
  SELECT jsonb_agg(jsonb_build_object(
    'name', i.item_name_snapshot,
    'quantity', i.quantity - coalesce((to_jsonb(i)->>'voided_quantity')::int, 0),
    'note', i.special_instructions,
    'modifiers', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'group', m->>'groupName', 'name', m->>'name'
    )), '[]'::jsonb) FROM jsonb_array_elements(i.customization_snapshot) m)
  ) ORDER BY i.created_at, i.id) INTO lines
  FROM public.order_items i
  WHERE i.restaurant_id = p_restaurant_id AND i.order_id = p_order_id
    AND i.quantity > coalesce((to_jsonb(i)->>'voided_quantity')::int, 0)
    AND (p_station_ticket_id IS NULL OR EXISTS (
      SELECT 1 FROM public.preparation_station_ticket_items ti
      WHERE ti.restaurant_id = i.restaurant_id AND ti.order_id = i.order_id
        AND ti.ticket_id = p_station_ticket_id AND ti.order_item_id = i.id
    ));
  IF lines IS NULL THEN RAISE EXCEPTION 'RESTRO_ERR:409:No items to print.'; END IF;

  SELECT EXISTS (SELECT 1 FROM public.staff_audit_logs
    WHERE restaurant_id = p_restaurant_id AND entity_id = ticket_key
      AND action IN ('KITCHEN_TICKET_PRINT', 'KITCHEN_TICKET_REPRINT')) INTO printed;
  IF p_request_id IS NOT NULL THEN
    SELECT * INTO prior FROM public.staff_audit_logs
      WHERE restaurant_id = p_restaurant_id AND entity_id = ticket_key
        AND action IN ('KITCHEN_TICKET_PRINT', 'KITCHEN_TICKET_REPRINT')
        AND metadata->>'requestId' = p_request_id::text;
    IF FOUND THEN
      IF prior.actor_member_id IS DISTINCT FROM p_actor_member_id
        OR prior.metadata->>'reprintReason' IS DISTINCT FROM p_reason THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:Print request already used.';
      END IF;
    ELSE
      IF printed AND p_reason IS NULL THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:Already printed. Reopen the ticket to request a reprint.';
      ELSIF NOT printed AND p_reason IS NOT NULL THEN
        RAISE EXCEPTION 'RESTRO_ERR:409:Print the original ticket first.';
      END IF;
      INSERT INTO public.staff_audit_logs (
        restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata
      ) VALUES (
        p_restaurant_id, p_actor_user_id, p_actor_member_id,
        CASE WHEN printed THEN 'KITCHEN_TICKET_REPRINT' ELSE 'KITCHEN_TICKET_PRINT' END,
        'kitchen_ticket', ticket_key, jsonb_build_object(
          'orderId', p_order_id, 'orderNumber', order_row.order_number,
          'requestId', p_request_id, 'reprintReason', p_reason
        )
      );
    END IF;
    printed := true;
  END IF;
  RETURN jsonb_build_object(
    'orderNumber', order_row.order_number, 'tableNumber', table_number, 'stationName', station_name,
    'note', order_row.special_instructions, 'items', lines, 'printed', printed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_kitchen_ticket_print(uuid, uuid, uuid, uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_kitchen_ticket_print(uuid, uuid, uuid, uuid, uuid, uuid, text)
  TO service_role;
