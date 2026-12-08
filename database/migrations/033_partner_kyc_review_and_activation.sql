-- =====================================================================
-- ODIBRICK · 033 · Partner KYC Staff Review, Provisioning & Activation (Phase 9C)
-- =====================================================================
-- Additive migration extending Phase 9B partner onboarding with:
--   1. Revision-bound KYC approval, reviewer assignment & verification flags
--   2. Per-document review statuses, scanner timestamps & scanned SHA-256
--   3. Hash-only single-use partner_activation_tokens (256-bit entropy)
--   4. Hash-only single-use partner_correction_tokens (MORE_INFO_REQUIRED)
--   5. Audited partner_application_document_access_logs
--   6. Application linkage on partner_onboarding_grants
-- Preserves migrations 001-032 untouched.
-- =====================================================================
SET NAMES utf8mb4;

ALTER TABLE partner_applications
  ADD COLUMN current_revision_no  INT UNSIGNED    NOT NULL DEFAULT 1 AFTER duplicate_flag,
  ADD COLUMN approved_revision_no INT UNSIGNED    NULL AFTER current_revision_no,
  ADD COLUMN assigned_reviewer_id BIGINT UNSIGNED NULL AFTER approved_revision_no,
  ADD COLUMN compliance_resolved  TINYINT(1)      NOT NULL DEFAULT 1 AFTER assigned_reviewer_id,
  ADD COLUMN identity_verified    TINYINT(1)      NOT NULL DEFAULT 0 AFTER compliance_resolved,
  ADD COLUMN regulatory_verified  TINYINT(1)      NOT NULL DEFAULT 0 AFTER identity_verified,
  ADD COLUMN business_verified    TINYINT(1)      NOT NULL DEFAULT 0 AFTER regulatory_verified,
  ADD COLUMN internal_notes       TEXT            NULL AFTER business_verified,
  ADD KEY ix_pa_assigned_reviewer (assigned_reviewer_id, status),
  ADD CONSTRAINT fk_pa_assigned_reviewer FOREIGN KEY (assigned_reviewer_id) REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE partner_application_documents
  ADD COLUMN review_status  ENUM('PENDING','APPROVED','REJECTED','NEEDS_REPLACEMENT') NOT NULL DEFAULT 'PENDING' AFTER malware_scan_detail,
  ADD COLUMN review_comment VARCHAR(500)    NULL AFTER review_status,
  ADD COLUMN reviewed_by    BIGINT UNSIGNED NULL AFTER review_comment,
  ADD COLUMN reviewed_at    DATETIME        NULL AFTER reviewed_by,
  ADD COLUMN scanned_at     DATETIME        NULL AFTER reviewed_at,
  ADD COLUMN scanned_sha256 CHAR(64)        NULL AFTER scanned_at,
  ADD CONSTRAINT fk_pad_reviewed_by FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS partner_activation_tokens (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  application_id  BIGINT UNSIGNED NOT NULL,
  user_id         BIGINT UNSIGNED NOT NULL,
  token_hash      CHAR(64)        NOT NULL,
  expires_at      DATETIME        NOT NULL,
  used_at         DATETIME        NULL,
  revoked_at      DATETIME        NULL,
  issued_by       BIGINT UNSIGNED NOT NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pat_token_hash (token_hash),
  KEY ix_pat_app (application_id, revoked_at, used_at),
  KEY ix_pat_user (user_id),
  CONSTRAINT fk_pat_application FOREIGN KEY (application_id) REFERENCES partner_applications (id) ON DELETE CASCADE,
  CONSTRAINT fk_pat_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_pat_issued_by FOREIGN KEY (issued_by) REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_correction_tokens (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  application_id        BIGINT UNSIGNED NOT NULL,
  token_hash            CHAR(64)        NOT NULL,
  requested_fields_json JSON            NULL,
  expires_at            DATETIME        NOT NULL,
  used_at               DATETIME        NULL,
  revoked_at            DATETIME        NULL,
  issued_by             BIGINT UNSIGNED NOT NULL,
  created_at            DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pct_token_hash (token_hash),
  KEY ix_pct_app (application_id, revoked_at, used_at),
  CONSTRAINT fk_pct_application FOREIGN KEY (application_id) REFERENCES partner_applications (id) ON DELETE CASCADE,
  CONSTRAINT fk_pct_issued_by FOREIGN KEY (issued_by) REFERENCES users (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS partner_application_document_access_logs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id     BIGINT UNSIGNED NOT NULL,
  application_id  BIGINT UNSIGNED NOT NULL,
  actor_user_id   BIGINT UNSIGNED NOT NULL,
  actor_role      VARCHAR(40)     NOT NULL,
  action          VARCHAR(40)     NOT NULL,
  ip_hash         CHAR(64)        NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_padal_doc (document_id, created_at),
  KEY ix_padal_app (application_id, created_at),
  CONSTRAINT fk_padal_doc FOREIGN KEY (document_id) REFERENCES partner_application_documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_padal_app FOREIGN KEY (application_id) REFERENCES partner_applications (id) ON DELETE CASCADE,
  CONSTRAINT fk_padal_actor FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE partner_onboarding_grants
  ADD COLUMN application_id BIGINT UNSIGNED NULL AFTER role_code,
  ADD UNIQUE KEY uq_pog_application (application_id),
  ADD CONSTRAINT fk_pog_application FOREIGN KEY (application_id) REFERENCES partner_applications (id) ON DELETE SET NULL;
