-- =====================================================================
-- ODIBRICK · 031 · Partner Media Upload Lifecycle Registry (SEC-8F2-08)
-- =====================================================================
-- Tracks server-created private partner photograph uploads from upload
-- (PENDING with bounded expires_at) through attachment (ATTACHED),
-- detachment (DETACHED), expiration (EXPIRED), and physical deletion
-- (DELETED). Prevents detached or expired uploads from remaining
-- indefinitely readable or re-attachable solely via key prefix matching,
-- and enables safe, race-free dry-run/audited orphan storage cleanup.
-- =====================================================================
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS partner_media_uploads (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  storage_key          VARCHAR(400)    NOT NULL,
  uploader_user_id     BIGINT UNSIGNED NOT NULL,
  status               ENUM('PENDING','ATTACHED','DETACHED','EXPIRED','DELETED') NOT NULL DEFAULT 'PENDING',
  attached_property_id BIGINT UNSIGNED NULL,
  size_bytes           INT UNSIGNED    NOT NULL DEFAULT 0,
  checksum             CHAR(64)        NULL,
  expires_at           DATETIME        NOT NULL,
  attached_at          DATETIME        NULL,
  detached_at          DATETIME        NULL,
  deleted_at           DATETIME        NULL,
  created_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pmu_storage_key (storage_key),
  KEY ix_pmu_uploader_status (uploader_user_id, status),
  KEY ix_pmu_cleanup (status, expires_at),
  KEY ix_pmu_property (attached_property_id),
  CONSTRAINT fk_pmu_uploader FOREIGN KEY (uploader_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_pmu_property FOREIGN KEY (attached_property_id) REFERENCES properties (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
