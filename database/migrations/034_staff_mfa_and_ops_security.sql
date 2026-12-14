-- =====================================================================
-- ODIBRICK · 034 · Mandatory Staff TOTP MFA & Ops Security (Phase 9D.1)
-- =====================================================================
-- Additive migration implementing TOTP-based MFA for internal staff
-- accounts (KYC_TEAM, ADMIN, SUPER_ADMIN) accessing Partner Operations:
--   1. staff_mfa_credentials (AES-256-GCM encrypted TOTP secret, status,
--      last_verified_step replay protection)
--   2. staff_mfa_challenges (short-lived single-use ENROLLMENT/LOGIN_VERIFY)
--   3. staff_mfa_recovery_codes (hash-only single-use recovery codes)
--   4. refresh_tokens MFA assurance columns (prevents refresh-token MFA bypass)
-- Preserves migrations 001-033 untouched.
-- =====================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS staff_mfa_credentials (
  user_id                   BIGINT UNSIGNED NOT NULL,
  totp_secret_enc           VARBINARY(256)  NULL,
  key_version               TINYINT UNSIGNED NOT NULL DEFAULT 1,
  status                    ENUM('PENDING_ENROLLMENT','ACTIVE','RESET_REQUIRED') NOT NULL DEFAULT 'PENDING_ENROLLMENT',
  enrollment_auth_hash      CHAR(64)        NULL,
  enrollment_auth_expires_at DATETIME       NULL,
  enrollment_authorized_by  BIGINT UNSIGNED NULL,
  enrolled_at               DATETIME        NULL,
  last_verified_step        BIGINT UNSIGNED NULL,
  last_verified_at          DATETIME        NULL,
  reset_by                  BIGINT UNSIGNED NULL,
  reset_at                  DATETIME        NULL,
  reset_reason              VARCHAR(500)    NULL,
  created_at                DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  KEY ix_smc_status (status),
  CONSTRAINT fk_smc_user          FOREIGN KEY (user_id)                  REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_smc_reset_by      FOREIGN KEY (reset_by)                 REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_smc_enroll_authby FOREIGN KEY (enrollment_authorized_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS staff_mfa_challenges (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  challenge_token_hash CHAR(64)        NOT NULL,
  user_id              BIGINT UNSIGNED NOT NULL,
  purpose              ENUM('ENROLLMENT','LOGIN_VERIFY') NOT NULL,
  attempts             TINYINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts         TINYINT UNSIGNED NOT NULL DEFAULT 5,
  ip_hash              CHAR(64)        NULL,
  expires_at           DATETIME        NOT NULL,
  consumed_at          DATETIME        NULL,
  revoked_at           DATETIME        NULL,
  created_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_smch_token_hash (challenge_token_hash),
  KEY ix_smch_user_purpose (user_id, purpose, created_at),
  KEY ix_smch_expires (expires_at, consumed_at),
  CONSTRAINT fk_smch_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS staff_mfa_recovery_codes (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL,
  code_hash   CHAR(64)        NOT NULL,
  used_at     DATETIME        NULL,
  revoked_at  DATETIME        NULL,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_smrc_code_hash (code_hash),
  KEY ix_smrc_user_active (user_id, used_at, revoked_at),
  CONSTRAINT fk_smrc_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE refresh_tokens
  ADD COLUMN mfa_verified    TINYINT(1) NOT NULL DEFAULT 0 AFTER revoked_at,
  ADD COLUMN mfa_verified_at DATETIME   NULL AFTER mfa_verified;
