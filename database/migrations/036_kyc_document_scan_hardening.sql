-- =====================================================================
-- ODIBRICK · 036 · KYC Document Scan & Quarantine Hardening (Phase 9D.3)
-- =====================================================================
-- Additive migration hardening private KYC document antivirus scanning:
--   1. Extends partner_application_documents.malware_scan_status to
--      explicitly track PENDING, QUARANTINED, SCANNING, CLEAN, INFECTED,
--      and SCAN_FAILED, plus scan_engine_version, scan_attempts, and
--      sanitized last_scan_error.
--   2. Adds durable database-backed partner_document_scan_jobs table
--      for bounded retries, atomic worker claiming, lease expiry recovery,
--      and idempotent processing (zero Redis or paid queue dependencies).
-- Preserves migrations 001-035 untouched.
-- =====================================================================
SET NAMES utf8mb4;

ALTER TABLE partner_application_documents
  MODIFY COLUMN malware_scan_status ENUM('PENDING','QUARANTINED','SCANNING','CLEAN','INFECTED','SCAN_FAILED') NOT NULL DEFAULT 'QUARANTINED',
  ADD COLUMN scan_engine_version VARCHAR(120)     NULL AFTER malware_scan_detail,
  ADD COLUMN scan_attempts       TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER scan_engine_version,
  ADD COLUMN last_scan_error     VARCHAR(255)     NULL AFTER scan_attempts;

CREATE TABLE IF NOT EXISTS partner_document_scan_jobs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id     BIGINT UNSIGNED NOT NULL,
  application_id  BIGINT UNSIGNED NULL,
  expected_sha256 CHAR(64)        NOT NULL,
  status          ENUM('PENDING','CLAIMED','COMPLETED','FAILED','SUPERSEDED') NOT NULL DEFAULT 'PENDING',
  attempts        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts    TINYINT UNSIGNED NOT NULL DEFAULT 3,
  claimed_by      VARCHAR(64)     NULL,
  claimed_at      DATETIME        NULL,
  lease_expires_at DATETIME       NULL,
  next_retry_at   DATETIME        NULL,
  last_error      VARCHAR(255)    NULL,
  created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_pdsj_doc_status (document_id, status),
  KEY ix_pdsj_claim (status, next_retry_at, lease_expires_at),
  CONSTRAINT fk_pdsj_document    FOREIGN KEY (document_id)    REFERENCES partner_application_documents (id) ON DELETE CASCADE,
  CONSTRAINT fk_pdsj_application FOREIGN KEY (application_id) REFERENCES partner_applications (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
