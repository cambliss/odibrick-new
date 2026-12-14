-- =====================================================================
-- ODIBRICK · 030 · Property Image Storage Key Uniqueness (SEC-8F2-03)
-- =====================================================================
-- Enforces database-level uniqueness on property_images.storage_key so
-- concurrent same-property or cross-property photograph attachments can
-- never insert duplicate rows. Compatible with MySQL 8.0 utf8mb4 index
-- limits (VARCHAR(400) = 1600 bytes <= 3072-byte InnoDB limit) and with
-- FULL-mode workflows (duplicate() does not copy property_images, and
-- seed.js generates unique per-property keys).
-- Fails safely without deleting/rewriting data if duplicates exist.
-- =====================================================================
SET NAMES utf8mb4;

ALTER TABLE property_images
  ADD UNIQUE KEY uq_property_images_storage_key (storage_key);
