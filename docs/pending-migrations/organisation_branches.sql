-- PENDING MIGRATION: organisation_branches.sql (#191)
-- DO NOT assign a numeric prefix inside supabase/migrations/ until the version
-- is confirmed in issue #85. Issue #85 lists 00054 as next available, but that
-- still needs maintainer confirmation for this feature before integration.
-- Once confirmed, move this file to
-- supabase/migrations/<confirmed_version>_organisation_branches.sql and apply
-- it before deploying the matching application code.
--
-- Model: a branch is a restaurant row. Every existing tenant scoped table
-- (menus, tables, staff, orders, customers, reservations, inventory) already
-- keys off restaurant_id, so grouping restaurants under an organisation gives
-- each branch independent data with no change to those tables and no shared
-- inventory. The organisation only adds ownership, branch management and a
-- consolidated view across the branches a user is authorised for.

CREATE TABLE IF NOT EXISTS public.organisations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  slug TEXT NOT NULL CHECK (
    char_length(slug) BETWEEN 3 AND 60
    AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  owner_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_organisations_slug ON public.organisations(slug);
CREATE INDEX IF NOT EXISTS idx_organisations_owner ON public.organisations(owner_user_id);

ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS organisation_id UUID
    REFERENCES public.organisations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_restaurants_organisation
  ON public.restaurants(organisation_id, is_active);

ALTER TABLE public.organisations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organisations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organisations TO service_role;

-- Backfill: every existing restaurant becomes the first branch of its own
-- organisation, owned by its earliest active OWNER member. Restaurants with
-- no active owner stay ungrouped until an owner claims them through
-- rpc_ensure_organisation_for_restaurant. Idempotent: linked rows are skipped
-- and an organisation slug already taken is never reused for another branch.
DO $$
DECLARE
  v_restaurant RECORD;
  v_owner UUID;
  v_org_id UUID;
BEGIN
  FOR v_restaurant IN
    SELECT r.id, r.slug, r.name
    FROM public.restaurants r
    WHERE r.organisation_id IS NULL
    ORDER BY r.created_at, r.id
  LOOP
    SELECT m.user_id INTO v_owner
    FROM public.restaurant_members m
    WHERE m.restaurant_id = v_restaurant.id
      AND m.role = 'OWNER'
      AND m.status = 'ACTIVE'
    ORDER BY m.joined_at NULLS LAST, m.created_at, m.id
    LIMIT 1;

    IF v_owner IS NULL THEN
      CONTINUE;
    END IF;

    IF EXISTS (SELECT 1 FROM public.organisations o WHERE o.slug = v_restaurant.slug) THEN
      CONTINUE;
    END IF;

    INSERT INTO public.organisations (name, slug, owner_user_id)
    VALUES (v_restaurant.name, v_restaurant.slug, v_owner)
    RETURNING id INTO v_org_id;

    UPDATE public.restaurants
    SET organisation_id = v_org_id, updated_at = NOW()
    WHERE id = v_restaurant.id AND organisation_id IS NULL;
  END LOOP;
END $$;

-- New registrations create their organisation and first branch atomically.
-- Same signature and result as 00003 so existing callers keep working.
CREATE OR REPLACE FUNCTION public.rpc_create_restaurant_with_owner(
  p_user_id UUID,
  p_user_email TEXT,
  p_full_name TEXT,
  p_phone TEXT,
  p_slug TEXT,
  p_restaurant_name TEXT,
  p_address TEXT,
  p_restaurant_email TEXT,
  p_currency TEXT,
  p_timezone TEXT,
  p_restaurant_type TEXT,
  p_tax_rate_percent NUMERIC,
  p_service_charge_percent NUMERIC,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organisation public.organisations%ROWTYPE;
  v_restaurant public.restaurants%ROWTYPE;
  v_member public.restaurant_members%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.restaurants WHERE slug = p_slug)
     OR EXISTS (SELECT 1 FROM public.organisations WHERE slug = p_slug) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:That restaurant URL slug is already taken. Choose another.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.profiles (id, full_name, email, phone)
  VALUES (p_user_id, p_full_name, p_user_email, p_phone)
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    phone = EXCLUDED.phone,
    updated_at = NOW();

  INSERT INTO public.organisations (name, slug, owner_user_id)
  VALUES (p_restaurant_name, p_slug, p_user_id)
  RETURNING * INTO v_organisation;

  INSERT INTO public.restaurants (
    organisation_id, slug, name, address, phone, email, currency, timezone,
    restaurant_type, tax_config, onboarding_progress
  ) VALUES (
    v_organisation.id,
    p_slug,
    p_restaurant_name,
    p_address,
    p_phone,
    COALESCE(NULLIF(p_restaurant_email, ''), p_user_email),
    p_currency,
    p_timezone,
    p_restaurant_type,
    jsonb_build_object(
      'taxRatePercent', p_tax_rate_percent,
      'serviceChargePercent', p_service_charge_percent,
      'gstin', NULL,
      'legalName', NULL,
      'pricesIncludeTax', false
    ),
    jsonb_build_object(
      'profileCompleted', true,
      'menuAdded', false,
      'tablesConfigured', false,
      'qrGenerated', false,
      'staffInvited', false,
      'paymentsConfigured', false,
      'inventoryConfigured', false
    )
  )
  RETURNING * INTO v_restaurant;

  INSERT INTO public.restaurant_members (
    restaurant_id, user_id, role, status, permissions, joined_at, last_active_at
  ) VALUES (
    v_restaurant.id, p_user_id, 'OWNER', 'ACTIVE', '[]'::jsonb, NOW(), NOW()
  )
  RETURNING * INTO v_member;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    v_restaurant.id,
    p_user_id,
    v_member.id,
    'RESTAURANT_CREATED_WITH_OWNER',
    'restaurant',
    v_restaurant.id::text,
    jsonb_build_object(
      'slug', v_restaurant.slug,
      'restaurantName', v_restaurant.name,
      'organisationId', v_organisation.id
    ),
    p_ip_address
  );

  RETURN jsonb_build_object(
    'restaurant', to_jsonb(v_restaurant),
    'member', to_jsonb(v_member),
    'organisation', to_jsonb(v_organisation)
  );
END;
$$;

-- Claim an ungrouped restaurant into a new organisation. Only an active OWNER
-- member of that restaurant may do this, so a manager or waiter can never
-- pull a branch into an organisation they control.
CREATE OR REPLACE FUNCTION public.rpc_ensure_organisation_for_restaurant(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_restaurant public.restaurants%ROWTYPE;
  v_organisation public.organisations%ROWTYPE;
  v_member_id UUID;
BEGIN
  SELECT * INTO v_restaurant
  FROM public.restaurants
  WHERE id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Restaurant not found.' USING ERRCODE = 'P0001';
  END IF;

  SELECT m.id INTO v_member_id
  FROM public.restaurant_members m
  WHERE m.restaurant_id = p_restaurant_id
    AND m.user_id = p_actor_user_id
    AND m.role = 'OWNER'
    AND m.status = 'ACTIVE'
  LIMIT 1;

  IF v_member_id IS NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Only an active restaurant owner can manage its organisation.' USING ERRCODE = 'P0001';
  END IF;

  IF v_restaurant.organisation_id IS NOT NULL THEN
    SELECT * INTO v_organisation
    FROM public.organisations
    WHERE id = v_restaurant.organisation_id;
    RETURN to_jsonb(v_organisation);
  END IF;

  IF EXISTS (SELECT 1 FROM public.organisations WHERE slug = v_restaurant.slug) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:An organisation already uses this slug. Ask support to link this restaurant manually.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.organisations (name, slug, owner_user_id)
  VALUES (v_restaurant.name, v_restaurant.slug, p_actor_user_id)
  RETURNING * INTO v_organisation;

  UPDATE public.restaurants
  SET organisation_id = v_organisation.id, updated_at = NOW()
  WHERE id = v_restaurant.id;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    v_restaurant.id, p_actor_user_id, v_member_id,
    'ORGANISATION_CREATED', 'organisation', v_organisation.id::text,
    jsonb_build_object('slug', v_organisation.slug, 'branchId', v_restaurant.id),
    p_ip_address
  );

  RETURN to_jsonb(v_organisation);
END;
$$;

-- Create an additional branch under an organisation. The branch starts empty:
-- its own menu, tables, staff, hours and settings, with only the organisation
-- owner as a member. Nothing is copied from a sibling branch.
CREATE OR REPLACE FUNCTION public.rpc_create_organisation_branch(
  p_organisation_id UUID,
  p_actor_user_id UUID,
  p_slug TEXT,
  p_name TEXT,
  p_address TEXT,
  p_phone TEXT,
  p_email TEXT,
  p_currency TEXT,
  p_timezone TEXT,
  p_restaurant_type TEXT,
  p_opening_hours JSONB,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organisation public.organisations%ROWTYPE;
  v_restaurant public.restaurants%ROWTYPE;
  v_member public.restaurant_members%ROWTYPE;
  v_slug TEXT := lower(btrim(COALESCE(p_slug, '')));
BEGIN
  SELECT * INTO v_organisation
  FROM public.organisations
  WHERE id = p_organisation_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_organisation.is_active THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Organisation not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_organisation.owner_user_id <> p_actor_user_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Only the organisation owner can add branches.' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(v_slug) NOT BETWEEN 3 AND 60
     OR v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Branch slug may only contain lowercase letters, numbers, and hyphens.' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(btrim(COALESCE(p_name, ''))) NOT BETWEEN 2 AND 120
     OR char_length(btrim(COALESCE(p_address, ''))) NOT BETWEEN 5 AND 300
     OR char_length(btrim(COALESCE(p_phone, ''))) NOT BETWEEN 7 AND 25 THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Branch name, address, and phone are required.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.restaurants WHERE slug = v_slug)
     OR EXISTS (SELECT 1 FROM public.organisations WHERE slug = v_slug) THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:That branch URL slug is already taken. Choose another.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.restaurants (
    organisation_id, slug, name, address, phone, email, currency, timezone,
    restaurant_type, opening_hours, onboarding_progress
  ) VALUES (
    v_organisation.id,
    v_slug,
    btrim(p_name),
    btrim(p_address),
    btrim(p_phone),
    NULLIF(btrim(COALESCE(p_email, '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(p_currency, '')), ''), 'INR'),
    COALESCE(NULLIF(btrim(COALESCE(p_timezone, '')), ''), 'Asia/Kolkata'),
    COALESCE(NULLIF(btrim(COALESCE(p_restaurant_type, '')), ''), 'DINE_IN'),
    COALESCE(p_opening_hours, '{"mon":"09:00-23:00","tue":"09:00-23:00","wed":"09:00-23:00","thu":"09:00-23:00","fri":"09:00-23:00","sat":"09:00-23:00","sun":"09:00-23:00"}'::jsonb),
    jsonb_build_object(
      'profileCompleted', true,
      'menuAdded', false,
      'tablesConfigured', false,
      'qrGenerated', false,
      'staffInvited', false,
      'paymentsConfigured', false,
      'inventoryConfigured', false
    )
  )
  RETURNING * INTO v_restaurant;

  INSERT INTO public.restaurant_members (
    restaurant_id, user_id, role, status, permissions, joined_at, last_active_at
  ) VALUES (
    v_restaurant.id, p_actor_user_id, 'OWNER', 'ACTIVE', '[]'::jsonb, NOW(), NOW()
  )
  RETURNING * INTO v_member;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    v_restaurant.id, p_actor_user_id, v_member.id,
    'BRANCH_CREATED', 'restaurant', v_restaurant.id::text,
    jsonb_build_object(
      'organisationId', v_organisation.id,
      'slug', v_restaurant.slug,
      'branchName', v_restaurant.name
    ),
    p_ip_address
  );

  RETURN jsonb_build_object(
    'branch', to_jsonb(v_restaurant),
    'member', to_jsonb(v_member)
  );
END;
$$;

-- Activate or deactivate a branch. Deactivation never strands diners: a
-- branch with an active dining session stays open until staff close or
-- transfer those sessions, and the last active branch cannot be switched off
-- because that would lock the owner out of every portal.
CREATE OR REPLACE FUNCTION public.rpc_set_branch_active(
  p_organisation_id UUID,
  p_actor_user_id UUID,
  p_branch_id UUID,
  p_is_active BOOLEAN,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organisation public.organisations%ROWTYPE;
  v_branch public.restaurants%ROWTYPE;
  v_member_id UUID;
BEGIN
  SELECT * INTO v_organisation
  FROM public.organisations
  WHERE id = p_organisation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Organisation not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_organisation.owner_user_id <> p_actor_user_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Only the organisation owner can activate or deactivate branches.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_branch
  FROM public.restaurants
  WHERE id = p_branch_id AND organisation_id = p_organisation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Branch not found in this organisation.' USING ERRCODE = 'P0001';
  END IF;

  IF v_branch.is_active = p_is_active THEN
    RETURN to_jsonb(v_branch);
  END IF;

  IF NOT p_is_active THEN
    IF EXISTS (
      SELECT 1 FROM public.table_sessions s
      WHERE s.restaurant_id = v_branch.id AND s.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Close or transfer active dining sessions before deactivating this branch.' USING ERRCODE = 'P0001';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.restaurants r
      WHERE r.organisation_id = p_organisation_id
        AND r.id <> v_branch.id
        AND r.is_active
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:The last active branch cannot be deactivated.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.restaurants
  SET is_active = p_is_active, updated_at = NOW()
  WHERE id = v_branch.id
  RETURNING * INTO v_branch;

  SELECT m.id INTO v_member_id
  FROM public.restaurant_members m
  WHERE m.restaurant_id = v_branch.id
    AND m.user_id = p_actor_user_id
    AND m.status = 'ACTIVE'
  LIMIT 1;

  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
  ) VALUES (
    v_branch.id, p_actor_user_id, v_member_id,
    CASE WHEN p_is_active THEN 'BRANCH_ACTIVATED' ELSE 'BRANCH_DEACTIVATED' END,
    'restaurant', v_branch.id::text,
    jsonb_build_object('organisationId', p_organisation_id, 'slug', v_branch.slug),
    p_ip_address
  );

  RETURN to_jsonb(v_branch);
END;
$$;

-- Transfer organisation ownership. The new owner becomes an active OWNER
-- member of every branch so branch switching keeps working, and the previous
-- owner is demoted to MANAGER on those branches instead of being removed, so
-- their operational access is explicit and can be revoked through the normal
-- staff workflow. Staff memberships on individual branches are untouched.
CREATE OR REPLACE FUNCTION public.rpc_transfer_organisation_ownership(
  p_organisation_id UUID,
  p_actor_user_id UUID,
  p_new_owner_user_id UUID,
  p_ip_address TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_organisation public.organisations%ROWTYPE;
  v_branch RECORD;
  v_member_id UUID;
BEGIN
  SELECT * INTO v_organisation
  FROM public.organisations
  WHERE id = p_organisation_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_organisation.is_active THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Organisation not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_organisation.owner_user_id <> p_actor_user_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Only the organisation owner can transfer ownership.' USING ERRCODE = 'P0001';
  END IF;

  IF p_new_owner_user_id = p_actor_user_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:The new owner must be a different person.' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_new_owner_user_id) THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:New owner account not found. They need a DineOS account first.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_branch IN
    SELECT r.id
    FROM public.restaurants r
    WHERE r.organisation_id = p_organisation_id
    ORDER BY r.created_at, r.id
    FOR UPDATE
  LOOP
    UPDATE public.restaurant_members
    SET role = 'OWNER', status = 'ACTIVE', updated_at = NOW()
    WHERE restaurant_id = v_branch.id
      AND user_id = p_new_owner_user_id
      AND status IN ('INVITED', 'ACTIVE', 'SUSPENDED');

    IF NOT FOUND THEN
      INSERT INTO public.restaurant_members (
        restaurant_id, user_id, role, status, permissions, joined_at, last_active_at
      ) VALUES (
        v_branch.id, p_new_owner_user_id, 'OWNER', 'ACTIVE', '[]'::jsonb, NOW(), NOW()
      );
    END IF;

    UPDATE public.restaurant_members
    SET role = 'MANAGER', updated_at = NOW()
    WHERE restaurant_id = v_branch.id
      AND user_id = p_actor_user_id
      AND role = 'OWNER'
      AND status = 'ACTIVE';

    SELECT m.id INTO v_member_id
    FROM public.restaurant_members m
    WHERE m.restaurant_id = v_branch.id
      AND m.user_id = p_actor_user_id
      AND m.status = 'ACTIVE'
    LIMIT 1;

    INSERT INTO public.staff_audit_logs (
      restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata, ip_address
    ) VALUES (
      v_branch.id, p_actor_user_id, v_member_id,
      'ORGANISATION_OWNERSHIP_TRANSFERRED', 'organisation', p_organisation_id::text,
      jsonb_build_object(
        'previousOwnerUserId', p_actor_user_id,
        'newOwnerUserId', p_new_owner_user_id
      ),
      p_ip_address
    );
  END LOOP;

  UPDATE public.organisations
  SET owner_user_id = p_new_owner_user_id, updated_at = NOW()
  WHERE id = p_organisation_id
  RETURNING * INTO v_organisation;

  RETURN to_jsonb(v_organisation);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_restaurant_with_owner(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_restaurant_with_owner(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_ensure_organisation_for_restaurant(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_ensure_organisation_for_restaurant(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_create_organisation_branch(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_organisation_branch(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_set_branch_active(UUID, UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_set_branch_active(UUID, UUID, UUID, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.rpc_transfer_organisation_ownership(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_transfer_organisation_ownership(UUID, UUID, UUID, TEXT) TO service_role;
