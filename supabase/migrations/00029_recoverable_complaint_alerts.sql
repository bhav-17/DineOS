-- 00029_recoverable_complaint_alerts.sql
-- Durable alert-processing state on feedback for recoverable complaint alert creation

ALTER TABLE public.feedback
  ADD COLUMN IF NOT EXISTS alert_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (alert_status IN ('NONE', 'PENDING', 'COMPLETED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS alert_retry_count INTEGER NOT NULL DEFAULT 0
    CHECK (alert_retry_count >= 0),
  ADD COLUMN IF NOT EXISTS alert_last_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alert_completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS alert_last_error TEXT;

CREATE INDEX IF NOT EXISTS idx_feedback_pending_alerts
  ON public.feedback (restaurant_id, alert_status, alert_last_attempt_at)
  WHERE alert_status IN ('PENDING', 'FAILED');

-- Backfill existing eligible complaint/low-rating feedback without an associated alert
UPDATE public.feedback f
SET alert_status = 'PENDING'
WHERE (f.is_complaint = true OR f.overall_rating <= 2)
  AND f.alert_status = 'NONE'
  AND NOT EXISTS (
    SELECT 1
    FROM public.alerts a
    WHERE a.restaurant_id = f.restaurant_id
      AND a.related_entity_type = 'feedback'
      AND a.related_entity_id = f.id
  );
