-- 00029_multi_table_dining_sessions.sql
-- Multi-table dining sessions: allow one canonical active session to span multiple physical tables

CREATE TABLE IF NOT EXISTS public.table_session_tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  table_session_id UUID NOT NULL REFERENCES public.table_sessions(id) ON DELETE CASCADE,
  table_id UUID NOT NULL REFERENCES public.restaurant_tables(id) ON DELETE CASCADE,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  detached_at TIMESTAMPTZ,
  detached_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

-- A physical table can belong to at most ONE active session assignment at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_table_session_tables_active_table
  ON public.table_session_tables (table_id)
  WHERE detached_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_table_session_tables_session_active
  ON public.table_session_tables (restaurant_id, table_session_id)
  WHERE detached_at IS NULL;

-- Backfill existing active sessions
INSERT INTO public.table_session_tables (restaurant_id, table_session_id, table_id, is_primary, assigned_at)
SELECT restaurant_id, id, table_id, true, opened_at
FROM public.table_sessions
WHERE status = 'ACTIVE'
ON CONFLICT DO NOTHING;

-- Row Level Security
ALTER TABLE public.table_session_tables ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "table_session_tables_select_policy" ON public.table_session_tables;
CREATE POLICY "table_session_tables_select_policy" ON public.table_session_tables
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.restaurant_memberships m
      WHERE m.restaurant_id = table_session_tables.restaurant_id
        AND m.user_id = auth.uid()
        AND m.is_active = true
    )
  );

-- Atomic RPC: Attach a table to an active canonical session
CREATE OR REPLACE FUNCTION public.rpc_attach_table_to_session(
  p_restaurant_id UUID,
  p_session_id UUID,
  p_table_id UUID,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS public.table_session_tables
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.table_sessions;
  v_table public.restaurant_tables;
  v_other_active_session_id UUID;
  v_row public.table_session_tables;
BEGIN
  SELECT * INTO v_session
  FROM public.table_sessions
  WHERE id = p_session_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Target dining session is not active or does not belong to this restaurant.';
  END IF;

  SELECT * INTO v_table
  FROM public.restaurant_tables
  WHERE id = p_table_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR NOT v_table.is_active THEN
    RAISE EXCEPTION 'Target table is inactive or does not belong to this restaurant.';
  END IF;

  -- Ensure primary table is recorded if not already present
  INSERT INTO public.table_session_tables (restaurant_id, table_session_id, table_id, is_primary, assigned_at)
  VALUES (p_restaurant_id, p_session_id, v_session.table_id, true, v_session.opened_at)
  ON CONFLICT DO NOTHING;

  -- Check if target table is already occupied by another active session
  SELECT id INTO v_other_active_session_id
  FROM public.table_sessions
  WHERE restaurant_id = p_restaurant_id
    AND table_id = p_table_id
    AND status = 'ACTIVE'
    AND id <> p_session_id
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Table is already occupied by another active dining session.';
  END IF;

  INSERT INTO public.table_session_tables (
    restaurant_id,
    table_session_id,
    table_id,
    is_primary,
    assigned_by
  ) VALUES (
    p_restaurant_id,
    p_session_id,
    p_table_id,
    false,
    p_actor_user_id
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Atomic RPC: Detach a linked table from an active session
CREATE OR REPLACE FUNCTION public.rpc_detach_table_from_session(
  p_restaurant_id UUID,
  p_session_id UUID,
  p_table_id UUID,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS public.table_session_tables
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.table_sessions;
  v_unpaid_count INTEGER;
  v_row public.table_session_tables;
BEGIN
  SELECT * INTO v_session
  FROM public.table_sessions
  WHERE id = p_session_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Target dining session is not active or does not belong to this restaurant.';
  END IF;

  IF v_session.table_id = p_table_id THEN
    RAISE EXCEPTION 'Cannot detach the primary table of an active dining session.';
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_unpaid_count
  FROM public.orders
  WHERE restaurant_id = p_restaurant_id
    AND table_session_id = p_session_id
    AND status <> 'CANCELLED'
    AND (status NOT IN ('SERVED', 'COMPLETED') OR payment_status <> 'SUCCESS');

  IF v_unpaid_count > 0 THEN
    RAISE EXCEPTION 'Cannot detach table while the combined session has active or unpaid orders.';
  END IF;

  UPDATE public.table_session_tables
  SET detached_at = now(),
      detached_by = p_actor_user_id
  WHERE restaurant_id = p_restaurant_id
    AND table_session_id = p_session_id
    AND table_id = p_table_id
    AND detached_at IS NULL
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table is not currently linked to this dining session.';
  END IF;

  RETURN v_row;
END;
$$;

-- Atomic RPC: Release all linked tables when a session closes
CREATE OR REPLACE FUNCTION public.rpc_release_session_tables(
  p_restaurant_id UUID,
  p_session_id UUID,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.table_session_tables
  SET detached_at = now(),
      detached_by = p_actor_user_id
  WHERE restaurant_id = p_restaurant_id
    AND table_session_id = p_session_id
    AND detached_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_attach_table_to_session(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_detach_table_from_session(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_release_session_tables(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rpc_attach_table_to_session(UUID, UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_detach_table_from_session(UUID, UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_release_session_tables(UUID, UUID, UUID) TO service_role;

-- Atomic trigger: release all linked tables in the same transaction when a session closes
CREATE OR REPLACE FUNCTION public.trg_release_session_tables_on_close()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'CLOSED' AND OLD.status = 'ACTIVE' THEN
    UPDATE public.table_session_tables
    SET detached_at = COALESCE(NEW.closed_at, now()),
        detached_by = NEW.closed_by
    WHERE restaurant_id = NEW.restaurant_id
      AND table_session_id = NEW.id
      AND detached_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_table_sessions_release_tables ON public.table_sessions;
CREATE TRIGGER trg_table_sessions_release_tables
  AFTER UPDATE OF status ON public.table_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_release_session_tables_on_close();
