-- PENDING MIGRATION: menu_item_concurrency.sql
-- DO NOT assign a numeric prefix inside supabase/migrations/ until issue #85 assigns
-- a migration version for PR #206 (issue #203). Once #85 assigns a version, move this
-- file to supabase/migrations/<assigned_version>_menu_item_concurrency.sql.
--
-- Purpose: Make menu-item optimistic concurrency checks, scalar/schedule updates,
-- customization replacement, and audit logging execute inside a single atomic
-- PostgreSQL transaction under the existing FOR UPDATE row lock in rpc_update_menu_item.
--
-- Rollout: Backward-compatible with existing 19-arg positional callers via trailing
-- defaults. Deploy this migration before deploying app code that passes the new named
-- parameters (p_expected_updated_at, p_availability_windows, p_update_availability_windows).
-- Rollback: Restore the 19-arg rpc_update_menu_item definition from 00003_supabase_rpc_functions.sql.

-- Drop the previous 19-arg overload so PostgREST resolves the single canonical RPC cleanly.
DROP FUNCTION IF EXISTS public.rpc_update_menu_item(
  UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, INT, TEXT, BOOLEAN,
  dietary_type, INT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, JSONB, TEXT
);

CREATE OR REPLACE FUNCTION public.rpc_update_menu_item(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_item_id UUID,
  p_category_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_update_description BOOLEAN DEFAULT false,
  p_price_paise INT DEFAULT NULL,
  p_image_url TEXT DEFAULT NULL,
  p_update_image_url BOOLEAN DEFAULT false,
  p_dietary_type dietary_type DEFAULT NULL,
  p_prep_time_minutes INT DEFAULT NULL,
  p_is_available BOOLEAN DEFAULT NULL,
  p_is_popular BOOLEAN DEFAULT NULL,
  p_is_recommended BOOLEAN DEFAULT NULL,
  p_replace_customizations BOOLEAN DEFAULT false,
  p_customizations JSONB DEFAULT '[]'::jsonb,
  p_ip_address TEXT DEFAULT NULL,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL,
  p_availability_windows JSONB DEFAULT NULL,
  p_update_availability_windows BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.menu_items%ROWTYPE;
  v_updated public.menu_items%ROWTYPE;
  v_next_updated_at TIMESTAMPTZ;
  v_c JSONB;
  v_cust public.menu_item_customizations%ROWTYPE;
  v_custs JSONB := '[]'::jsonb;
  v_idx INT := 0;
BEGIN
  -- Lock the row for the entire transaction so no intervening update can slip
  -- between the version check, customization replacement, and audit write.
  SELECT * INTO v_existing
  FROM public.menu_items
  WHERE id = p_item_id AND restaurant_id = p_restaurant_id AND is_archived = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Menu item not found.' USING ERRCODE = 'P0001';
  END IF;

  IF p_expected_updated_at IS NOT NULL AND v_existing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This menu item was changed by another staff member since you loaded it. Refresh to review the latest values before saving.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_category_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.menu_categories
      WHERE id = p_category_id AND restaurant_id = p_restaurant_id AND archived_at IS NULL
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Target category not found.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Strictly monotonic at microsecond resolution using PostgreSQL's own clock.
  v_next_updated_at := GREATEST(clock_timestamp(), v_existing.updated_at + interval '1 microsecond');

  UPDATE public.menu_items
  SET category_id = COALESCE(p_category_id, category_id),
      name = COALESCE(p_name, name),
      description = CASE WHEN p_update_description THEN NULLIF(p_description, '') ELSE description END,
      price_paise = COALESCE(p_price_paise, price_paise),
      image_url = CASE WHEN p_update_image_url THEN NULLIF(p_image_url, '') ELSE image_url END,
      dietary_type = COALESCE(p_dietary_type, dietary_type),
      prep_time_minutes = COALESCE(p_prep_time_minutes, prep_time_minutes),
      is_available = COALESCE(p_is_available, is_available),
      is_popular = COALESCE(p_is_popular, is_popular),
      is_recommended = COALESCE(p_is_recommended, is_recommended),
      availability_windows = CASE WHEN p_update_availability_windows THEN p_availability_windows ELSE availability_windows END,
      updated_at = v_next_updated_at
  WHERE id = v_existing.id
  RETURNING * INTO v_updated;

  IF p_replace_customizations THEN
    DELETE FROM public.menu_item_customizations WHERE menu_item_id = v_existing.id;
    FOR v_c IN SELECT * FROM jsonb_array_elements(COALESCE(p_customizations, '[]'::jsonb))
    LOOP
      INSERT INTO public.menu_item_customizations (
        restaurant_id, menu_item_id, group_name, option_type, name, price_delta_paise,
        is_required, max_selections, is_available, display_order
      ) VALUES (
        p_restaurant_id,
        v_existing.id,
        v_c->>'groupName',
        (v_c->>'optionType')::customization_type,
        v_c->>'name',
        COALESCE((v_c->>'priceDeltaPaise')::int, 0),
        COALESCE((v_c->>'isRequired')::boolean, false),
        CASE WHEN (v_c->>'optionType') = 'VARIANT' THEN 1 ELSE COALESCE((v_c->>'maxSelections')::int, 1) END,
        COALESCE((v_c->>'isAvailable')::boolean, true),
        COALESCE((v_c->>'displayOrder')::int, v_idx)
      )
      RETURNING * INTO v_cust;

      v_custs := v_custs || to_jsonb(v_cust);
      v_idx := v_idx + 1;
    END LOOP;
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.display_order, c.name), '[]'::jsonb)
    INTO v_custs
    FROM public.menu_item_customizations c
    WHERE c.menu_item_id = v_existing.id;
  END IF;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'MENU_ITEM_UPDATED',
    'menu_item',
    v_existing.id::text,
    jsonb_build_object('name', v_updated.name, 'isAvailable', v_updated.is_available),
    p_ip_address
  );

  RETURN jsonb_build_object('item', to_jsonb(v_updated), 'customizations', v_custs);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_update_menu_item(
  UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, INT, TEXT, BOOLEAN,
  dietary_type, INT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, JSONB, TEXT,
  TIMESTAMPTZ, JSONB, BOOLEAN
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_update_menu_item(
  UUID, UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, INT, TEXT, BOOLEAN,
  dietary_type, INT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, JSONB, TEXT,
  TIMESTAMPTZ, JSONB, BOOLEAN
) TO service_role;
