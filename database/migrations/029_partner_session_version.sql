-- =====================================================================
-- ODIBRICK · 029 · Monotonic Session Version for Immediate Invalidation
-- =====================================================================
-- Replaces timestamp-only session invalidation with a monotonic integer
-- counter on users. Every password reset, password change, suspension,
-- disablement, or partner grant revocation increments session_version
-- atomically inside the same transaction that revokes refresh_tokens.
-- Reactivation never resets or decrements session_version, guaranteeing
-- previously invalidated access tokens can never become valid again.
-- =====================================================================
SET NAMES utf8mb4;

ALTER TABLE users
  ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER password_changed_at;
