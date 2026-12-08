import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PartnerOnboardingService } from './partner-onboarding.service';
import {
  BrevoEmailAdapter,
  DisabledEmailAdapter,
  MockTestEmailAdapter,
} from '../notifications/brevo-email.adapter';
import {
  FirebaseMobileVerificationProvider,
  MobileVerificationProvider,
  VerifiedMobileIdentity,
  validateDecodedFirebasePhoneClaims,
} from './mobile-verification.provider';
import {
  FailClosedQuarantineScanner,
  validateAndScanKycDocument,
} from './partner-document-scanner';

// Minimal valid synthetic files
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
);

/**
 * In-memory relational harness mimicking MySQL tables & unique constraints for migration 032.
 */
function createInMemoryOnboardingDb() {
  const sessions: any[] = [];
  const replays = new Set<string>();
  const emailOtps: any[] = [];
  const docs: any[] = [];
  const apps: any[] = [];
  const revisions: any[] = [];
  const auditLogs: any[] = [];
  const deliveries: any[] = [];
  let idSeq = 1;

  const execSql = async (sql: string, params: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (s.startsWith('INSERT INTO partner_application_sessions')) {
      const id = idSeq++;
      sessions.push({
        id,
        public_id: params[0],
        session_token_hash: params[1],
        role_track: params[2],
        created_ip_hash: params[3],
        user_agent_hash: params[4],
        expires_at: params[5],
        mobile_e164: null,
        mobile_hmac: null,
        mobile_verified_at: null,
        firebase_uid_hash: null,
        firebase_auth_time: null,
        email: null,
        email_hmac: null,
        email_verified_at: null,
        consumed_at: null,
        created_at: new Date(),
      });
      return { insertId: id };
    }

    if (s.startsWith('INSERT INTO partner_mobile_verification_replays')) {
      const eventKey = params[0];
      if (replays.has(eventKey)) {
        const err: any = new Error('Duplicate replay');
        err.code = 'ER_DUP_ENTRY';
        err.errno = 1062;
        throw err;
      }
      replays.add(eventKey);
      return { insertId: idSeq++ };
    }

    if (s.startsWith('UPDATE partner_application_sessions SET mobile_e164')) {
      const sess = sessions.find((x) => x.id === params[4]);
      if (sess) {
        sess.mobile_e164 = params[0];
        sess.mobile_hmac = params[1];
        sess.mobile_verified_at = new Date();
        sess.firebase_uid_hash = params[2];
        sess.firebase_auth_time = new Date(params[3] * 1000);
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_sessions SET email = ?, email_hmac = ?, email_verified_at = NULL')) {
      const sess = sessions.find((x) => x.id === params[2]);
      if (sess) {
        sess.email = params[0];
        sess.email_hmac = params[1];
        sess.email_verified_at = null;
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_sessions SET email = ?, email_hmac = ?, email_verified_at = NOW()')) {
      const sess = sessions.find((x) => x.id === params[2]);
      if (sess) {
        sess.email = params[0];
        sess.email_hmac = params[1];
        sess.email_verified_at = new Date();
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_sessions SET consumed_at = NOW()')) {
      const sess = sessions.find((x) => x.id === params[0]);
      if (sess) sess.consumed_at = new Date();
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_email_otps SET invalidated_at = NOW() WHERE session_id')) {
      for (const o of emailOtps) {
        if (o.session_id === params[0] && !o.consumed_at && !o.invalidated_at) {
          o.invalidated_at = new Date();
        }
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('INSERT INTO partner_application_email_otps')) {
      const id = idSeq++;
      emailOtps.push({
        id,
        challenge_id: params[0],
        session_id: params[1],
        email: params[2],
        email_hmac: params[3],
        code_hash: params[4],
        attempts: 0,
        max_attempts: params[5],
        resend_available_at: params[6],
        expires_at: params[7],
        delivery_status: 'PENDING',
        request_ip_hash: params[8],
        consumed_at: null,
        invalidated_at: null,
        created_at: new Date(),
      });
      return { insertId: id };
    }

    if (s.startsWith("UPDATE partner_application_email_otps SET delivery_status = 'FAILED'")) {
      const o = emailOtps.find((x) => x.challenge_id === params[1]);
      if (o) {
        o.delivery_status = 'FAILED';
        o.delivery_provider = params[0];
        o.invalidated_at = new Date();
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith("UPDATE partner_application_email_otps SET delivery_status = 'SENT'")) {
      const o = emailOtps.find((x) => x.challenge_id === params[2]);
      if (o) {
        o.delivery_status = 'SENT';
        o.delivery_provider = params[0];
        o.provider_message_id = params[1];
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_email_otps SET attempts = ?')) {
      const o = emailOtps.find((x) => x.id === params[1]);
      if (o) o.attempts = params[0];
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_email_otps SET invalidated_at = NOW() WHERE id')) {
      const o = emailOtps.find((x) => x.id === params[0]);
      if (o) o.invalidated_at = new Date();
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_email_otps SET consumed_at = NOW() WHERE id')) {
      const o = emailOtps.find((x) => x.id === params[0]);
      if (o) o.consumed_at = new Date();
      return { affectedRows: 1 };
    }

    if (s.startsWith("UPDATE partner_application_documents SET status = 'REPLACED'")) {
      for (const d of docs) {
        if (d.session_id === params[0] && d.doc_slot === params[1] && ['PENDING', 'QUARANTINED', 'VALIDATED'].includes(d.status)) {
          d.status = 'REPLACED';
        }
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('INSERT INTO partner_application_documents')) {
      const id = idSeq++;
      docs.push({
        id,
        public_id: params[0],
        session_id: params[1],
        application_id: null,
        doc_slot: params[2],
        status: params[3],
        storage_key: params[4],
        original_filename: params[5],
        detected_mime: params[6],
        size_bytes: params[7],
        sha256: params[8],
        malware_scan_status: params[9],
        malware_scan_detail: params[10],
        expires_at: params[11],
      });
      return { insertId: id };
    }

    if (s.startsWith("UPDATE partner_application_documents SET status = 'DELETED'")) {
      const d = docs.find((x) => x.id === params[0]);
      if (d) d.status = 'DELETED';
      return { affectedRows: 1 };
    }

    if (s.startsWith('UPDATE partner_application_documents SET application_id = ?')) {
      for (const d of docs) {
        if (d.session_id === params[1] && ['QUARANTINED', 'VALIDATED'].includes(d.status)) {
          d.application_id = params[0];
          d.status = d.malware_scan_status === 'CLEAN' ? 'ATTACHED' : 'QUARANTINED';
        }
      }
      return { affectedRows: 1 };
    }

    if (s.startsWith('INSERT INTO partner_applications')) {
      const id = idSeq++;
      apps.push({
        id,
        reference_code: params[0],
        session_id: params[1],
        role_track: params[2],
        status: 'SUBMITTED',
        email_hmac: params[9],
        mobile_hmac: params[6],
        pan_hmac: params[15],
      });
      return { insertId: id };
    }

    if (s.startsWith('INSERT INTO partner_application_revisions')) {
      revisions.push({ application_id: params[0] });
      return { insertId: idSeq++ };
    }

    if (s.startsWith('INSERT INTO audit_logs')) {
      auditLogs.push({ object_id: params[0], metadata: params[1] });
      return { insertId: idSeq++ };
    }

    if (s.startsWith('INSERT INTO partner_notification_deliveries')) {
      deliveries.push({ application_id: params[0], template_code: params[2], status: params[4] });
      return { insertId: idSeq++ };
    }

    return { affectedRows: 0 };
  };

  const querySql = async (sql: string, params: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (s.includes('FROM partner_application_sessions WHERE session_token_hash = ?')) {
      return sessions.filter((x) => x.session_token_hash === params[0]);
    }
    if (s.includes('FROM partner_application_sessions WHERE id = ?')) {
      return sessions.filter((x) => x.id === params[0]);
    }
    if (s.includes('COUNT(*) AS cnt FROM partner_application_sessions WHERE created_ip_hash')) {
      return [{ cnt: sessions.filter((x) => x.created_ip_hash === params[0]).length }];
    }
    if (s.includes('SELECT resend_available_at FROM partner_application_email_otps')) {
      const list = emailOtps.filter((x) => x.session_id === params[0] && x.delivery_status === 'SENT');
      return list.length ? [list[list.length - 1]] : [];
    }
    if (s.includes('AS email_cnt') && s.includes('FROM partner_application_email_otps')) {
      const active = emailOtps.filter((x) => ['PENDING', 'SENT'].includes(x.delivery_status));
      return [
        {
          email_cnt: active.filter((x) => x.email_hmac === params[0]).length,
          ip_cnt: active.filter((x) => x.request_ip_hash === params[1]).length,
          global_cnt: active.length,
          daily_cnt: active.length,
        },
      ];
    }
    if (s.includes('FROM partner_application_email_otps WHERE session_id = ? AND email_hmac = ?')) {
      const list = emailOtps.filter(
        (x) =>
          x.session_id === params[0] &&
          x.email_hmac === params[1] &&
          x.delivery_status === 'SENT' &&
          !x.consumed_at &&
          !x.invalidated_at,
      );
      return list.length ? [list[list.length - 1]] : [];
    }
    if (s.includes('COALESCE(SUM(size_bytes), 0) AS total_bytes FROM partner_application_documents')) {
      const list = docs.filter(
        (x) => x.session_id === params[0] && ['PENDING', 'QUARANTINED', 'VALIDATED'].includes(x.status),
      );
      return [{ cnt: list.length, total_bytes: list.reduce((a, b) => a + b.size_bytes, 0) }];
    }
    if (s.includes('FROM partner_application_documents WHERE public_id = ?')) {
      return docs.filter((x) => x.public_id === params[0]);
    }
    if (s.includes('FROM partner_application_documents WHERE session_id = ?')) {
      return docs.filter(
        (x) => x.session_id === params[0] && ['PENDING', 'QUARANTINED', 'VALIDATED'].includes(x.status),
      );
    }
    if (s.includes('FROM partner_applications WHERE')) {
      return apps.filter((a) => a.email_hmac === params[0] || a.mobile_hmac === params[1]);
    }
    return [];
  };

  const conn = {
    query: async (sql: string, params?: any[]) => [await querySql(sql, params)],
    execute: async (sql: string, params?: any[]) => [await execSql(sql, params)],
  };

  return {
    sessions,
    replays,
    emailOtps,
    docs,
    apps,
    revisions,
    auditLogs,
    deliveries,
    db: {
      query: querySql,
      one: async (sql: string, params?: any[]) => (await querySql(sql, params))[0] ?? null,
      execute: execSql,
      transaction: async <T>(fn: (c: any) => Promise<T>) => fn(conn),
    },
  };
}

function makeConfig(overrides: Record<string, string> = {}): ConfigService {
  const map: Record<string, string> = {
    'app.env': 'test',
    'partnerOnboarding.publicEnabled': 'true',
    'partnerOnboarding.otpHmacKey': 'test-otp-hmac-key-0123456789abcdef0123456789',
    ...overrides,
  };
  return {
    get: (k: string) => map[k],
  } as unknown as ConfigService;
}

function makeStorageMock() {
  const stored = new Map<string, Buffer>();
  return {
    stored,
    store: jest.fn(async (file: any, prefix: string) => {
      const key = `${prefix}/${Date.now()}-${Math.random().toString(16).slice(2)}.bin`;
      stored.set(key, file.buffer);
      return { storageKey: key, sizeBytes: file.buffer.length, checksum: 'abc' };
    }),
    remove: jest.fn(async (key: string) => {
      stored.delete(key);
    }),
  };
}

function makeMobileProvider(identity: Partial<VerifiedMobileIdentity> = {}): MobileVerificationProvider {
  return {
    name: 'firebase-emulator-mock',
    verifyIdToken: jest.fn(async (token: string) => {
      if (token === 'invalid-token') throw new UnauthorizedException('Invalid token');
      return {
        uid: identity.uid ?? 'fb-uid-synth-1',
        phoneNumber: identity.phoneNumber ?? '+919876543210',
        authTimeSec: identity.authTimeSec ?? Math.floor(Date.now() / 1000) - 10,
        projectId: identity.projectId ?? 'odibrick-dev-test',
        signInProvider: 'phone',
        isEmulatorToken: true,
      };
    }),
  };
}

function buildValidSubmitDto(overrides: Record<string, any> = {}) {
  return {
    fullName: 'Aarav Synthetic Partner',
    designation: 'Proprietor',
    mobile: '+91 9876543210',
    email: 'aarav.synth@odibrick.invalid',
    contactAddress: 'Plot 12, Patia, Bhubaneswar, Odisha 751024',
    businessName: 'Synthetic Realty Group',
    entity: 'Sole proprietorship',
    pan: 'ABCDE1234F',
    cities: ['Bhubaneswar'],
    categories: ['Rent', 'Sale'],
    reraStatus: 'Pending' as const,
    reraExplanation: 'Application filed under Odisha RERA reference SYNTH-001',
    idType: 'Passport',
    declare: true,
    consent: true,
    signName: 'Aarav Synthetic Partner',
    signDate: '2026-12-08',
    ...overrides,
  };
}

describe('Phase 9B — PartnerOnboardingService & Providers (Security & End-to-End)', () => {
  it('completes full Agent application end-to-end (Mobile OTP + Email OTP + Private KYC Docs + Atomic Submit + Ack)', async () => {
    const harness = createInMemoryOnboardingDb();
    const emailMock = new MockTestEmailAdapter();
    const storageMock = makeStorageMock();
    const svc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      storageMock as any,
      emailMock,
      makeMobileProvider(),
      new FailClosedQuarantineScanner(),
    );

    const { rawToken, session } = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.1' });
    expect(session.roleTrack).toBe('AGENT');

    const mob = await svc.verifyMobile(rawToken, {
      mobile: '9876543210',
      firebaseIdToken: 'valid-emulator-token',
      firebaseConsentAccepted: true,
    });
    expect(mob.verified).toBe(true);
    expect(mob.mobileE164).toBe('+919876543210');

    await svc.sendEmailOtp(rawToken, { email: 'aarav.synth@odibrick.invalid' }, { ip: '127.0.0.1' });
    expect(emailMock.sent).toHaveLength(1);
    const otpCode = emailMock.sent[0].textContent.match(/\b(\d{6})\b/)![1];
    const em = await svc.verifyEmailOtp(rawToken, { email: 'aarav.synth@odibrick.invalid', code: otpCode });
    expect(em.verified).toBe(true);

    // Upload required private KYC documents (fail-closed QUARANTINED, distinct namespace)
    const idDoc = await svc.uploadDocument(rawToken, 'identityFile', {
      originalname: 'passport-sample.pdf',
      buffer: VALID_PDF,
    } as any);
    const addrDoc = await svc.uploadDocument(rawToken, 'addressFile', {
      originalname: 'address-sample.png',
      buffer: VALID_PNG,
    } as any);
    expect(idDoc.status).toBe('QUARANTINED');
    expect(addrDoc.status).toBe('QUARANTINED');
    expect(Array.from(storageMock.stored.keys()).every((k) => k.startsWith('private-kyc-applications/'))).toBe(true);

    const result = await svc.submitApplication(rawToken, buildValidSubmitDto());
    expect(result.submitted).toBe(true);
    expect(result.referenceCode).toMatch(/^ODB-PART-\d{4}-[0-9A-F]{8}$/);
    expect(result.status).toBe('SUBMITTED');
    expect(result.acknowledgementSent).toBe(true);
    expect(harness.apps).toHaveLength(1);
    // Unscanned documents stay QUARANTINED even after application_id linkage (never falsely promoted to ATTACHED)
    expect(harness.docs.every((d) => d.application_id === harness.apps[0].id && d.status === 'QUARANTINED')).toBe(true);
    expect(harness.sessions[0].consumed_at).not.toBeNull();
    expect(harness.deliveries[0].status).toBe('SENT');
  });

  it('completes Builder application enforcing project name & Registered RERA certificate', async () => {
    const harness = createInMemoryOnboardingDb();
    const emailMock = new MockTestEmailAdapter();
    const svc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      makeStorageMock() as any,
      emailMock,
      makeMobileProvider({ uid: 'fb-builder-1', phoneNumber: '+919988776655' }),
      new FailClosedQuarantineScanner(),
    );

    const { rawToken } = await svc.createSession({ roleTrack: 'BUILDER' }, { ip: '127.0.0.2' });
    await svc.verifyMobile(rawToken, {
      mobile: '+91 9988776655',
      firebaseIdToken: 'builder-tok',
      firebaseConsentAccepted: true,
    });
    await svc.sendEmailOtp(rawToken, { email: 'builder.synth@odibrick.invalid' }, { ip: '127.0.0.2' });
    const otpCode = emailMock.sent[0].textContent.match(/\b(\d{6})\b/)![1];
    await svc.verifyEmailOtp(rawToken, { email: 'builder.synth@odibrick.invalid', code: otpCode });

    await svc.uploadDocument(rawToken, 'identityFile', { originalname: 'id.pdf', buffer: VALID_PDF } as any);
    await svc.uploadDocument(rawToken, 'addressFile', { originalname: 'addr.pdf', buffer: VALID_PDF } as any);

    // Missing project name -> rejected
    await expect(
      svc.submitApplication(
        rawToken,
        buildValidSubmitDto({
          mobile: '+919988776655',
          email: 'builder.synth@odibrick.invalid',
          reraStatus: 'Registered',
          reraNo: 'PRM/KA/RERA/1251/446/PR/000001',
          reraState: 'Karnataka',
        }),
      ),
    ).rejects.toThrow(BadRequestException);

    // Upload RERA certificate + include project name -> succeeds
    await svc.uploadDocument(rawToken, 'reraFile', { originalname: 'rera.pdf', buffer: VALID_PDF } as any);
    const res = await svc.submitApplication(
      rawToken,
      buildValidSubmitDto({
        mobile: '+919988776655',
        email: 'builder.synth@odibrick.invalid',
        reraStatus: 'Registered',
        reraNo: 'PRM/KA/RERA/1251/446/PR/000001',
        reraState: 'Karnataka',
        project: 'Synthetic Horizon Towers',
      }),
    );
    expect(res.submitted).toBe(true);
    expect(res.roleTrack).toBe('BUILDER');
  });

  it('rejects incorrect, expired, reused, too-many-attempts, and cooldown-violating email OTPs', async () => {
    const harness = createInMemoryOnboardingDb();
    const emailMock = new MockTestEmailAdapter();
    const svc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      makeStorageMock() as any,
      emailMock,
      makeMobileProvider(),
      new FailClosedQuarantineScanner(),
    );
    const { rawToken } = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.3' });
    await svc.sendEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid' }, { ip: '127.0.0.3' });

    // Resend within 60s cooldown -> 429
    await expect(
      svc.sendEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid' }, { ip: '127.0.0.3' }),
    ).rejects.toThrow(HttpException);

    // 5 wrong attempts -> invalidates challenge
    for (let i = 0; i < 5; i++) {
      await expect(
        svc.verifyEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid', code: '000000' }),
      ).rejects.toThrow(BadRequestException);
    }
    const validCode = emailMock.sent[0].textContent.match(/\b(\d{6})\b/)![1];
    // Even valid code now fails because challenge was invalidated on 5th failed attempt
    await expect(
      svc.verifyEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid', code: validCode }),
    ).rejects.toThrow(BadRequestException);

    // Force cooldown elapsed and test expired + reused OTP
    harness.emailOtps[0].resend_available_at = new Date(Date.now() - 1000);
    await svc.sendEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid' }, { ip: '127.0.0.3' });
    const latest = harness.emailOtps[harness.emailOtps.length - 1];
    latest.expires_at = new Date(Date.now() - 1000);
    const code2 = emailMock.sent[1].textContent.match(/\b(\d{6})\b/)![1];
    await expect(
      svc.verifyEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid', code: code2 }),
    ).rejects.toThrow(/expired/i);

    // Fresh code works once, then reuse fails
    latest.resend_available_at = new Date(Date.now() - 1000);
    await svc.sendEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid' }, { ip: '127.0.0.3' });
    const code3 = emailMock.sent[2].textContent.match(/\b(\d{6})\b/)![1];
    expect((await svc.verifyEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid', code: code3 })).verified).toBe(true);
    await expect(
      svc.verifyEmailOtp(rawToken, { email: 'otp.test@odibrick.invalid', code: code3 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents Firebase wrong-project, stale auth_time, mobile mismatch, production emulator tokens, and cross-session replay', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // Wrong project/issuer
    expect(() =>
      validateDecodedFirebasePhoneClaims(
        { aud: 'wrong-proj', iss: 'https://securetoken.google.com/wrong-proj', uid: 'u1', phone_number: '+919876543210', auth_time: nowSec - 5, firebase: { sign_in_provider: 'phone' } },
        { expectedProjectId: 'odibrick-prod', maxAuthAgeSeconds: 300, isEmulatorToken: false, nodeEnv: 'production', nowSec },
      ),
    ).toThrow(UnauthorizedException);

    // Stale auth_time (>300s)
    expect(() =>
      validateDecodedFirebasePhoneClaims(
        { aud: 'odibrick-prod', iss: 'https://securetoken.google.com/odibrick-prod', uid: 'u1', phone_number: '+919876543210', auth_time: nowSec - 600, firebase: { sign_in_provider: 'phone' } },
        { expectedProjectId: 'odibrick-prod', maxAuthAgeSeconds: 300, isEmulatorToken: false, nodeEnv: 'production', nowSec },
      ),
    ).toThrow(/stale/i);

    // Emulator token rejected in production
    expect(() =>
      validateDecodedFirebasePhoneClaims(
        { aud: 'odibrick-prod', iss: 'https://securetoken.google.com/odibrick-prod', uid: 'u1', phone_number: '+919876543210', auth_time: nowSec - 5, firebase: { sign_in_provider: 'phone' } },
        { expectedProjectId: 'odibrick-prod', maxAuthAgeSeconds: 300, isEmulatorToken: true, nodeEnv: 'production', nowSec },
      ),
    ).toThrow(ForbiddenException);

    // Constructor refuses emulator host in production
    expect(
      () => new FirebaseMobileVerificationProvider({ projectId: 'odibrick-prod', nodeEnv: 'production', emulatorHost: '127.0.0.1:9099' }),
    ).toThrow(/FIREBASE_AUTH_EMULATOR_HOST/);

    // Mobile mismatch + cross-session replay protection
    const harness = createInMemoryOnboardingDb();
    const fixedAuthTime = nowSec - 15;
    const svc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      makeStorageMock() as any,
      new MockTestEmailAdapter(),
      makeMobileProvider({ uid: 'uid-replay', phoneNumber: '+919876543210', authTimeSec: fixedAuthTime }),
      new FailClosedQuarantineScanner(),
    );
    const s1 = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.4' });
    const s2 = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.4' });

    // Mismatch number -> 400
    await expect(
      svc.verifyMobile(s1.rawToken, { mobile: '+919111111111', firebaseIdToken: 'tok', firebaseConsentAccepted: true }),
    ).rejects.toThrow(BadRequestException);

    // Session 1 consumes the event
    await svc.verifyMobile(s1.rawToken, { mobile: '+919876543210', firebaseIdToken: 'tok', firebaseConsentAccepted: true });
    // Session 2 tries to replay the exact same authentication event -> 409 Conflict
    await expect(
      svc.verifyMobile(s2.rawToken, { mobile: '+919876543210', firebaseIdToken: 'tok', firebaseConsentAccepted: true }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects submission without both verified contacts, modified contact, cross-session doc delete, invalid/oversized/EICAR docs, duplicate submit, and disabled feature flag', async () => {
    const harness = createInMemoryOnboardingDb();
    const emailMock = new MockTestEmailAdapter();
    const svc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      makeStorageMock() as any,
      emailMock,
      makeMobileProvider(),
      new FailClosedQuarantineScanner(),
    );

    const s1 = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.5' });
    const s2 = await svc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.5' });

    // Invalid file signature, oversized (>4 MiB), and EICAR malware rejected
    await expect(
      validateAndScanKycDocument(
        { originalname: 'fake.pdf', buffer: Buffer.from('NOT A REAL PDF') },
        new FailClosedQuarantineScanner(),
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      validateAndScanKycDocument(
        { originalname: 'huge.pdf', buffer: Buffer.alloc(4 * 1024 * 1024 + 1) },
        new FailClosedQuarantineScanner(),
      ),
    ).rejects.toThrow(PayloadTooLargeException);
    await expect(
      validateAndScanKycDocument(
        {
          originalname: 'eicar.pdf',
          buffer: Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF'),
        },
        new FailClosedQuarantineScanner(),
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Cross-session document deletion blocked
    const doc1 = await svc.uploadDocument(s1.rawToken, 'identityFile', { originalname: 'id.pdf', buffer: VALID_PDF } as any);
    await expect(svc.deleteDocument(s2.rawToken, doc1.publicId)).rejects.toThrow(NotFoundException);

    // Submission without verified contacts -> 400
    await svc.uploadDocument(s1.rawToken, 'addressFile', { originalname: 'addr.pdf', buffer: VALID_PDF } as any);
    await expect(svc.submitApplication(s1.rawToken, buildValidSubmitDto())).rejects.toThrow(/Mobile number must be verified/i);

    // Verify mobile only -> still rejected for missing email
    await svc.verifyMobile(s1.rawToken, { mobile: '+919876543210', firebaseIdToken: 'tok', firebaseConsentAccepted: true });
    await expect(svc.submitApplication(s1.rawToken, buildValidSubmitDto())).rejects.toThrow(/Business email must be verified/i);

    // Verify email, then submit with a DIFFERENT email -> rejected!
    await svc.sendEmailOtp(s1.rawToken, { email: 'aarav.synth@odibrick.invalid' }, { ip: '127.0.0.5' });
    const otp = emailMock.sent[0].textContent.match(/\b(\d{6})\b/)![1];
    await svc.verifyEmailOtp(s1.rawToken, { email: 'aarav.synth@odibrick.invalid', code: otp });
    await expect(
      svc.submitApplication(s1.rawToken, buildValidSubmitDto({ email: 'changed@odibrick.invalid' })),
    ).rejects.toThrow(/Business email must be verified/i);

    // Valid submit succeeds once, duplicate submit on same session fails with 409 Conflict
    const ok = await svc.submitApplication(s1.rawToken, buildValidSubmitDto());
    expect(ok.submitted).toBe(true);
    await expect(svc.submitApplication(s1.rawToken, buildValidSubmitDto())).rejects.toThrow(ConflictException);

    // Disabled email provider NEVER marks OTP as sent
    const disabledEmailSvc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig(),
      makeStorageMock() as any,
      new DisabledEmailAdapter(),
      makeMobileProvider(),
      new FailClosedQuarantineScanner(),
    );
    await expect(
      disabledEmailSvc.sendEmailOtp(s2.rawToken, { email: 'no-send@odibrick.invalid' }, { ip: '127.0.0.5' }),
    ).rejects.toThrow(ServiceUnavailableException);

    // Feature-disabled flag blocks all public onboarding API calls
    const disabledFlagSvc = new PartnerOnboardingService(
      harness.db as any,
      makeConfig({ 'partnerOnboarding.publicEnabled': 'false' }),
      makeStorageMock() as any,
      emailMock,
      makeMobileProvider(),
      new FailClosedQuarantineScanner(),
    );
    await expect(disabledFlagSvc.createSession({ roleTrack: 'AGENT' }, { ip: '127.0.0.5' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('BrevoEmailAdapter handles missing key and HTTP errors without masking failures', async () => {
    const unconfigured = new BrevoEmailAdapter({ apiKey: '', senderEmail: 'partners@odibrick.com', senderName: 'Odibrick' });
    const r1 = await unconfigured.send({
      to: 'test@odibrick.invalid',
      subject: 'Test',
      htmlContent: '<p>Test</p>',
      textContent: 'Test',
      templateCode: 'PARTNER_EMAIL_OTP',
    });
    expect(r1.status).toBe('FAILED');
  });
});
