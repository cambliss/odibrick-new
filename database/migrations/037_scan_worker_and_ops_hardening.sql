-- =====================================================================
-- ODIBRICK · 037 · Private Outbound Scan Worker & Lease Hardening (9D.4)
-- =====================================================================
-- Additive migration adding:
--   1. partner_scan_workers (unique revocable worker credentials,
--      heartbeat & loaded antivirus engine/signature telemetry)
--   2. partner_document_scan_jobs.lease_token_hash (job-specific
--      cryptographic lease binding for document download & result commit)
-- Preserves migrations 001-036 untouched.
-- =====================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS partner_scan_workers (
  id                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  worker_id              VARCHAR(64)     NOT NULL,
  display_name           VARCHAR(120)    NOT NULL,
  secret_hash            CHAR(64)        NOT NULL,
  status                 ENUM('ACTIVE','REVOKED') NOT NULL DEFAULT 'ACTIVE',
  last_heartbeat_at      DATETIME        NULL,
  last_engine_version    VARCHAR(120)    NULL,
  last_signature_version VARCHAR(80)     NULL,
  last_scan_at           DATETIME        NULL,
  created_at             DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at             DATETIME        NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_psw_worker_id (worker_id),
  KEY ix_psw_status_hb (status, last_heartbeat_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE partner_document_scan_jobs
  ADD COLUMN lease_token_hash CHAR(64) NULL AFTER claimed_at;
