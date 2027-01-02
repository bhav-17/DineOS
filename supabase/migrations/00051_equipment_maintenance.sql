-- Migration 00051: Restaurant equipment register and maintenance tracking (#195 / PR #210).

CREATE TABLE IF NOT EXISTS public.restaurant_equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '[^[:space:]]' AND char_length(name) <= 120),
  category text NOT NULL DEFAULT 'APPLIANCE'
    CHECK (category IN ('REFRIGERATION', 'COOKING', 'OVEN', 'PREP', 'DISHWASHING', 'HVAC', 'APPLIANCE', 'OTHER')),
  identifier text NOT NULL CHECK (identifier ~ '[^[:space:]]' AND char_length(identifier) <= 80),
  purchase_date date,
  operational_status text NOT NULL DEFAULT 'OPERATIONAL'
    CHECK (operational_status IN ('OPERATIONAL', 'NEEDS_SERVICE', 'OUT_OF_SERVICE', 'DECOMMISSIONED')),
  is_active boolean NOT NULL DEFAULT true,
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  created_by uuid NOT NULL REFERENCES public.restaurant_members(id),
  updated_by uuid REFERENCES public.restaurant_members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, identifier)
);

CREATE INDEX IF NOT EXISTS idx_restaurant_equipment_tenant
  ON public.restaurant_equipment (restaurant_id, is_active, operational_status, name ASC);

CREATE TABLE IF NOT EXISTS public.equipment_maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES public.restaurant_equipment(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')),
  scheduled_date date,
  service_date date,
  description text NOT NULL CHECK (description ~ '[^[:space:]]' AND char_length(description) <= 500),
  responsible_member_id uuid REFERENCES public.restaurant_members(id),
  completed_at timestamptz,
  created_by uuid NOT NULL REFERENCES public.restaurant_members(id),
  updated_by uuid REFERENCES public.restaurant_members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'SCHEDULED' OR scheduled_date IS NOT NULL),
  CHECK (status <> 'COMPLETED' OR (service_date IS NOT NULL AND completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_schedule
  ON public.equipment_maintenance_records (restaurant_id, status, scheduled_date ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_equipment
  ON public.equipment_maintenance_records (restaurant_id, equipment_id, created_at DESC);

ALTER TABLE public.restaurant_equipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.equipment_maintenance_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.restaurant_equipment FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.equipment_maintenance_records FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rpc_save_equipment(
  p_restaurant_id uuid,
  p_member_id uuid,
  p_equipment_id uuid DEFAULT NULL,
  p_name text DEFAULT NULL,
  p_category text DEFAULT 'APPLIANCE',
  p_identifier text DEFAULT NULL,
  p_purchase_date date DEFAULT NULL,
  p_operational_status text DEFAULT 'OPERATIONAL',
  p_is_active boolean DEFAULT true,
  p_notes text DEFAULT '',
  p_clear_purchase_date boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor_role public.member_role;
  v_equipment public.restaurant_equipment%ROWTYPE;
BEGIN
  SELECT m.role INTO actor_role
    FROM public.restaurant_members m
    JOIN public.restaurants r ON r.id = m.restaurant_id
   WHERE m.restaurant_id = p_restaurant_id
     AND m.id = p_member_id
     AND m.status = 'ACTIVE'
     AND m.role IN ('OWNER', 'MANAGER')
     AND r.is_active
     FOR SHARE OF m, r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Manager access required.';
  END IF;

  IF p_equipment_id IS NULL THEN
    IF p_name IS NULL OR btrim(p_name) = '' THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Equipment name is required.';
    END IF;
    IF p_identifier IS NULL OR btrim(p_identifier) = '' THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Equipment identifier is required.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.restaurant_equipment
       WHERE restaurant_id = p_restaurant_id
         AND lower(identifier) = lower(btrim(p_identifier))
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:An equipment item with this identifier already exists.';
    END IF;

    INSERT INTO public.restaurant_equipment (
      restaurant_id, name, category, identifier, purchase_date,
      operational_status, is_active, notes, created_by, updated_by
    ) VALUES (
      p_restaurant_id,
      btrim(p_name),
      coalesce(p_category, 'APPLIANCE'),
      btrim(p_identifier),
      p_purchase_date,
      coalesce(p_operational_status, 'OPERATIONAL'),
      coalesce(p_is_active, true),
      coalesce(btrim(p_notes), ''),
      p_member_id,
      p_member_id
    )
    RETURNING * INTO v_equipment;
  ELSE
    SELECT * INTO v_equipment
      FROM public.restaurant_equipment
     WHERE id = p_equipment_id
       AND restaurant_id = p_restaurant_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Equipment item not found.';
    END IF;

    IF p_identifier IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.restaurant_equipment
       WHERE restaurant_id = p_restaurant_id
         AND id <> v_equipment.id
         AND lower(identifier) = lower(btrim(p_identifier))
    ) THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:An equipment item with this identifier already exists.';
    END IF;

    UPDATE public.restaurant_equipment
       SET name = CASE WHEN p_name IS NOT NULL THEN btrim(p_name) ELSE name END,
           category = CASE WHEN p_category IS NOT NULL THEN p_category ELSE category END,
           identifier = CASE WHEN p_identifier IS NOT NULL THEN btrim(p_identifier) ELSE identifier END,
           purchase_date = CASE
             WHEN coalesce(p_clear_purchase_date, false) THEN NULL
             WHEN p_purchase_date IS NOT NULL THEN p_purchase_date
             ELSE purchase_date
           END,
           operational_status = CASE WHEN p_operational_status IS NOT NULL THEN p_operational_status ELSE operational_status END,
           is_active = CASE WHEN p_is_active IS NOT NULL THEN p_is_active ELSE is_active END,
           notes = CASE WHEN p_notes IS NOT NULL THEN btrim(p_notes) ELSE notes END,
           updated_by = p_member_id,
           updated_at = clock_timestamp()
     WHERE id = v_equipment.id
       AND restaurant_id = p_restaurant_id
     RETURNING * INTO v_equipment;
  END IF;

  RETURN jsonb_build_object(
    'id', v_equipment.id,
    'name', v_equipment.name,
    'identifier', v_equipment.identifier,
    'purchaseDate', v_equipment.purchase_date,
    'operationalStatus', v_equipment.operational_status,
    'isActive', v_equipment.is_active
  );
END $$;

CREATE OR REPLACE FUNCTION public.rpc_list_equipment_workspace(
  p_restaurant_id uuid,
  p_member_id uuid,
  p_include_inactive boolean DEFAULT true
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor_role public.member_role;
  zone_name text;
  today_local date;
  v_equipment jsonb;
  v_records jsonb;
  v_staff jsonb;
BEGIN
  SELECT m.role, r.timezone INTO actor_role, zone_name
    FROM public.restaurant_members m
    JOIN public.restaurants r ON r.id = m.restaurant_id
   WHERE m.restaurant_id = p_restaurant_id
     AND m.id = p_member_id
     AND m.status = 'ACTIVE'
     AND m.role IN ('OWNER', 'MANAGER')
     AND r.is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Manager access required.';
  END IF;

  today_local := (now() AT TIME ZONE zone_name)::date;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'name', e.name,
    'category', e.category,
    'identifier', e.identifier,
    'purchaseDate', e.purchase_date,
    'operationalStatus', e.operational_status,
    'isActive', e.is_active,
    'notes', e.notes,
    'createdAt', e.created_at,
    'updatedAt', e.updated_at
  ) ORDER BY e.is_active DESC, e.name ASC, e.id ASC), '[]'::jsonb)
  INTO v_equipment
  FROM public.restaurant_equipment e
  WHERE e.restaurant_id = p_restaurant_id
    AND (coalesce(p_include_inactive, true) OR e.is_active = true);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', mr.id,
    'equipmentId', mr.equipment_id,
    'equipmentName', eq.name,
    'equipmentIdentifier', eq.identifier,
    'equipmentIsActive', eq.is_active,
    'status', mr.status,
    'scheduledDate', mr.scheduled_date,
    'serviceDate', mr.service_date,
    'description', mr.description,
    'responsibleMemberId', mr.responsible_member_id,
    'responsibleName', resp_p.full_name,
    'completedAt', mr.completed_at,
    'createdAt', mr.created_at,
    'isOverdue', (mr.status = 'SCHEDULED' AND mr.scheduled_date < today_local)
  ) ORDER BY
    CASE
      WHEN mr.status = 'SCHEDULED' AND mr.scheduled_date < today_local THEN 0
      WHEN mr.status = 'SCHEDULED' THEN 1
      ELSE 2
    END ASC,
    mr.scheduled_date ASC NULLS LAST,
    coalesce(mr.service_date, mr.created_at::date) DESC,
    mr.id DESC), '[]'::jsonb)
  INTO v_records
  FROM public.equipment_maintenance_records mr
  JOIN public.restaurant_equipment eq
    ON eq.id = mr.equipment_id AND eq.restaurant_id = mr.restaurant_id
  LEFT JOIN public.restaurant_members resp_m
    ON resp_m.id = mr.responsible_member_id AND resp_m.restaurant_id = mr.restaurant_id
  LEFT JOIN public.profiles resp_p ON resp_p.id = resp_m.user_id
  WHERE mr.restaurant_id = p_restaurant_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'memberId', m.id,
    'name', coalesce(nullif(p.full_name, ''), 'Staff member'),
    'role', m.role
  ) ORDER BY coalesce(nullif(p.full_name, ''), 'Staff member') ASC, m.id ASC), '[]'::jsonb)
  INTO v_staff
  FROM public.restaurant_members m
  JOIN public.profiles p ON p.id = m.user_id
  WHERE m.restaurant_id = p_restaurant_id
    AND m.status = 'ACTIVE'
    AND m.role IN ('OWNER', 'MANAGER', 'WAITER', 'KITCHEN');

  RETURN jsonb_build_object(
    'timezone', zone_name,
    'today', today_local,
    'equipment', v_equipment,
    'records', v_records,
    'staff', v_staff
  );
END $$;

CREATE OR REPLACE FUNCTION public.rpc_create_maintenance_record(
  p_restaurant_id uuid,
  p_member_id uuid,
  p_equipment_id uuid,
  p_status text DEFAULT 'SCHEDULED',
  p_scheduled_date date DEFAULT NULL,
  p_service_date date DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_responsible_member_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor_role public.member_role;
  v_equipment public.restaurant_equipment%ROWTYPE;
  v_record public.equipment_maintenance_records%ROWTYPE;
BEGIN
  SELECT m.role INTO actor_role
    FROM public.restaurant_members m
    JOIN public.restaurants r ON r.id = m.restaurant_id
   WHERE m.restaurant_id = p_restaurant_id
     AND m.id = p_member_id
     AND m.status = 'ACTIVE'
     AND m.role IN ('OWNER', 'MANAGER')
     AND r.is_active
     FOR SHARE OF m, r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Manager access required.';
  END IF;

  SELECT * INTO v_equipment
    FROM public.restaurant_equipment
   WHERE id = p_equipment_id
     AND restaurant_id = p_restaurant_id
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Equipment item not found.';
  END IF;
  IF NOT v_equipment.is_active THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Deactivated equipment cannot accept new maintenance records.';
  END IF;

  IF p_description IS NULL OR btrim(p_description) = '' THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Maintenance description is required.';
  END IF;

  IF p_responsible_member_id IS NOT NULL THEN
    PERFORM 1
      FROM public.restaurant_members m
     WHERE m.restaurant_id = p_restaurant_id
       AND m.id = p_responsible_member_id
       AND m.status = 'ACTIVE'
       AND m.role IN ('OWNER', 'MANAGER', 'WAITER', 'KITCHEN')
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Active responsible staff member not found.';
    END IF;
  END IF;

  IF coalesce(p_status, 'SCHEDULED') = 'SCHEDULED' THEN
    IF p_scheduled_date IS NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Scheduled maintenance requires a scheduled date.';
    END IF;
    INSERT INTO public.equipment_maintenance_records (
      restaurant_id, equipment_id, status, scheduled_date, service_date,
      description, responsible_member_id, completed_at, created_by, updated_by
    ) VALUES (
      p_restaurant_id, v_equipment.id, 'SCHEDULED', p_scheduled_date, NULL,
      btrim(p_description), p_responsible_member_id, NULL, p_member_id, p_member_id
    )
    RETURNING * INTO v_record;
  ELSIF p_status = 'COMPLETED' THEN
    IF p_service_date IS NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Completed service record requires a service date.';
    END IF;
    INSERT INTO public.equipment_maintenance_records (
      restaurant_id, equipment_id, status, scheduled_date, service_date,
      description, responsible_member_id, completed_at, created_by, updated_by
    ) VALUES (
      p_restaurant_id, v_equipment.id, 'COMPLETED', p_scheduled_date, p_service_date,
      btrim(p_description), p_responsible_member_id, clock_timestamp(), p_member_id, p_member_id
    )
    RETURNING * INTO v_record;
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid initial maintenance status.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_record.id,
    'equipmentId', v_record.equipment_id,
    'status', v_record.status,
    'scheduledDate', v_record.scheduled_date,
    'serviceDate', v_record.service_date
  );
END $$;

CREATE OR REPLACE FUNCTION public.rpc_update_maintenance_record(
  p_restaurant_id uuid,
  p_member_id uuid,
  p_record_id uuid,
  p_action text,
  p_service_date date DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_responsible_member_id uuid DEFAULT NULL,
  p_clear_responsible_member_id boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor_role public.member_role;
  v_record public.equipment_maintenance_records%ROWTYPE;
BEGIN
  SELECT m.role INTO actor_role
    FROM public.restaurant_members m
    JOIN public.restaurants r ON r.id = m.restaurant_id
   WHERE m.restaurant_id = p_restaurant_id
     AND m.id = p_member_id
     AND m.status = 'ACTIVE'
     AND m.role IN ('OWNER', 'MANAGER')
     AND r.is_active
     FOR SHARE OF m, r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Manager access required.';
  END IF;

  SELECT * INTO v_record
    FROM public.equipment_maintenance_records
   WHERE id = p_record_id
     AND restaurant_id = p_restaurant_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Maintenance record not found.';
  END IF;

  IF v_record.status <> 'SCHEDULED' THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:Only scheduled maintenance records can be updated.';
  END IF;

  IF p_responsible_member_id IS NOT NULL THEN
    PERFORM 1
      FROM public.restaurant_members m
     WHERE m.restaurant_id = p_restaurant_id
       AND m.id = p_responsible_member_id
       AND m.status = 'ACTIVE'
       AND m.role IN ('OWNER', 'MANAGER', 'WAITER', 'KITCHEN')
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RESTRO_ERR:404:Active responsible staff member not found.';
    END IF;
  END IF;

  IF p_action = 'COMPLETE' THEN
    IF p_service_date IS NULL THEN
      RAISE EXCEPTION 'RESTRO_ERR:400:Service date is required to complete maintenance.';
    END IF;
    UPDATE public.equipment_maintenance_records
       SET status = 'COMPLETED',
           service_date = p_service_date,
           description = CASE WHEN p_description IS NOT NULL THEN btrim(p_description) ELSE description END,
           responsible_member_id = CASE
             WHEN coalesce(p_clear_responsible_member_id, false) THEN NULL
             WHEN p_responsible_member_id IS NOT NULL THEN p_responsible_member_id
             ELSE responsible_member_id
           END,
           completed_at = clock_timestamp(),
           updated_by = p_member_id,
           updated_at = clock_timestamp()
     WHERE id = v_record.id
       AND restaurant_id = p_restaurant_id
     RETURNING * INTO v_record;
  ELSIF p_action = 'CANCEL' THEN
    UPDATE public.equipment_maintenance_records
       SET status = 'CANCELLED',
           updated_by = p_member_id,
           updated_at = clock_timestamp()
     WHERE id = v_record.id
       AND restaurant_id = p_restaurant_id
     RETURNING * INTO v_record;
  ELSE
    RAISE EXCEPTION 'RESTRO_ERR:400:Invalid maintenance action.';
  END IF;

  RETURN jsonb_build_object(
    'id', v_record.id,
    'status', v_record.status,
    'serviceDate', v_record.service_date,
    'responsibleMemberId', v_record.responsible_member_id,
    'completedAt', v_record.completed_at
  );
END $$;

REVOKE ALL ON FUNCTION
  public.rpc_save_equipment(uuid, uuid, uuid, text, text, text, date, text, boolean, text, boolean),
  public.rpc_list_equipment_workspace(uuid, uuid, boolean),
  public.rpc_create_maintenance_record(uuid, uuid, uuid, text, date, date, text, uuid),
  public.rpc_update_maintenance_record(uuid, uuid, uuid, text, date, text, uuid, boolean)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.rpc_save_equipment(uuid, uuid, uuid, text, text, text, date, text, boolean, text, boolean),
  public.rpc_list_equipment_workspace(uuid, uuid, boolean),
  public.rpc_create_maintenance_record(uuid, uuid, uuid, text, date, date, text, uuid),
  public.rpc_update_maintenance_record(uuid, uuid, uuid, text, date, text, uuid, boolean)
  TO service_role;
