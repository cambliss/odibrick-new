import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../common/database/database.service';
import { StorageService } from '../storage/storage.service';
import { AuthUser } from '../../common/auth/auth.types';
import { newPublicId } from '../../common/util/ids';
import { hashPasswordWithPepper } from '../../common/util/password';
import { EmailProvider } from '../notifications/email-provider.interface';
import {
  renderPartnerActivationInviteTemplate,
  renderPartnerKycDecisionTemplate,
  renderPartnerMoreInfoRequiredTemplate,
} from '../notifications/partner-email-templates';
import {
  PARTNER_EMAIL_PROVIDER_TOKEN,
  PARTNER_MALWARE_SCANNER_TOKEN,
} from './partner-onboarding.service';
import { MalwareScanner } from './partner-document-scanner';
import { PartnerTransactionalEmailService } from './partner-transactional-email.service';
import { ScanWorkerService } from './scan-worker.service';

const STRONG_PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,128}$/;

@Injectable()
export class PartnerOpsReviewService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly storage: StorageService,
    @Inject(PARTNER_EMAIL_PROVIDER_TOKEN) private readonly emailProvider: EmailProvider,
    @Optional() private readonly transactionalEmail?: PartnerTransactionalEmailService,
    @Optional() @Inject(PARTNER_MALWARE_SCANNER_TOKEN) private readonly malwareScanner?: MalwareScanner,
    @Optional() private readonly scanWorker?: ScanWorkerService,
  ) {}

  isOpsStaffSurfaceEnabled(): boolean {
    const raw = (this.config.get<string>('partnerOnboarding.opsStaffSurfaceEnabled') ?? '')
      .trim()
      .toLowerCase();
    return raw === 'true' || raw === '1';
  }

  assertOpsSurfaceEnabled(): void {
    if (!this.isOpsStaffSurfaceEnabled()) {
      throw new NotFoundException('Partner Operations staff surface is not enabled on this host.');
    }
  }

  private sha256(val: string): string {
    return crypto.createHash('sha256').update(val).digest('hex');
  }

  private getCanonicalWebUrl(): string {
    return (
      this.config.get<string>('partnerOnboarding.canonicalWebUrl') ||
      this.config.get<string>('app.webUrl') ||
      'https://odibrick.com'
    ).replace(/\/+$/, '');
  }

  private getActivationTtlHours(): number {
    return Number(this.config.get<number>('partnerOnboarding.activationTokenTtlHours') ?? 48);
  }

  async getDashboardSummaryAndList(query: {
    search?: string;
    roleTrack?: string;
    city?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    assignedReviewerId?: number;
    page?: number;
    perPage?: number;
  }) {
    this.assertOpsSurfaceEnabled();

    const kpiRow = await this.db.one<Record<string, number>>(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'SUBMITTED' THEN 1 ELSE 0 END) AS submitted,
         SUM(CASE WHEN status = 'UNDER_REVIEW' THEN 1 ELSE 0 END) AS under_review,
         SUM(CASE WHEN status = 'MORE_INFO_REQUIRED' THEN 1 ELSE 0 END) AS more_info_required,
         SUM(CASE WHEN status = 'KYC_APPROVED' THEN 1 ELSE 0 END) AS kyc_approved,
         SUM(CASE WHEN status = 'KYC_REJECTED' THEN 1 ELSE 0 END) AS kyc_rejected,
         SUM(CASE WHEN status = 'PROVISIONED' THEN 1 ELSE 0 END) AS provisioned,
         SUM(CASE WHEN status = 'ACTIVATED' THEN 1 ELSE 0 END) AS activated
       FROM partner_applications`,
    );

    const where: string[] = ['1=1'];
    const params: any[] = [];
    if (query.search?.trim()) {
      where.push('pa.reference_code LIKE ?');
      params.push(`%${query.search.trim()}%`);
    }
    if (query.roleTrack && ['AGENT', 'BUILDER'].includes(query.roleTrack.toUpperCase())) {
      where.push('pa.role_track = ?');
      params.push(query.roleTrack.toUpperCase());
    }
    if (query.status?.trim()) {
      where.push('pa.status = ?');
      params.push(query.status.trim().toUpperCase());
    }
    if (query.city?.trim()) {
      where.push('JSON_CONTAINS(pa.operating_cities_json, JSON_QUOTE(?))');
      params.push(query.city.trim());
    }
    if (query.dateFrom?.trim()) {
      where.push('pa.submitted_at >= ?');
      params.push(query.dateFrom.trim());
    }
    if (query.dateTo?.trim()) {
      where.push('pa.submitted_at <= ?');
      params.push(`${query.dateTo.trim()} 23:59:59`);
    }
    if (query.assignedReviewerId) {
      where.push('pa.assigned_reviewer_id = ?');
      params.push(Number(query.assignedReviewerId));
    }

    const page = Math.max(1, Number(query.page || 1));
    const perPage = Math.min(50, Math.max(1, Number(query.perPage || 20)));
    const offset = (page - 1) * perPage;

    const countRow = await this.db.one<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM partner_applications pa WHERE ${where.join(' AND ')}`,
      params,
    );

    // Minimal PII in list rows (never exposes raw PAN, phone, address, or documents)
    const rows = await this.db.query<any>(
      `SELECT pa.id, pa.reference_code, pa.role_track, pa.status, pa.business_name,
              pa.operating_cities_json, pa.duplicate_flag, pa.current_revision_no,
              pa.assigned_reviewer_id, pa.submitted_at, pa.updated_at
         FROM partner_applications pa
        WHERE ${where.join(' AND ')}
        ORDER BY pa.submitted_at DESC, pa.id DESC
        LIMIT ? OFFSET ?`,
      [...params, perPage, offset],
    );

    return {
      kpis: {
        total: Number(kpiRow?.total ?? 0),
        submitted: Number(kpiRow?.submitted ?? 0),
        underReview: Number(kpiRow?.under_review ?? 0),
        moreInfoRequired: Number(kpiRow?.more_info_required ?? 0),
        kycApproved: Number(kpiRow?.kyc_approved ?? 0),
        kycRejected: Number(kpiRow?.kyc_rejected ?? 0),
        awaitingActivation: Number(kpiRow?.provisioned ?? 0),
        activated: Number(kpiRow?.activated ?? 0),
      },
      data: rows.map((r) => ({
        id: Number(r.id),
        referenceCode: r.reference_code,
        roleTrack: r.role_track,
        status: r.status,
        businessName: r.business_name || 'Individual Applicant',
        cities: typeof r.operating_cities_json === 'string' ? JSON.parse(r.operating_cities_json) : r.operating_cities_json,
        duplicateFlag: Boolean(r.duplicate_flag),
        currentRevisionNo: Number(r.current_revision_no ?? 1),
        assignedReviewerId: r.assigned_reviewer_id ? Number(r.assigned_reviewer_id) : null,
        submittedAt: r.submitted_at,
        updatedAt: r.updated_at,
      })),
      meta: {
        page,
        perPage,
        total: Number(countRow?.cnt ?? 0),
      },
    };
  }

  async getApplicationDetail(applicationId: number) {
    this.assertOpsSurfaceEnabled();
    const app = await this.db.one<any>(
      'SELECT * FROM partner_applications WHERE id = ? LIMIT 1',
      [applicationId],
    );
    if (!app) throw new NotFoundException('Partner application not found.');

    const docs = await this.db.query<any>(
      `SELECT id, public_id, doc_slot, status, original_filename, detected_mime, size_bytes,
              sha256, scanned_sha256, malware_scan_status, malware_scan_detail,
              scan_engine_version, scan_attempts, last_scan_error,
              review_status, review_comment, reviewed_by, reviewed_at, scanned_at, attached_at
         FROM partner_application_documents
        WHERE application_id = ? AND status NOT IN ('REPLACED','DELETED')
        ORDER BY id ASC`,
      [applicationId],
    );

    const revisions = await this.db.query<any>(
      `SELECT id, revision_no, actor_type, actor_user_id, from_status, to_status, notes, created_at
         FROM partner_application_revisions
        WHERE application_id = ?
        ORDER BY revision_no DESC`,
      [applicationId],
    );

    const notifications = await this.db.query<any>(
      `SELECT id, template_code, channel, priority, status, provider_status, provider,
              provider_message_id, http_status, attempts, max_attempts, last_error,
              next_retry_at, sent_at, created_at, updated_at
         FROM partner_notification_deliveries
        WHERE application_id = ?
        ORDER BY id DESC
        LIMIT 30`,
      [applicationId],
    );

    const latestInvite = await this.db.one<any>(
      `SELECT id, expires_at, used_at, revoked_at, created_at
         FROM partner_activation_tokens
        WHERE application_id = ?
        ORDER BY id DESC
        LIMIT 1`,
      [applicationId],
    );

    return {
      id: Number(app.id),
      referenceCode: app.reference_code,
      roleTrack: app.role_track,
      status: app.status,
      currentRevisionNo: Number(app.current_revision_no ?? 1),
      approvedRevisionNo: app.approved_revision_no ? Number(app.approved_revision_no) : null,
      assignedReviewerId: app.assigned_reviewer_id ? Number(app.assigned_reviewer_id) : null,
      applicant: {
        fullName: app.full_name,
        designation: app.designation,
        mobileE164: app.mobile_e164,
        mobileVerifiedAt: app.mobile_verified_at,
        email: app.email,
        emailVerifiedAt: app.email_verified_at,
        contactAddress: app.contact_address,
      },
      business: {
        businessName: app.business_name,
        entityConstitution: app.entity_constitution,
        registrationNo: app.registration_no,
        panLast4: app.pan_last4,
        gstin: app.gstin,
        officeAddress: app.office_address,
        website: app.website,
        cities: typeof app.operating_cities_json === 'string' ? JSON.parse(app.operating_cities_json) : app.operating_cities_json,
        localities: app.localities,
        categories: typeof app.listing_categories_json === 'string' ? JSON.parse(app.listing_categories_json) : app.listing_categories_json,
        experienceYears: app.experience_years,
        approxListings: app.approx_listings,
        additionalNotes: app.additional_notes,
      },
      regulatory: {
        reraStatus: app.rera_status,
        reraNumber: app.rera_number,
        reraState: app.rera_state,
        reraExpiry: app.rera_expiry,
        reraExtra: app.rera_extra,
        reraExplanation: app.rera_explanation,
        projectNames: app.project_names,
        authorityDetails: app.authority_details,
        idType: app.id_type,
      },
      verification: {
        contactOtpVerified: Boolean(app.mobile_verified_at && app.email_verified_at),
        identityVerified: Boolean(app.identity_verified),
        regulatoryVerified: Boolean(app.regulatory_verified),
        businessVerified: Boolean(app.business_verified),
        complianceResolved: Boolean(app.compliance_resolved),
        duplicateFlag: Boolean(app.duplicate_flag),
        internalNotes: app.internal_notes,
      },
      declaration: {
        consentVersion: app.consent_version,
        signatoryName: app.signatory_name,
        signedDate: app.signed_date,
        declarationAcceptedAt: app.declaration_accepted_at,
        privacyAcceptedAt: app.privacy_accepted_at,
      },
      provisioning: {
        provisionedUserId: app.provisioned_user_id ? Number(app.provisioned_user_id) : null,
        provisionedBy: app.provisioned_by ? Number(app.provisioned_by) : null,
        provisionedAt: app.provisioned_at,
      },
      documents: docs.map((d) => ({
        id: Number(d.id),
        publicId: d.public_id,
        docSlot: d.doc_slot,
        status: d.status,
        filename: d.original_filename,
        mime: d.detected_mime,
        sizeBytes: Number(d.size_bytes),
        scanStatus: d.malware_scan_status,
        scanDetail: d.malware_scan_detail,
        scanEngineVersion: d.scan_engine_version ?? null,
        scanAttempts: Number(d.scan_attempts ?? 0),
        lastScanError: d.last_scan_error ?? null,
        scannedAt: d.scanned_at ?? null,
        canDownload:
          d.malware_scan_status === 'CLEAN' &&
          Boolean(d.scanned_sha256) &&
          d.scanned_sha256 === d.sha256,
        canRescan: ['PENDING', 'QUARANTINED', 'SCAN_FAILED'].includes(d.malware_scan_status),
        reviewStatus: d.review_status,
        reviewComment: d.review_comment,
        reviewedAt: d.reviewed_at,
      })),
      revisions,
      notifications: (notifications ?? []).map((n: any) => ({
        id: Number(n.id),
        templateCode: n.template_code,
        channel: n.channel,
        priority: n.priority ?? 'STANDARD',
        status: n.status,
        providerStatus: n.provider_status ?? (n.status === 'SENT' ? 'ACCEPTED' : 'FAILED'),
        provider: n.provider,
        providerMessageId: n.provider_message_id ?? null,
        httpStatus: n.http_status ? Number(n.http_status) : null,
        attempts: Number(n.attempts ?? 0),
        maxAttempts: Number(n.max_attempts ?? 1),
        lastError: n.last_error ?? null,
        nextRetryAt: n.next_retry_at ?? null,
        sentAt: n.sent_at ?? null,
        createdAt: n.created_at,
        updatedAt: n.updated_at,
      })),
      activationInvitation: latestInvite
        ? {
            expiresAt: latestInvite.expires_at,
            usedAt: latestInvite.used_at ?? null,
            revokedAt: latestInvite.revoked_at ?? null,
            issuedAt: latestInvite.created_at,
            isExpired:
              !latestInvite.used_at &&
              !latestInvite.revoked_at &&
              new Date(latestInvite.expires_at).getTime() <= Date.now(),
            canResend: app.status === 'PROVISIONED',
          }
        : null,
      submittedAt: app.submitted_at,
      updatedAt: app.updated_at,
    };
  }

  async streamDocumentForReviewer(
    applicationId: number,
    docPublicId: string,
    actor: AuthUser,
    ip?: string,
  ): Promise<{ buffer: Buffer; mime: string; filename: string }> {
    this.assertOpsSurfaceEnabled();
    const doc = await this.db.one<any>(
      `SELECT id, application_id, storage_key, original_filename, detected_mime, sha256, scanned_sha256, malware_scan_status, status
         FROM partner_application_documents
        WHERE public_id = ? AND application_id = ?
        LIMIT 1`,
      [docPublicId, applicationId],
    );
    if (!doc) throw new NotFoundException('Supporting document not found.');

    const actorRole = actor.roles?.[0] ?? 'STAFF';
    const ipHash = ip ? this.sha256(ip) : null;

    if (doc.malware_scan_status !== 'CLEAN') {
      const action = doc.malware_scan_status === 'INFECTED' ? 'BLOCKED_INFECTED' : 'BLOCKED_QUARANTINED';
      await this.db.execute(
        `INSERT INTO partner_application_document_access_logs (document_id, application_id, actor_user_id, actor_role, action, ip_hash)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [doc.id, applicationId, actor.id, actorRole, action, ipHash],
      );
      throw new ForbiddenException(
        `Document is ${doc.malware_scan_status} and cannot be opened until positively scanned CLEAN.`,
      );
    }

    const buffer = await this.storage.readRaw(doc.storage_key);
    const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== doc.sha256 || !doc.scanned_sha256 || actualSha !== doc.scanned_sha256) {
      await this.db.execute(
        `INSERT INTO partner_application_document_access_logs (document_id, application_id, actor_user_id, actor_role, action, ip_hash)
         VALUES (?, ?, ?, ?, 'CHECKSUM_MISMATCH', ?)`,
        [doc.id, applicationId, actor.id, actorRole, ipHash],
      );
      throw new ConflictException('Document integrity verification failed (SHA-256 mismatch).');
    }

    await this.db.execute(
      `INSERT INTO partner_application_document_access_logs (document_id, application_id, actor_user_id, actor_role, action, ip_hash)
       VALUES (?, ?, ?, ?, 'DOWNLOAD', ?)`,
      [doc.id, applicationId, actor.id, actorRole, ipHash],
    );

    return {
      buffer,
      mime: doc.detected_mime,
      filename: doc.original_filename,
    };
  }

  /**
    * Authorized staff rescan for QUARANTINED / PENDING / SCAN_FAILED documents.
    * Re-reads private storage object and verifies SHA-256 integrity before scanning.
    * Runs live MalwareScanner (ClamAV zINSTREAM); never bypasses quarantine on failure.
    * Guarded against concurrent document replacement via FOR UPDATE + sha256 re-check.
    * NEVER auto-approves manual KYC review_status when CLEAN.
    */
  async rescanDocument(
    applicationId: number,
    docPublicId: string,
    actor: AuthUser,
    ip?: string,
  ) {
    this.assertOpsSurfaceEnabled();
    if (!this.malwareScanner) {
      throw new ConflictException('Antivirus scanner service is not available.');
    }

    const doc = await this.db.one<any>(
      `SELECT id, application_id, storage_key, detected_mime, sha256, malware_scan_status, status
         FROM partner_application_documents
        WHERE public_id = ? AND application_id = ? AND status NOT IN ('REPLACED','DELETED')
        LIMIT 1`,
      [docPublicId, applicationId],
    );
    if (!doc) throw new NotFoundException('Supporting document not found.');
    if (doc.malware_scan_status === 'INFECTED') {
      throw new ForbiddenException('Infected documents cannot be cleared via rescan; request a replacement.');
    }

    let buffer: Buffer;
    try {
      buffer = await this.storage.readRaw(doc.storage_key);
    } catch {
      await this.db.execute(
        `UPDATE partner_application_documents
            SET malware_scan_status = 'SCAN_FAILED',
                scan_attempts = scan_attempts + 1,
                last_scan_error = 'Stored document object is missing or unreadable.'
          WHERE id = ?`,
        [doc.id],
      );
      throw new ConflictException('Stored document object is missing or unreadable.');
    }

    const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualSha !== doc.sha256) {
      await this.db.execute(
        `UPDATE partner_application_documents
            SET malware_scan_status = 'SCAN_FAILED',
                scan_attempts = scan_attempts + 1,
                last_scan_error = 'SHA-256 content integrity mismatch.'
          WHERE id = ?`,
        [doc.id],
      );
      await this.db.execute(
        `INSERT INTO partner_application_document_access_logs (document_id, application_id, actor_user_id, actor_role, action, ip_hash)
         VALUES (?, ?, ?, ?, 'CHECKSUM_MISMATCH', ?)`,
        [doc.id, applicationId, actor.id, actor.roles?.[0] ?? 'KYC_TEAM', ip ? this.sha256(ip) : null],
      );
      throw new ConflictException('Document integrity verification failed (SHA-256 mismatch).');
    }

    // Async worker mode (e.g. Render Free without local ClamAV): enqueue durable worker scan job
    const hasLocalClamav = Boolean((this.config.get<string>('partnerOnboarding.clamavHost') ?? '').trim());
    if (!hasLocalClamav && this.scanWorker?.isWorkerEnabled()) {
      const queuedResult = await this.db.transaction(async (conn) => {
        // Canonical lock order: partner_applications first, then partner_application_documents
        // Prevents racing with concurrent approveKyc / provisionApprovedApplication
        await conn.query(`SELECT id FROM partner_applications WHERE id = ? FOR UPDATE`, [applicationId]);

        const [lockedRows]: any = await conn.query(
          `SELECT id, status, sha256, malware_scan_status FROM partner_application_documents WHERE id = ? FOR UPDATE`,
          [doc.id],
        );
        const locked = lockedRows?.[0];
        if (!locked || locked.status === 'REPLACED' || locked.status === 'DELETED' || locked.sha256 !== actualSha) {
          throw new ConflictException('Document was replaced or modified during rescan request.');
        }
        if (locked.malware_scan_status === 'INFECTED') {
          throw new ForbiddenException('Infected documents cannot be cleared via rescan; request a replacement.');
        }

        const queued = await this.scanWorker!.enqueueDocumentScanJobInTx(
          conn,
          Number(doc.id),
          applicationId,
          actualSha,
        );

        await conn.execute(
          `UPDATE partner_application_documents
              SET status = 'QUARANTINED',
                  malware_scan_status = 'PENDING',
                  malware_scan_detail = 'Queued for asynchronous antivirus scan by private worker.',
                  scanned_sha256 = NULL,
                  last_scan_error = NULL,
                  review_status = CASE WHEN review_status = 'APPROVED' THEN 'PENDING' ELSE review_status END
            WHERE id = ?`,
          [doc.id],
        );

        await conn.execute(
          `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
           VALUES (?, ?, 'partner_application.document_rescan_queued', 'partner_application_document', ?, 'SUCCESS', ?)`,
          [
            actor.id,
            actor.roles?.[0] ?? 'KYC_TEAM',
            doc.id,
            JSON.stringify({ applicationId, jobId: queued.jobId, alreadyQueued: queued.alreadyQueued }),
          ],
        );

        return queued;
      });

      return {
        publicId: docPublicId,
        scanStatus: 'PENDING',
        queued: true,
        alreadyQueued: queuedResult.alreadyQueued,
        jobId: queuedResult.jobId,
        detail: queuedResult.alreadyQueued
          ? 'Document is already queued for asynchronous antivirus scan.'
          : 'Document queued for asynchronous antivirus scan by private worker.',
      };
    }

    await this.db.execute(
      `UPDATE partner_application_documents SET malware_scan_status = 'SCANNING' WHERE id = ? AND sha256 = ?`,
      [doc.id, doc.sha256],
    );

    const outcome = await this.malwareScanner.scan(buffer, doc.detected_mime);
    const engineVersion = this.malwareScanner.getVersion
      ? await this.malwareScanner.getVersion().catch(() => null)
      : null;

    await this.db.transaction(async (conn) => {
      const [lockedRows]: any = await conn.query(
        `SELECT id, status, sha256 FROM partner_application_documents WHERE id = ? FOR UPDATE`,
        [doc.id],
      );
      const locked = lockedRows?.[0];
      if (!locked || locked.status === 'REPLACED' || locked.status === 'DELETED' || locked.sha256 !== actualSha) {
        throw new ConflictException('Document was replaced or modified during scanning.');
      }

      const nextStatus =
        outcome.status === 'CLEAN'
          ? 'CLEAN'
          : outcome.status === 'INFECTED'
            ? 'INFECTED'
            : 'QUARANTINED';

      await conn.execute(
        `UPDATE partner_application_documents
            SET malware_scan_status = ?,
                malware_scan_detail = ?,
                scanned_sha256 = ?,
                scanned_at = NOW(),
                scan_engine_version = COALESCE(?, scan_engine_version),
                scan_attempts = scan_attempts + 1,
                last_scan_error = ?
          WHERE id = ?`,
        [
          nextStatus,
          outcome.detail.slice(0, 250),
          nextStatus === 'CLEAN' ? actualSha : null,
          engineVersion,
          nextStatus === 'CLEAN' ? null : outcome.detail.slice(0, 250),
          doc.id,
        ],
      );

      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.document_rescanned', 'partner_application_document', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.roles?.[0] ?? 'KYC_TEAM',
          doc.id,
          JSON.stringify({ applicationId, scanStatus: nextStatus, engineVersion }),
        ],
      );
    });

    return {
      publicId: docPublicId,
      scanStatus: outcome.status,
      detail: outcome.detail,
      engineVersion,
      scannedSha256: outcome.status === 'CLEAN' ? actualSha : null,
    };
  }

  async startReview(applicationId: number, actor: AuthUser) {
    this.assertOpsSurfaceEnabled();
    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT id, status, current_revision_no FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];
      if (app.status !== 'SUBMITTED') {
        throw new ConflictException(`Cannot start review from status ${app.status}.`);
      }
      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'UNDER_REVIEW',
                assigned_reviewer_id = ?,
                current_revision_no = ?
          WHERE id = ?`,
        [actor.id, nextRev, applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'KYC_TEAM', ?, 'SUBMITTED', 'UNDER_REVIEW', 'Reviewer started KYC verification')`,
        [applicationId, nextRev, actor.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.review_started', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'KYC_TEAM', applicationId, JSON.stringify({ revisionNo: nextRev })],
      );
    });
    return { status: 'UNDER_REVIEW', assignedReviewerId: actor.id };
  }

  async reviewDocument(
    applicationId: number,
    docPublicId: string,
    input: { reviewStatus: 'APPROVED' | 'REJECTED' | 'NEEDS_REPLACEMENT'; comment?: string },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        `SELECT id, malware_scan_status FROM partner_application_documents
          WHERE public_id = ? AND application_id = ? FOR UPDATE`,
        [docPublicId, applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Document not found.');
      const doc = rows[0];
      if (input.reviewStatus === 'APPROVED' && doc.malware_scan_status !== 'CLEAN') {
        throw new BadRequestException(
          'Cannot approve an unscanned, quarantined, or infected document.',
        );
      }
      await conn.execute(
        `UPDATE partner_application_documents
            SET review_status = ?, review_comment = ?, reviewed_by = ?, reviewed_at = NOW()
          WHERE id = ?`,
        [input.reviewStatus, input.comment?.trim() || null, actor.id, doc.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.document_reviewed', 'partner_application_document', ?, 'SUCCESS', ?)`,
        [
          actor.id,
          actor.roles?.[0] ?? 'KYC_TEAM',
          doc.id,
          JSON.stringify({ applicationId, reviewStatus: input.reviewStatus }),
        ],
      );
    });
    return { publicId: docPublicId, reviewStatus: input.reviewStatus };
  }

  async updateVerificationChecks(
    applicationId: number,
    input: {
      identityVerified?: boolean;
      regulatoryVerified?: boolean;
      businessVerified?: boolean;
      complianceResolved?: boolean;
      internalNotes?: string;
    },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    await this.db.execute(
      `UPDATE partner_applications
          SET identity_verified = COALESCE(?, identity_verified),
              regulatory_verified = COALESCE(?, regulatory_verified),
              business_verified = COALESCE(?, business_verified),
              compliance_resolved = COALESCE(?, compliance_resolved),
              internal_notes = COALESCE(?, internal_notes)
        WHERE id = ? AND status = 'UNDER_REVIEW'`,
      [
        input.identityVerified === undefined ? null : input.identityVerified ? 1 : 0,
        input.regulatoryVerified === undefined ? null : input.regulatoryVerified ? 1 : 0,
        input.businessVerified === undefined ? null : input.businessVerified ? 1 : 0,
        input.complianceResolved === undefined ? null : input.complianceResolved ? 1 : 0,
        input.internalNotes === undefined ? null : input.internalNotes,
        applicationId,
      ],
    );
    await this.db.execute(
      `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
       VALUES (?, ?, 'partner_application.checks_updated', 'partner_application', ?, 'SUCCESS', ?)`,
      [actor.id, actor.roles?.[0] ?? 'KYC_TEAM', applicationId, JSON.stringify({ updated: true })],
    );
    return { updated: true };
  }

  async requestMoreInfo(
    applicationId: number,
    input: { reason: string; requestedFields?: string[] },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    const reason = (input.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException('A clear reason is required.');

    const rawCorrectionToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.sha256(rawCorrectionToken);
    let appInfo: { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number } | null = null;

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT id, reference_code, email, email_hmac, full_name, status, current_revision_no FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];
      if (app.status !== 'UNDER_REVIEW') {
        throw new ConflictException(`Cannot request more info from status ${app.status}.`);
      }
      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'MORE_INFO_REQUIRED',
                approved_revision_no = NULL,
                kyc_decision_reason = ?,
                current_revision_no = ?
          WHERE id = ?`,
        [reason, nextRev, applicationId],
      );
      await conn.execute(
        'UPDATE partner_correction_tokens SET revoked_at = NOW() WHERE application_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_correction_tokens (application_id, token_hash, requested_fields_json, expires_at, issued_by)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 72 HOUR), ?)`,
        [applicationId, tokenHash, JSON.stringify(input.requestedFields ?? []), actor.id],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'KYC_TEAM', ?, 'UNDER_REVIEW', 'MORE_INFO_REQUIRED', ?)`,
        [applicationId, nextRev, actor.id, reason],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.more_info_requested', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'KYC_TEAM', applicationId, JSON.stringify({ reason })],
      );
      appInfo = {
        referenceCode: app.reference_code,
        email: app.email,
        emailHmac: app.email_hmac ?? this.sha256(app.email),
        fullName: app.full_name,
        revisionNo: nextRev,
      };
    });

    if (appInfo) {
      const info = appInfo as { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number };
      const correctionUrl = `${this.getCanonicalWebUrl()}/partners/apply/correction#token=${rawCorrectionToken}`;
      const rendered = renderPartnerMoreInfoRequiredTemplate({
        applicantName: info.fullName,
        referenceCode: info.referenceCode,
        summary: reason,
        correctionUrl,
        expiresHours: 72,
        canonicalWebUrl: this.getCanonicalWebUrl(),
      });
      if (this.transactionalEmail) {
        await this.transactionalEmail.dispatchTrackedEmail({
          applicationId,
          idempotencyKey: `more_info:${applicationId}:rev:${info.revisionNo}`,
          priority: 'ESSENTIAL',
          recipientEmail: info.email,
          recipientHmac: info.emailHmac,
          rendered,
          tags: ['partner-onboarding', 'more-info'],
          allowScheduledRetry: false,
        });
      } else {
        await this.emailProvider.send({
          to: info.email,
          subject: rendered.subject,
          htmlContent: rendered.htmlContent,
          textContent: rendered.textContent,
          templateCode: rendered.templateCode,
        });
      }
    }

    return { status: 'MORE_INFO_REQUIRED', correctionTokenIssued: true };
  }

  async submitApplicantCorrection(
    token: string,
    updates: { businessName?: string; reraExplanation?: string; notes?: string },
  ) {
    const tokenHash = this.sha256(token || '');
    let referenceCode = '';
    await this.db.transaction(async (conn) => {
      const [tokRows]: any = await conn.query(
        `SELECT id, application_id, expires_at, used_at, revoked_at
           FROM partner_correction_tokens
          WHERE token_hash = ?
          FOR UPDATE`,
        [tokenHash],
      );
      if (!tokRows?.length) throw new UnauthorizedException('Invalid correction link.');
      const tok = tokRows[0];
      if (tok.used_at || tok.revoked_at || new Date(tok.expires_at).getTime() <= Date.now()) {
        throw new UnauthorizedException('Correction link has expired or already been used.');
      }

      const [appRows]: any = await conn.query(
        'SELECT id, reference_code, status, current_revision_no FROM partner_applications WHERE id = ? FOR UPDATE',
        [tok.application_id],
      );
      if (!appRows?.length || appRows[0].status !== 'MORE_INFO_REQUIRED') {
        throw new ConflictException('Application is not awaiting corrections.');
      }
      const app = appRows[0];
      referenceCode = app.reference_code;
      const nextRev = Number(app.current_revision_no) + 1;

      await conn.execute(
        `UPDATE partner_applications
            SET business_name = COALESCE(?, business_name),
                rera_explanation = COALESCE(?, rera_explanation),
                additional_notes = COALESCE(?, additional_notes),
                status = 'SUBMITTED',
                approved_revision_no = NULL,
                current_revision_no = ?
          WHERE id = ?`,
        [
          updates.businessName?.trim() || null,
          updates.reraExplanation?.trim() || null,
          updates.notes?.trim() || null,
          nextRev,
          app.id,
        ],
      );
      await conn.execute('UPDATE partner_correction_tokens SET used_at = NOW() WHERE id = ?', [tok.id]);
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, from_status, to_status, notes)
         VALUES (?, ?, 'APPLICANT', 'MORE_INFO_REQUIRED', 'SUBMITTED', 'Applicant submitted requested corrections')`,
        [app.id, nextRev],
      );
    });
    return { resubmitted: true, referenceCode, status: 'SUBMITTED' };
  }

  async approveKyc(
    applicationId: number,
    input: { expectedRevisionNo: number; notes?: string },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    let appInfo: { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number } | null = null;

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT * FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];
      if (app.status !== 'UNDER_REVIEW') {
        throw new ConflictException(`Cannot approve KYC from status ${app.status}.`);
      }
      if (Number(app.current_revision_no) !== Number(input.expectedRevisionNo)) {
        throw new ConflictException(
          'Stale application revision: application was updated after you opened it. Refresh and re-verify.',
        );
      }
      if (!app.mobile_verified_at || !app.email_verified_at) {
        throw new BadRequestException('Both mobile and email OTP verifications must be present.');
      }
      if (!app.identity_verified || !app.regulatory_verified || !app.business_verified) {
        throw new BadRequestException(
          'Identity, regulatory, and business verification checks must all be completed before KYC approval.',
        );
      }
      if (!app.compliance_resolved) {
        throw new BadRequestException('Unresolved duplicate or compliance issue blocks approval.');
      }

      const [docs]: any = await conn.query(
        `SELECT id, application_id, doc_slot, sha256, scanned_sha256, malware_scan_status, review_status
           FROM partner_application_documents
          WHERE application_id = ? AND status NOT IN ('REPLACED','DELETED')
          FOR UPDATE`,
        [applicationId],
      );
      if ((docs ?? []).some((d: any) => d.malware_scan_status === 'INFECTED')) {
        throw new BadRequestException(
          'Cannot approve KYC while an attached document is flagged INFECTED. Remove or replace it first.',
        );
      }
      if (
        (docs ?? []).some(
          (d: any) =>
            Number(d.application_id) !== Number(applicationId) ||
            d.malware_scan_status !== 'CLEAN' ||
            !d.scanned_sha256 ||
            d.scanned_sha256 !== d.sha256,
        )
      ) {
        throw new BadRequestException(
          'All attached supporting documents must have a verified CLEAN antivirus scan matching their current SHA-256 before KYC approval.',
        );
      }
      const approvedCleanSlots = new Set<string>(
        (docs ?? [])
          .filter(
            (d: any) =>
              d.malware_scan_status === 'CLEAN' &&
              Boolean(d.scanned_sha256) &&
              d.scanned_sha256 === d.sha256 &&
              d.review_status === 'APPROVED',
          )
          .map((d: any) => d.doc_slot),
      );
      if (!approvedCleanSlots.has('identityFile') || !approvedCleanSlots.has('addressFile')) {
        throw new BadRequestException(
          'Mandatory identity and address documents must be positively scanned CLEAN and APPROVED before KYC approval.',
        );
      }
      if (app.rera_status === 'Registered' && !approvedCleanSlots.has('reraFile')) {
        throw new BadRequestException(
          'RERA certificate must be positively scanned CLEAN and APPROVED for Registered RERA applications.',
        );
      }

      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'KYC_APPROVED',
                current_revision_no = ?,
                approved_revision_no = ?,
                kyc_reviewed_by = ?,
                kyc_reviewed_at = NOW(),
                kyc_decision_reason = ?
          WHERE id = ?`,
        [nextRev, nextRev, actor.id, input.notes?.trim() || 'KYC approved', applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'KYC_TEAM', ?, 'UNDER_REVIEW', 'KYC_APPROVED', ?)`,
        [applicationId, nextRev, actor.id, input.notes?.trim() || 'KYC approved'],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.kyc_approved', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'KYC_TEAM', applicationId, JSON.stringify({ approvedRevisionNo: nextRev })],
      );
      appInfo = {
        referenceCode: app.reference_code,
        email: app.email,
        emailHmac: app.email_hmac ?? this.sha256(app.email),
        fullName: app.full_name,
        revisionNo: nextRev,
      };
    });

    if (appInfo) {
      const info = appInfo as { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number };
      const rendered = renderPartnerKycDecisionTemplate({
        applicantName: info.fullName,
        referenceCode: info.referenceCode,
        decision: 'APPROVED',
        canonicalWebUrl: this.getCanonicalWebUrl(),
      });
      if (this.transactionalEmail) {
        await this.transactionalEmail.dispatchTrackedEmail({
          applicationId,
          idempotencyKey: `kyc_approved:${applicationId}:rev:${info.revisionNo}`,
          priority: 'ESSENTIAL',
          recipientEmail: info.email,
          recipientHmac: info.emailHmac,
          rendered,
          tags: ['partner-onboarding', 'kyc-approved'],
          allowScheduledRetry: true,
          safeRetrySummary: { applicantName: info.fullName, referenceCode: info.referenceCode, decision: 'APPROVED' },
        });
      } else {
        await this.emailProvider.send({
          to: info.email,
          subject: rendered.subject,
          htmlContent: rendered.htmlContent,
          textContent: rendered.textContent,
          templateCode: rendered.templateCode,
        });
      }
    }

    return { status: 'KYC_APPROVED' };
  }

  async rejectKyc(applicationId: number, input: { reason: string }, actor: AuthUser) {
    this.assertOpsSurfaceEnabled();
    const reason = (input.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException('A rejection reason is required.');
    let appInfo: { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number } | null = null;

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT id, reference_code, email, email_hmac, full_name, status, current_revision_no FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];
      if (app.status !== 'UNDER_REVIEW') {
        throw new ConflictException(`Cannot reject KYC from status ${app.status}.`);
      }
      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'KYC_REJECTED',
                approved_revision_no = NULL,
                current_revision_no = ?,
                kyc_reviewed_by = ?,
                kyc_reviewed_at = NOW(),
                kyc_decision_reason = ?
          WHERE id = ?`,
        [nextRev, actor.id, reason, applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'KYC_TEAM', ?, 'UNDER_REVIEW', 'KYC_REJECTED', ?)`,
        [applicationId, nextRev, actor.id, reason],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.kyc_rejected', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'KYC_TEAM', applicationId, JSON.stringify({ reason })],
      );
      appInfo = {
        referenceCode: app.reference_code,
        email: app.email,
        emailHmac: app.email_hmac ?? this.sha256(app.email),
        fullName: app.full_name,
        revisionNo: nextRev,
      };
    });

    if (appInfo) {
      const info = appInfo as { referenceCode: string; email: string; emailHmac: string; fullName: string; revisionNo: number };
      const rendered = renderPartnerKycDecisionTemplate({
        applicantName: info.fullName,
        referenceCode: info.referenceCode,
        decision: 'REJECTED',
        reason,
        canonicalWebUrl: this.getCanonicalWebUrl(),
      });
      if (this.transactionalEmail) {
        await this.transactionalEmail.dispatchTrackedEmail({
          applicationId,
          idempotencyKey: `kyc_rejected:${applicationId}:rev:${info.revisionNo}`,
          priority: 'ESSENTIAL',
          recipientEmail: info.email,
          recipientHmac: info.emailHmac,
          rendered,
          tags: ['partner-onboarding', 'kyc-rejected'],
          allowScheduledRetry: true,
          safeRetrySummary: { applicantName: info.fullName, referenceCode: info.referenceCode, decision: 'REJECTED', reason },
        });
      } else {
        await this.emailProvider.send({
          to: info.email,
          subject: rendered.subject,
          htmlContent: rendered.htmlContent,
          textContent: rendered.textContent,
          templateCode: rendered.templateCode,
        });
      }
    }

    return { status: 'KYC_REJECTED' };
  }

  /**
    * ADMIN / SUPER_ADMIN provisioning (KYC_TEAM is denied via @RequirePermissions('user.manage')).
    * Enforces KYC_APPROVED, unchanged revision, verified contacts, CLEAN/APPROVED docs, and non-active user until activation.
    */
  async provisionApprovedApplication(
    applicationId: number,
    input: { authorizeInvitationEmail: boolean },
    actor: AuthUser,
  ) {
    this.assertOpsSurfaceEnabled();
    if (input.authorizeInvitationEmail !== true) {
      throw new BadRequestException(
        'Administrator must explicitly authorize sending the activation invitation email.',
      );
    }

    const rawActivationToken = crypto.randomBytes(32).toString('base64url'); // 256 bits entropy
    const tokenHash = this.sha256(rawActivationToken);
    const ttlHours = this.getActivationTtlHours();
    const pepper = this.config.get<string>('auth.pepper') ?? '';
    // Unusable placeholder hash until partner completes /activate password setup
    const unusableHash = await hashPasswordWithPepper(crypto.randomBytes(32).toString('hex'), pepper);

    let inviteCtx: {
      userId: number;
      referenceCode: string;
      roleTrack: 'AGENT' | 'BUILDER';
      fullName: string;
      email: string;
      emailHmac: string;
    } | null = null;

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT * FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];

      if (app.status !== 'KYC_APPROVED') {
        throw new ForbiddenException(
          `Cannot provision account: application status is ${app.status} (must be KYC_APPROVED).`,
        );
      }
      if (app.provisioned_user_id) {
        throw new ConflictException('An account has already been provisioned for this application.');
      }
      if (!app.approved_revision_no || Number(app.approved_revision_no) !== Number(app.current_revision_no)) {
        throw new ConflictException(
          'Application was modified after KYC approval and requires fresh KYC review.',
        );
      }
      if (!app.mobile_verified_at || !app.email_verified_at || !app.compliance_resolved) {
        throw new BadRequestException('Required contact verifications or compliance checks are incomplete.');
      }

      const [docs]: any = await conn.query(
        `SELECT id, application_id, doc_slot, sha256, scanned_sha256, malware_scan_status, review_status
           FROM partner_application_documents
          WHERE application_id = ? AND status NOT IN ('REPLACED','DELETED')
          FOR UPDATE`,
        [applicationId],
      );
      if ((docs ?? []).some((d: any) => d.malware_scan_status === 'INFECTED')) {
        throw new BadRequestException('Cannot provision account while an attached document is INFECTED.');
      }
      if (
        (docs ?? []).some(
          (d: any) =>
            Number(d.application_id) !== Number(applicationId) ||
            d.malware_scan_status !== 'CLEAN' ||
            !d.scanned_sha256 ||
            d.scanned_sha256 !== d.sha256,
        )
      ) {
        throw new BadRequestException(
          'All attached supporting documents must have a verified CLEAN antivirus scan matching their current SHA-256.',
        );
      }
      const validSlots = new Set<string>(
        (docs ?? [])
          .filter(
            (d: any) =>
              d.malware_scan_status === 'CLEAN' &&
              Boolean(d.scanned_sha256) &&
              d.scanned_sha256 === d.sha256 &&
              d.review_status === 'APPROVED',
          )
          .map((d: any) => d.doc_slot),
      );
      if (!validSlots.has('identityFile') || !validSlots.has('addressFile')) {
        throw new BadRequestException('Mandatory supporting documents are not verified.');
      }
      if (app.rera_status === 'Registered' && !validSlots.has('reraFile')) {
        throw new BadRequestException('RERA certificate is not verified.');
      }

      const [dupUser]: any = await conn.query(
        'SELECT id FROM users WHERE email = ? LIMIT 1',
        [app.email],
      );
      if (dupUser?.length) {
        throw new ConflictException('A user account with this email already exists.');
      }

      const [roleRows]: any = await conn.query('SELECT id FROM roles WHERE code = ? LIMIT 1', [app.role_track]);
      if (!roleRows?.length) throw new Error(`Role ${app.role_track} missing from roles table.`);
      const roleId = Number(roleRows[0].id);

      // Create PENDING (non-active) user - cannot log in or obtain tokens until /activate completes!
      const userPublicId = newPublicId();
      const [userRes]: any = await conn.execute(
        `INSERT INTO users (public_id, full_name, email, phone, password_hash, status, session_version)
         VALUES (?, ?, ?, ?, ?, 'PENDING', 1)`,
        [userPublicId, app.full_name, app.email, app.mobile_e164, unusableHash],
      );
      const userId = Number(userRes.insertId);

      await conn.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
      await conn.execute('INSERT INTO user_profiles (user_id) VALUES (?)', [userId]);

      if (app.role_track === 'AGENT') {
        await conn.execute(
          `INSERT INTO agents (user_id, agency_name, rera_number, verification_status)
           VALUES (?, ?, ?, 'VERIFIED')`,
          [userId, app.business_name || app.full_name, app.rera_number || null],
        );
      } else {
        await conn.execute(
          `INSERT INTO builders (user_id, company_name, rera_number, verification_status)
           VALUES (?, ?, ?, 'VERIFIED')`,
          [userId, app.business_name || app.full_name, app.rera_number || null],
        );
      }

      // Store hash-only single-use activation token
      await conn.execute(
        `INSERT INTO partner_activation_tokens (application_id, user_id, token_hash, expires_at, issued_by)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR), ?)`,
        [applicationId, userId, tokenHash, ttlHours, actor.id],
      );

      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'PROVISIONED',
                current_revision_no = ?,
                provisioned_user_id = ?,
                provisioned_by = ?,
                provisioned_at = NOW()
          WHERE id = ?`,
        [nextRev, userId, actor.id, applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'ADMIN', ?, 'KYC_APPROVED', 'PROVISIONED', 'Admin provisioned pending partner account and issued activation invite')`,
        [applicationId, nextRev, actor.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.provisioned', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'ADMIN', applicationId, JSON.stringify({ userId, roleTrack: app.role_track })],
      );

      inviteCtx = {
        userId,
        referenceCode: app.reference_code,
        roleTrack: app.role_track,
        fullName: app.full_name,
        email: app.email,
        emailHmac: app.email_hmac,
      };
    });

    // Build activation link from canonical trusted URL + URL fragment (#token=) so token never hits logs/referrers
    const activationUrl = `${this.getCanonicalWebUrl()}/activate#token=${rawActivationToken}`;
    const rendered = renderPartnerActivationInviteTemplate({
      applicantName: inviteCtx!.fullName,
      referenceCode: inviteCtx!.referenceCode,
      roleTrack: inviteCtx!.roleTrack,
      loginEmail: inviteCtx!.email,
      activationUrl,
      expiresHours: ttlHours,
      isResend: false,
      canonicalWebUrl: this.getCanonicalWebUrl(),
    });

    let invitationSent = false;
    let providerStatus = 'FAILED';
    if (this.transactionalEmail) {
      const outcome = await this.transactionalEmail.dispatchTrackedEmail({
        applicationId,
        idempotencyKey: `activation_invite:${applicationId}:${tokenHash.slice(0, 16)}`,
        priority: 'ESSENTIAL',
        recipientEmail: inviteCtx!.email,
        recipientHmac: inviteCtx!.emailHmac,
        rendered,
        tags: ['partner-onboarding', 'activation-invite'],
        allowScheduledRetry: false,
      });
      invitationSent = outcome.accepted;
      providerStatus = outcome.providerStatus;
    } else {
      const delivery = await this.emailProvider.send({
        to: inviteCtx!.email,
        subject: rendered.subject,
        htmlContent: rendered.htmlContent,
        textContent: rendered.textContent,
        templateCode: rendered.templateCode,
        tags: ['partner-onboarding', 'activation-invite'],
      });
      invitationSent = delivery.status === 'SENT';
      providerStatus = delivery.providerStatus ?? (invitationSent ? 'ACCEPTED' : 'FAILED');
      await this.db.execute(
        `INSERT INTO partner_notification_deliveries
           (application_id, template_code, channel, recipient_hmac, status, provider, provider_message_id, attempts, last_error, next_retry_at, sent_at)
         VALUES (?, ?, 'EMAIL', ?, ?, ?, ?, 1, ?, NULL, ?)`,
        [
          applicationId,
          rendered.templateCode,
          inviteCtx!.emailHmac,
          invitationSent ? 'SENT' : 'FAILED',
          delivery.provider,
          delivery.messageId ?? null,
          delivery.error ?? null,
          invitationSent ? new Date() : null,
        ],
      );
    }

    return {
      status: 'PROVISIONED',
      provisionedUserId: inviteCtx!.userId,
      invitationSent,
      providerStatus,
    };
  }

  async resendActivationInvite(applicationId: number, actor: AuthUser) {
    this.assertOpsSurfaceEnabled();
    const rawActivationToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.sha256(rawActivationToken);
    const ttlHours = this.getActivationTtlHours();
    let appCtx: any = null;

    await this.db.transaction(async (conn) => {
      const [rows]: any = await conn.query(
        'SELECT * FROM partner_applications WHERE id = ? FOR UPDATE',
        [applicationId],
      );
      if (!rows?.length) throw new NotFoundException('Application not found.');
      const app = rows[0];
      if (app.status !== 'PROVISIONED' || !app.provisioned_user_id) {
        throw new ConflictException('Activation invitation can only be resent for PROVISIONED applications.');
      }
      // Revoke all previous unused tokens
      await conn.execute(
        'UPDATE partner_activation_tokens SET revoked_at = NOW() WHERE application_id = ? AND used_at IS NULL AND revoked_at IS NULL',
        [applicationId],
      );
      await conn.execute(
        `INSERT INTO partner_activation_tokens (application_id, user_id, token_hash, expires_at, issued_by)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR), ?)`,
        [applicationId, app.provisioned_user_id, tokenHash, ttlHours, actor.id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.activation_resent', 'partner_application', ?, 'SUCCESS', ?)`,
        [actor.id, actor.roles?.[0] ?? 'ADMIN', applicationId, JSON.stringify({ userId: app.provisioned_user_id })],
      );
      appCtx = app;
    });

    const activationUrl = `${this.getCanonicalWebUrl()}/activate#token=${rawActivationToken}`;
    const rendered = renderPartnerActivationInviteTemplate({
      applicantName: appCtx.full_name,
      referenceCode: appCtx.reference_code,
      roleTrack: appCtx.role_track,
      loginEmail: appCtx.email,
      activationUrl,
      expiresHours: ttlHours,
      isResend: true,
      canonicalWebUrl: this.getCanonicalWebUrl(),
    });

    if (this.transactionalEmail) {
      await this.transactionalEmail.markSupersededActivationDeliveries(applicationId);
      const outcome = await this.transactionalEmail.dispatchTrackedEmail({
        applicationId,
        idempotencyKey: `activation_resend:${applicationId}:${tokenHash.slice(0, 16)}`,
        priority: 'ESSENTIAL',
        recipientEmail: appCtx.email,
        recipientHmac: appCtx.email_hmac ?? this.sha256(appCtx.email),
        rendered,
        tags: ['partner-onboarding', 'activation-resend'],
        allowScheduledRetry: false,
      });
      return {
        resent: true,
        invitationSent: outcome.accepted,
        providerStatus: outcome.providerStatus,
      };
    }

    const delivery = await this.emailProvider.send({
      to: appCtx.email,
      subject: rendered.subject,
      htmlContent: rendered.htmlContent,
      textContent: rendered.textContent,
      templateCode: rendered.templateCode,
    });

    return {
      resent: true,
      invitationSent: delivery.status === 'SENT',
      providerStatus: delivery.providerStatus ?? (delivery.status === 'SENT' ? 'ACCEPTED' : 'FAILED'),
    };
  }

  async inspectActivationToken(rawToken: string) {
    if (!rawToken || rawToken.length < 32) {
      throw new UnauthorizedException('Activation link is invalid or expired.');
    }
    const tokenHash = this.sha256(rawToken);
    const row = await this.db.one<any>(
      `SELECT t.id, t.expires_at, t.used_at, t.revoked_at,
              a.reference_code, a.role_track, a.full_name, a.email, a.status AS app_status
         FROM partner_activation_tokens t
         JOIN partner_applications a ON a.id = t.application_id
        WHERE t.token_hash = ?
        LIMIT 1`,
      [tokenHash],
    );
    if (
      !row ||
      row.used_at ||
      row.revoked_at ||
      row.app_status !== 'PROVISIONED' ||
      new Date(row.expires_at).getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Activation link is invalid, expired, or already used.');
    }
    return {
      valid: true,
      applicantName: row.full_name,
      referenceCode: row.reference_code,
      roleTrack: row.role_track,
      loginEmail: row.email,
      expiresAt: new Date(row.expires_at).toISOString(),
    };
  }

  async completeActivation(rawToken: string, password: string) {
    if (!rawToken || rawToken.length < 32) {
      throw new UnauthorizedException('Activation link is invalid or expired.');
    }
    if (!STRONG_PASSWORD_RE.test(password || '')) {
      throw new BadRequestException(
        'Password must be at least 12 characters and include uppercase, lowercase, a number, and a symbol.',
      );
    }

    const tokenHash = this.sha256(rawToken);
    const pepper = this.config.get<string>('auth.pepper') ?? '';
    const passwordHash = await hashPasswordWithPepper(password, pepper);

    let activatedEmail = '';

    await this.db.transaction(async (conn) => {
      const [tokRows]: any = await conn.query(
        `SELECT t.id, t.application_id, t.user_id, t.expires_at, t.used_at, t.revoked_at, t.issued_by
           FROM partner_activation_tokens t
          WHERE t.token_hash = ?
          FOR UPDATE`,
        [tokenHash],
      );
      if (!tokRows?.length) {
        throw new UnauthorizedException('Activation link is invalid or expired.');
      }
      const tok = tokRows[0];
      if (tok.used_at || tok.revoked_at || new Date(tok.expires_at).getTime() <= Date.now()) {
        throw new UnauthorizedException('Activation link is invalid, expired, or already used.');
      }

      const [appRows]: any = await conn.query(
        'SELECT id, status, role_track, email, mobile_verified_at, email_verified_at, current_revision_no FROM partner_applications WHERE id = ? FOR UPDATE',
        [tok.application_id],
      );
      if (!appRows?.length || appRows[0].status !== 'PROVISIONED') {
        throw new ConflictException('Application is not eligible for activation.');
      }
      const app = appRows[0];
      activatedEmail = app.email;

      // Re-verify all attached documents still have valid CLEAN scans matching current SHA-256
      const [actDocs]: any = await conn.query(
        `SELECT id, sha256, scanned_sha256, malware_scan_status
           FROM partner_application_documents
          WHERE application_id = ? AND status NOT IN ('REPLACED','DELETED')
          FOR UPDATE`,
        [app.id],
      );
      if (
        (actDocs ?? []).some(
          (d: any) =>
            d.malware_scan_status !== 'CLEAN' ||
            !d.scanned_sha256 ||
            d.scanned_sha256 !== d.sha256,
        )
      ) {
        throw new ConflictException(
          'Activation blocked: one or more attached KYC documents do not have a valid CLEAN antivirus scan.',
        );
      }

      // Atomically: consume token, activate user, enable partner grant, mark application ACTIVATED
      await conn.execute('UPDATE partner_activation_tokens SET used_at = NOW() WHERE id = ?', [tok.id]);
      await conn.execute(
        `UPDATE users
            SET password_hash = ?,
                password_changed_at = NOW(),
                session_version = session_version + 1,
                status = 'ACTIVE',
                email_verified_at = COALESCE(email_verified_at, ?),
                phone_verified_at = COALESCE(phone_verified_at, ?),
                failed_attempts = 0,
                locked_until = NULL
          WHERE id = ?`,
        [passwordHash, app.email_verified_at, app.mobile_verified_at, tok.user_id],
      );

      await conn.execute(
        `INSERT INTO partner_onboarding_grants (user_id, role_code, application_id, status, granted_by, notes)
         VALUES (?, ?, ?, 'ACTIVE', ?, 'Activated via governed KYC approval and single-use invitation')
         ON DUPLICATE KEY UPDATE status = 'ACTIVE', application_id = VALUES(application_id), revoked_at = NULL`,
        [tok.user_id, app.role_track, app.id, tok.issued_by],
      );

      const nextRev = Number(app.current_revision_no) + 1;
      await conn.execute(
        `UPDATE partner_applications
            SET status = 'ACTIVATED', current_revision_no = ?
          WHERE id = ?`,
        [nextRev, app.id],
      );
      await conn.execute(
        `INSERT INTO partner_application_revisions (application_id, revision_no, actor_type, actor_user_id, from_status, to_status, notes)
         VALUES (?, ?, 'APPLICANT', ?, 'PROVISIONED', 'ACTIVATED', 'Partner set password and completed activation')`,
        [app.id, nextRev, tok.user_id],
      );
      await conn.execute(
        `INSERT INTO audit_logs (actor_id, actor_role, action, object_type, object_id, result, metadata)
         VALUES (?, ?, 'partner_application.activated', 'partner_application', ?, 'SUCCESS', ?)`,
        [tok.user_id, app.role_track, app.id, JSON.stringify({ userId: tok.user_id })],
      );
    });

    return {
      activated: true,
      loginEmail: activatedEmail,
      redirectTo: '/login',
    };
  }
}
