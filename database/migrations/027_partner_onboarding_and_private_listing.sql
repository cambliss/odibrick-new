-- ============================================================================
-- ODIBRICK · 027 · Partner Onboarding Grants & Direct Private Listing Lifecycle
-- MySQL 8.0+ / InnoDB / utf8mb4
--
-- Scope (Phase 8B):
-- 1. partner_onboarding_grants: explicit, auditable, revocable administrator
--    authorization for eligible AGENT and BUILDER accounts during private
--    inventory onboarding. Does NOT modify kyc_records or contact verification.
-- 2. properties.status: adds LISTED_PRIVATELY so authorized partners can
--    complete private inventory listings (DRAFT -> LISTED_PRIVATELY -> ARCHIVED)
--    without admin approval and without exposing records in public queries.
-- ============================================================================
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 1;

CREATE TABLE IF NOT EXISTS partner_onboarding_grants (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED NOT NULL,
  role_code       ENUM('AGENT','BUILDER') NOT NULL,
  status          ENUM('ACTIVE','REVOKED') NOT NULL DEFAULT 'ACTIVE',
  granted_by      BIGINT UNSIGNED NULL,
  granted_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_by      BIGINT UNSIGNED NULL,
  revoked_at      DATETIME        NULL,
  notes           VARCHAR(500)    NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pog_user (user_id),
  KEY ix_pog_status_role (status, role_code),
  CONSTRAINT fk_pog_user    FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_pog_granter FOREIGN KEY (granted_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_pog_revoker FOREIGN KEY (revoked_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE properties
  MODIFY COLUMN status ENUM(
    'DRAFT',
    'PENDING_VERIFICATION',
    'LISTED_PRIVATELY',
    'ACTIVE',
    'REJECTED',
    'RENTED',
    'SOLD',
    'PAUSED',
    'ARCHIVED',
    'SUSPENDED'
  ) NOT NULL DEFAULT 'DRAFT';
