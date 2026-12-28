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
