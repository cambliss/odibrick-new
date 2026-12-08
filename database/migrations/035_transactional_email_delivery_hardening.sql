-- =====================================================================
-- ODIBRICK · 035 · Transactional Email Delivery Hardening (Phase 9D.2)
-- =====================================================================
-- Additive migration extending partner_notification_deliveries with:
--   1. Idempotency key to prevent duplicate email sends on retries/races
--   2. Priority classification (ESSENTIAL vs STANDARD) for daily budget reserve
--   3. Explicit provider_status distinguishing ACCEPTED vs FAILED /
--      TIMED_OUT_UNCERTAIN / SKIPPED_DISABLED / BUDGET_EXCEEDED / SUPERSEDED
--   4. Bounded retry metadata & concurrency-safe worker claim columns
--   5. Non-sensitive metadata summary (NEVER stores OTPs or raw tokens)
-- Preserves migrations 001-034 untouched.
-- =====================================================================
SET NAMES utf8mb4;

ALTER TABLE partner_notification_deliveries
  ADD COLUMN idempotency_key      VARCHAR(128)     NULL AFTER session_id,
  ADD COLUMN priority             ENUM('ESSENTIAL','STANDARD') NOT NULL DEFAULT 'STANDARD' AFTER channel,
  ADD COLUMN provider_status      ENUM('PENDING','ACCEPTED','FAILED','TIMED_OUT_UNCERTAIN','SKIPPED_DISABLED','BUDGET_EXCEEDED','SUPERSEDED') NOT NULL DEFAULT 'PENDING' AFTER status,
  ADD COLUMN http_status          SMALLINT UNSIGNED NULL AFTER provider_message_id,
  ADD COLUMN retryable            TINYINT(1)       NOT NULL DEFAULT 0 AFTER attempts,
  ADD COLUMN max_attempts         TINYINT UNSIGNED NOT NULL DEFAULT 3 AFTER retryable,
  ADD COLUMN claimed_by           VARCHAR(64)      NULL AFTER next_retry_at,
  ADD COLUMN claimed_at           DATETIME         NULL AFTER claimed_by,
  ADD COLUMN payload_summary_json JSON             NULL AFTER last_error,
  ADD UNIQUE KEY uq_pnd_idempotency (idempotency_key),
  ADD KEY ix_pnd_daily_budget (channel, provider_status, created_at),
  ADD KEY ix_pnd_worker_claim (status, retryable, next_retry_at, claimed_at);
