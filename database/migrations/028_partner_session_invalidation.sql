-- ============================================================================
-- ODIBRICK · 028 · Partner Password Reset Session Invalidation
-- MySQL 8.0+ / InnoDB / utf8mb4
--
-- Adds users.password_changed_at so administrative password resets immediately
-- invalidate previously issued short-lived access tokens (comparing JWT `iat`
-- against password_changed_at) without interfering with last_login_at updates.
-- ============================================================================
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 1;

ALTER TABLE users
  ADD COLUMN password_changed_at DATETIME NULL AFTER password_hash;
