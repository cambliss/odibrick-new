import * as http from 'http';
import { ConfigService } from '@nestjs/config';
import {
  BrevoEmailAdapter,
  DisabledEmailAdapter,
  MockTestEmailAdapter,
} from '../notifications/brevo-email.adapter';
import {
  assertTrustedCanonicalUrl,
  renderPartnerActivationInviteTemplate,
  renderPartnerApplicationSubmittedTemplate,
  renderPartnerEmailOtpTemplate,
  renderPartnerKycDecisionTemplate,
  renderPartnerMoreInfoRequiredTemplate,
} from '../notifications/partner-email-templates';
import { PartnerTransactionalEmailService } from './partner-transactional-email.service';

function makeConfig(overrides: Record<string, any> = {}): ConfigService {
  const store: Record<string, any> = {
    'partnerOnboarding.transactionalEmailDailyBudget': 5,
    'partnerOnboarding.transactionalEmailEssentialReserve': 2,
    'partnerOnboarding.canonicalWebUrl': 'https://odibrick.com',
    'partnerOnboarding.partnerSupportEmail': 'partners@odibrick.com',
    ...overrides,
  };
  return { get: jest.fn((k: string) => store[k]) } as unknown as ConfigService;
}

function makeDeliveryDb() {
  const rows: any[] = [];
  let nextId = 1;

  const execSql = async (sql: string, params: any[] = []): Promise<any> => {
    const norm = sql.replace(/\s+/g, ' ').trim();
    if (norm.startsWith('SELECT COALESCE(SUM(')) {
      const cnt = rows
        .filter(
          (r) =>
            r.channel === 'EMAIL' &&
            (['PENDING', 'ACCEPTED', 'TIMED_OUT_UNCERTAIN'].includes(r.provider_status) ||
              (r.provider_status === 'FAILED' && Number(r.attempts ?? 0) > 0)),
        )
        .reduce((sum, r) => sum + (Number(r.attempts ?? 0) > 0 ? Number(r.attempts) : 1), 0);
      return [{ cnt }];
    }
    if (norm.startsWith('INSERT IGNORE INTO partner_notification_deliveries')) {
      const exists = rows.find((r) => r.idempotency_key === params[2]);
      if (!exists) {
        rows.push({
          id: nextId++,
          application_id: params[0],
          session_id: params[1],
          idempotency_key: params[2],
          template_code: params[3],
          channel: 'EMAIL',
          priority: params[4],
          recipient_hmac: params[5],
          status: 'FAILED',
          provider_status: 'BUDGET_EXCEEDED',
          provider: params[6],
          attempts: 0,
          retryable: 0,
          max_attempts: 1,
          last_error: params[7],
          payload_summary_json: params[8],
        });
      }
      return { insertId: nextId - 1 };
    }
    if (norm.startsWith('INSERT INTO partner_notification_deliveries')) {
      if (params[2] && rows.some((r) => r.idempotency_key === params[2])) {
        const err: any = new Error('Duplicate entry');
        err.code = 'ER_DUP_ENTRY';
        err.errno = 1062;
        throw err;
      }
      const id = nextId++;
      rows.push({
        id,
        application_id: params[0],
        session_id: params[1],
        idempotency_key: params[2],
        template_code: params[3],
        channel: 'EMAIL',
        priority: params[4],
        recipient_hmac: params[5],
        status: 'PENDING',
        provider_status: 'PENDING',
        provider: params[6],
        attempts: 1,
        retryable: params[7],
        max_attempts: params[8],
        payload_summary_json: params[9],
        provider_message_id: null,
        http_status: null,
        last_error: null,
        next_retry_at: null,
        sent_at: null,
      });
      return { insertId: id };
    }
    if (norm.startsWith('SELECT id, provider_status, provider, provider_message_id')) {
      return rows.filter((r) => r.idempotency_key === params[0]);
    }
    if (norm.startsWith('UPDATE partner_notification_deliveries SET status = ?, provider_status = ?')) {
      const r = rows.find((x) => x.id === Number(params[10]));
      if (r) {
        r.status = params[0];
        r.provider_status = params[1];
        r.provider = params[2];
        r.provider_message_id = params[3];
        r.http_status = params[4];
        r.attempts = params[5];
        r.retryable = params[6];
        r.last_error = params[7];
        r.next_retry_at = params[8];
        r.sent_at = params[9];
      }
      return [];
    }
    if (norm.startsWith("UPDATE partner_notification_deliveries SET provider_status = 'SUPERSEDED'")) {
      rows.forEach((r) => {
        if (
          r.application_id === Number(params[0]) &&
          ['PARTNER_ACTIVATION_INVITE', 'PARTNER_ACTIVATION_EXPIRED_RESEND'].includes(r.template_code) &&
          ['PENDING', 'FAILED', 'TIMED_OUT_UNCERTAIN', 'BUDGET_EXCEEDED'].includes(r.provider_status)
        ) {
          r.provider_status = 'SUPERSEDED';
          r.status = 'FAILED';
          r.retryable = 0;
          r.next_retry_at = null;
        }
      });
      return [];
    }
    return [];
  };

  return {
    rows,
    one: async (sql: string, params?: any[]) => {
      const r = await execSql(sql, params);
      return Array.isArray(r) ? (r[0] ?? null) : null;
    },
    query: async (sql: string, params?: any[]) => execSql(sql, params),
    execute: async (sql: string, params?: any[]) => execSql(sql, params),
  };
}

describe('Phase 9D.2 — Brevo Adapter, Templates, Budget & Delivery Tracking', () => {
  let stubServer: http.Server;
  let stubPort: number;
  let stubBehavior: (req: http.IncomingMessage, body: any, callNo: number, res: http.ServerResponse) => void;
  let stubCalls = 0;

  beforeAll(async () => {
    stubServer = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        stubCalls += 1;
        let parsed: any = {};
        try { parsed = JSON.parse(raw); } catch {}
        stubBehavior(req, parsed, stubCalls, res);
      });
    });
    await new Promise<void>((resolve) => {
      stubServer.listen(0, '127.0.0.1', () => {
        const addr: any = stubServer.address();
        stubPort = addr.port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  });

  beforeEach(() => {
    stubCalls = 0;
  });

  it('BrevoEmailAdapter validates config, handles 201 ACCEPTED, retries 429/503, does not retry 401 or uncertain timeout', async () => {
    // 1. Misconfigured adapter fails closed
    const badKey = new BrevoEmailAdapter({
      apiKey: 'short',
      senderEmail: 'partners@odibrick.com',
      senderName: 'Odibrick Partner Onboarding',
    });
    const badRes = await badKey.send({
      to: 'applicant@example.com',
      subject: 'Test',
      htmlContent: '<p>Hi</p>',
      textContent: 'Hi',
      templateCode: 'PARTNER_EMAIL_OTP',
    });
    expect(badRes.status).toBe('FAILED');
    expect(badRes.providerStatus).toBe('FAILED');
    expect(badRes.retryable).toBe(false);

    // 2. Real HTTP stub: 201 ACCEPTED with messageId
    stubBehavior = (req, body, _callNo, res) => {
      expect(req.headers['api-key']).toBe('xkeysib-stub-test-key-0123456789abcdef');
      expect(body.sender.email).toBe('partners@odibrick.com');
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messageId: '<20261208.brevo-stub@odibrick.com>' }));
    };
    const adapter = new BrevoEmailAdapter({
      apiKey: 'xkeysib-stub-test-key-0123456789abcdef',
      senderEmail: 'partners@odibrick.com',
      senderName: 'Odibrick Partner Onboarding',
      apiBaseUrl: `http://127.0.0.1:${stubPort}`,
      timeoutMs: 1_500,
      maxRetries: 2,
      retryBaseDelayMs: 50,
    });
    const ok = await adapter.send({
      to: 'partner@example.com',
      subject: 'Verification',
      htmlContent: '<p>Hello</p>',
      textContent: 'Hello',
      templateCode: 'PARTNER_EMAIL_OTP',
    });
    expect(ok.status).toBe('SENT');
    expect(ok.providerStatus).toBe('ACCEPTED');
    expect(ok.messageId).toBe('<20261208.brevo-stub@odibrick.com>');
    expect(stubCalls).toBe(1);

    // 3. HTTP 429 rate limit -> bounded retry succeeds on attempt 2
    stubCalls = 0;
    stubBehavior = (_req, _body, callNo, res) => {
      if (callNo === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Too many requests' }));
        return;
      }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messageId: '<retry-ok@odibrick.com>' }));
    };
    const retryOk = await adapter.send({
      to: 'partner@example.com',
      subject: 'Retry test',
      htmlContent: '<p>Hi</p>',
      textContent: 'Hi',
      templateCode: 'PARTNER_KYC_APPROVED',
    });
    expect(retryOk.status).toBe('SENT');
    expect(retryOk.providerStatus).toBe('ACCEPTED');
    expect(retryOk.attempts).toBe(2);

    // 3b. allowRetries=false (OTP/token emails) MUST NEVER trigger adapter-level retries even on HTTP 429
    stubCalls = 0;
    stubBehavior = (_req, _body, _callNo, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Rate limited' }));
    };
    const noRetryOtp = await adapter.send({
      to: 'partner@example.com',
      subject: 'OTP no-retry test',
      htmlContent: '<p>123456</p>',
      textContent: '123456',
      templateCode: 'PARTNER_EMAIL_OTP',
      allowRetries: false,
    });
    expect(noRetryOtp.status).toBe('FAILED');
    expect(stubCalls).toBe(1);

    // 4. HTTP 401 auth error -> non-retryable, single attempt, never leaks API key
    stubCalls = 0;
    stubBehavior = (_req, _body, _callNo, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Invalid key xkeysib-secret' }));
    };
    const authFail = await adapter.send({
      to: 'partner@example.com',
      subject: 'Auth fail',
      htmlContent: '<p>Hi</p>',
      textContent: 'Hi',
      templateCode: 'PARTNER_KYC_APPROVED',
    });
    expect(authFail.status).toBe('FAILED');
    expect(authFail.retryable).toBe(false);
    expect(stubCalls).toBe(1);
    expect(authFail.error).not.toContain('xkeysib-');

    // 5. Timeout -> TIMED_OUT_UNCERTAIN with ZERO blind retries
    stubCalls = 0;
    stubBehavior = (_req, _body, _callNo, res) => {
      const t = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(201);
          res.end('{}');
        }
      }, 2_200);
      t.unref();
    };
    const fastTimeoutAdapter = new BrevoEmailAdapter({
      apiKey: 'xkeysib-stub-test-key-0123456789abcdef',
      senderEmail: 'partners@odibrick.com',
      senderName: 'Odibrick Partner Onboarding',
      apiBaseUrl: `http://127.0.0.1:${stubPort}`,
      timeoutMs: 1_000,
      maxRetries: 2,
      retryBaseDelayMs: 50,
    });
    const timedOut = await fastTimeoutAdapter.send({
      to: 'partner@example.com',
      subject: 'Timeout test',
      htmlContent: '<p>Hi</p>',
      textContent: 'Hi',
      templateCode: 'PARTNER_ACTIVATION_INVITE',
    });
    expect(timedOut.status).toBe('FAILED');
    expect(timedOut.providerStatus).toBe('TIMED_OUT_UNCERTAIN');
    expect(timedOut.retryable).toBe(false);
    expect(stubCalls).toBe(1);
  });

  it('DisabledEmailAdapter fails closed with SKIPPED_DISABLED', async () => {
    const disabled = new DisabledEmailAdapter();
    const res = await disabled.send({
      to: 'partner@example.com',
      subject: 'Test',
      htmlContent: '<p>Test</p>',
      textContent: 'Test',
      templateCode: 'PARTNER_EMAIL_OTP',
    });
    expect(res.status).toBe('FAILED');
    expect(res.providerStatus).toBe('SKIPPED_DISABLED');
  });

  it('All 7 official Odibrick templates render responsive HTML + plain text, escape XSS, and reject untrusted URLs', () => {
    const xssName = '<script>alert("xss")</script> & Partners';
    const otp = renderPartnerEmailOtpTemplate({ otpCode: '654321', expiresMinutes: 5, roleTrack: 'AGENT' });
    const sub = renderPartnerApplicationSubmittedTemplate({ applicantName: xssName, referenceCode: 'ODB-AGT-001', roleTrack: 'AGENT' });
    const more = renderPartnerMoreInfoRequiredTemplate({
      applicantName: xssName,
      referenceCode: 'ODB-AGT-001',
      summary: 'Clarify <img src=x onerror=alert(1)>',
      correctionUrl: 'https://odibrick.com/partners/apply/correction#token=abc123',
    });
    const app = renderPartnerKycDecisionTemplate({ applicantName: xssName, referenceCode: 'ODB-AGT-001', decision: 'APPROVED' });
    const rej = renderPartnerKycDecisionTemplate({ applicantName: xssName, referenceCode: 'ODB-AGT-001', decision: 'REJECTED', reason: 'Incomplete RERA' });
    const inv = renderPartnerActivationInviteTemplate({
      applicantName: xssName,
      referenceCode: 'ODB-AGT-001',
      roleTrack: 'BUILDER',
      loginEmail: 'builder@example.com',
      activationUrl: 'https://odibrick.com/activate#token=tok_xyz',
      expiresHours: 48,
      isResend: false,
    });
    const res = renderPartnerActivationInviteTemplate({
      applicantName: xssName,
      referenceCode: 'ODB-AGT-001',
      roleTrack: 'BUILDER',
      loginEmail: 'builder@example.com',
      activationUrl: 'https://odibrick.com/activate#token=tok_xyz2',
      expiresHours: 48,
      isResend: true,
    });

    const all = [otp, sub, more, app, rej, inv, res];
    expect(all.map((t) => t.templateCode)).toEqual([
      'PARTNER_EMAIL_OTP',
      'PARTNER_APP_SUBMITTED',
      'PARTNER_MORE_INFO_REQUIRED',
      'PARTNER_KYC_APPROVED',
      'PARTNER_KYC_REJECTED',
      'PARTNER_ACTIVATION_INVITE',
      'PARTNER_ACTIVATION_EXPIRED_RESEND',
    ]);

    for (const tpl of all) {
      expect(tpl.htmlContent).toContain('#133D31'); // Forest green
      expect(tpl.htmlContent).toContain('#F7F5F0'); // Ivory
      expect(tpl.htmlContent).toContain('odibrick-monogram.png');
      expect(tpl.htmlContent).not.toContain('<script>');
      expect(tpl.textContent.length).toBeGreaterThan(40);
    }
    expect(sub.htmlContent).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(() => assertTrustedCanonicalUrl('javascript:alert(1)')).toThrow(/Untrusted URL/i);
  });

  it('PartnerTransactionalEmailService enforces daily budget reserve, idempotency, non-retryable tokens, and superseded invites', async () => {
    const db = makeDeliveryDb();
    const mock = new MockTestEmailAdapter();
    // Budget=5, Essential Reserve=2 -> Standard cap=3, Essential cap=5
    const svc = new PartnerTransactionalEmailService(db as any, makeConfig(), mock);

    const otpTpl = renderPartnerEmailOtpTemplate({ otpCode: '112233', expiresMinutes: 5, roleTrack: 'AGENT' });
    // Send 3 STANDARD OTPs (fills standard cap of 3)
    for (let i = 1; i <= 3; i++) {
      const r = await svc.dispatchTrackedEmail({
        sessionId: i,
        idempotencyKey: `otp:${i}`,
        priority: 'STANDARD',
        recipientEmail: `a${i}@example.com`,
        recipientHmac: `hmac-${i}`,
        rendered: otpTpl,
        allowScheduledRetry: true, // Service must force retryable=0 for PARTNER_EMAIL_OTP!
      });
      expect(r.accepted).toBe(true);
    }
    expect(db.rows[0].retryable).toBe(0);
    expect(db.rows[0].payload_summary_json).toBeNull();

    // 4th STANDARD OTP is blocked by budget (preserving 2 essential reserve slots!)
    const blockedStd = await svc.dispatchTrackedEmail({
      sessionId: 4,
      idempotencyKey: 'otp:4',
      priority: 'STANDARD',
      recipientEmail: 'a4@example.com',
      recipientHmac: 'hmac-4',
      rendered: otpTpl,
      allowScheduledRetry: false,
    });
    expect(blockedStd.accepted).toBe(false);
    expect(blockedStd.providerStatus).toBe('BUDGET_EXCEEDED');

    // Duplicate idempotencyKey does NOT send a second email
    const dup = await svc.dispatchTrackedEmail({
      sessionId: 1,
      idempotencyKey: 'otp:1',
      priority: 'ESSENTIAL',
      recipientEmail: 'a1@example.com',
      recipientHmac: 'hmac-1',
      rendered: otpTpl,
      allowScheduledRetry: false,
    });
    expect(dup.duplicate).toBe(true);
    expect(mock.sent).toHaveLength(3);

    // ESSENTIAL activation invite STILL succeeds using reserved capacity (4th & 5th sends)
    const invTpl = renderPartnerActivationInviteTemplate({
      applicantName: 'Approved Partner',
      referenceCode: 'ODB-AGT-99',
      roleTrack: 'AGENT',
      loginEmail: 'partner@example.com',
      activationUrl: 'https://odibrick.com/activate#token=secret_tok_1',
      expiresHours: 48,
    });
    mock.failNextWith = 'Temporary provider outage';
    const failedInv = await svc.dispatchTrackedEmail({
      applicationId: 99,
      idempotencyKey: 'inv:99:1',
      priority: 'ESSENTIAL',
      recipientEmail: 'partner@example.com',
      recipientHmac: 'hmac-99',
      rendered: invTpl,
      allowScheduledRetry: true, // Service must force retryable=0 for token-bearing invite!
    });
    expect(failedInv.accepted).toBe(false);
    const failedRow = db.rows.find((r) => r.idempotency_key === 'inv:99:1');
    expect(failedRow.retryable).toBe(0);
    expect(failedRow.payload_summary_json).toBeNull(); // Never persists activation token

    // Marking superseded activation deliveries sets provider_status = SUPERSEDED
    await svc.markSupersededActivationDeliveries(99);
    expect(failedRow.provider_status).toBe('SUPERSEDED');

    // Resent ESSENTIAL invite succeeds using reserved slot
    const resentInv = await svc.dispatchTrackedEmail({
      applicationId: 99,
      idempotencyKey: 'inv:99:2',
      priority: 'ESSENTIAL',
      recipientEmail: 'partner@example.com',
      recipientHmac: 'hmac-99',
      rendered: invTpl,
      allowScheduledRetry: false,
    });
    expect(resentInv.accepted).toBe(true);
  });
});
