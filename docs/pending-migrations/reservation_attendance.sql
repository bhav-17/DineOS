-- Reservation attendance and no-show tracking (#194).
-- Version not assigned yet: request one in #85 before moving this file to
-- supabase/migrations/. Rollout: additive. Apply after 00002, 00008 and 00024,
-- and before deploying the matching application code. Existing bookings keep
-- their status; their attendance columns stay NULL because nobody recorded who
-- made the earlier decisions.

-- status keeps driving table holds, seating and the out of service guard, so
-- an arrived party stays CONFIRMED and holds its table until it is seated.
ALTER TABLE public.floor_bookings
  ADD COLUMN IF NOT EXISTS attendance_status TEXT,
  ADD COLUMN IF NOT EXISTS attendance_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attendance_recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS attendance_recorded_by_member_id UUID REFERENCES public.restaurant_members(id) ON DELETE SET NULL;

-- Also stops any other booking write from turning an arrived party into a
-- no-show.
ALTER TABLE public.floor_bookings
  DROP CONSTRAINT IF EXISTS chk_floor_bookings_attendance;
ALTER TABLE public.floor_bookings
  ADD CONSTRAINT chk_floor_bookings_attendance CHECK (
    attendance_status IS NULL
    OR (
      attendance_recorded_at IS NOT NULL
      AND (
        (attendance_status = 'ARRIVED' AND kind = 'RESERVATION' AND status IN ('CONFIRMED', 'SEATED'))
        OR (attendance_status = 'NO_SHOW' AND status = 'NO_SHOW')
        OR (attendance_status = 'CANCELLED' AND status = 'CANCELLED')
      )
    )
  );

CREATE INDEX IF NOT EXISTS floor_bookings_no_show_history
  ON public.floor_bookings(restaurant_id, starts_at DESC, id)
  WHERE status = 'NO_SHOW';

-- Records one attendance decision with the staff member and time, and writes
-- the audit entry in the same transaction. The row lock makes concurrent
-- decisions on one booking run one after the other, so the second one is
-- checked against the first one's result.
CREATE OR REPLACE FUNCTION public.rpc_record_booking_attendance(
  p_restaurant_id UUID,
  p_actor_user_id UUID,
  p_actor_member_id UUID,
  p_booking_id UUID,
  p_attendance TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_booking public.floor_bookings%ROWTYPE;
  v_updated public.floor_bookings%ROWTYPE;
BEGIN
  IF p_attendance IS NULL OR p_attendance NOT IN ('ARRIVED', 'NO_SHOW', 'CANCELLED') THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:Attendance status is invalid.' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.restaurant_members m
    WHERE m.id = p_actor_member_id
      AND m.restaurant_id = p_restaurant_id
      AND m.user_id = p_actor_user_id
      AND m.status = 'ACTIVE'
      AND m.role IN ('OWNER', 'MANAGER', 'WAITER')
  ) THEN
    RAISE EXCEPTION 'RESTRO_ERR:403:Not authorized to record attendance.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_booking
  FROM public.floor_bookings
  WHERE id = p_booking_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESTRO_ERR:404:Booking not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_booking.status NOT IN ('PENDING', 'CONFIRMED', 'WAITING') THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This booking is already closed.' USING ERRCODE = 'P0001';
  END IF;

  IF p_attendance = 'ARRIVED' THEN
    IF v_booking.kind <> 'RESERVATION' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Walk-in parties are already on site.' USING ERRCODE = 'P0001';
    END IF;
    IF v_booking.status <> 'CONFIRMED' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Confirm the reservation before marking the party as arrived.' USING ERRCODE = 'P0001';
    END IF;
    IF v_booking.attendance_status = 'ARRIVED' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This party has already arrived.' USING ERRCODE = 'P0001';
    END IF;
    IF now() < v_booking.starts_at - INTERVAL '12 hours' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Arrival can be recorded from 12 hours before the reservation.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF p_attendance = 'NO_SHOW' THEN
    IF v_booking.status = 'PENDING' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:Only confirmed reservations can be marked as a no-show.' USING ERRCODE = 'P0001';
    END IF;
    IF v_booking.attendance_status = 'ARRIVED' THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:This party has arrived and cannot be marked as a no-show.' USING ERRCODE = 'P0001';
    END IF;
    IF v_booking.kind = 'RESERVATION' AND now() < v_booking.starts_at THEN
      RAISE EXCEPTION 'RESTRO_ERR:409:A reservation can be marked as a no-show after its start time.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.floor_bookings
  SET status = CASE WHEN p_attendance = 'ARRIVED' THEN status ELSE p_attendance END,
      attendance_status = p_attendance,
      attendance_recorded_at = now(),
      attendance_recorded_by = p_actor_user_id,
      attendance_recorded_by_member_id = p_actor_member_id,
      updated_at = now()
  WHERE id = v_booking.id
    AND restaurant_id = p_restaurant_id
  RETURNING * INTO v_updated;

  -- No guest name or contact details in the audit entry.
  INSERT INTO public.staff_audit_logs (
    restaurant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, metadata
  ) VALUES (
    p_restaurant_id,
    p_actor_user_id,
    p_actor_member_id,
    'BOOKING_' || p_attendance,
    'floor_booking',
    v_updated.id::text,
    jsonb_build_object(
      'previousStatus', COALESCE(v_booking.attendance_status, v_booking.status),
      'status', p_attendance
    )
  );

  RETURN to_jsonb(v_updated);
END;
$$;

-- An arrival belongs to one visit, so an arrived reservation cannot be moved
-- to another time. Party size, table and notes can still be edited.
CREATE OR REPLACE FUNCTION public.keep_arrived_booking_time()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'RESTRO_ERR:409:This party has arrived, so the reservation time cannot be changed.'
    USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS trg_floor_bookings_arrived_time ON public.floor_bookings;
CREATE TRIGGER trg_floor_bookings_arrived_time
  BEFORE UPDATE OF starts_at ON public.floor_bookings
  FOR EACH ROW
  WHEN (OLD.attendance_status = 'ARRIVED' AND NEW.starts_at IS DISTINCT FROM OLD.starts_at)
  EXECUTE FUNCTION public.keep_arrived_booking_time();

REVOKE ALL ON FUNCTION public.rpc_record_booking_attendance(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_booking_attendance(UUID, UUID, UUID, UUID, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.keep_arrived_booking_time() FROM PUBLIC, anon, authenticated;
