function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function assertTrustedCanonicalUrl(urlStr: string): string {
  const clean = String(urlStr ?? '').trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Invalid canonical URL for email template.');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalDev =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (!isHttps && !isLocalDev) {
    throw new Error('Untrusted URL protocol in email template.');
  }
  return parsed.toString();
}

export interface RenderedEmailTemplate {
  templateCode:
    | 'PARTNER_EMAIL_OTP'
    | 'PARTNER_APP_SUBMITTED'
    | 'PARTNER_MORE_INFO_REQUIRED'
    | 'PARTNER_KYC_APPROVED'
    | 'PARTNER_KYC_REJECTED'
    | 'PARTNER_ACTIVATION_INVITE'
    | 'PARTNER_ACTIVATION_EXPIRED_RESEND';
  subject: string;
  htmlContent: string;
  textContent: string;
}

export interface BrandOptions {
  canonicalWebUrl?: string;
  supportEmail?: string;
}

function resolveBrand(opts?: BrandOptions) {
  const baseUrl = (opts?.canonicalWebUrl || 'https://odibrick.com').replace(/\/+$/, '');
  const supportEmail = (opts?.supportEmail || 'partners@odibrick.com').trim();
  const logoUrl = `${baseUrl}/brand/odibrick-monogram.png`;
  return { baseUrl, supportEmail, logoUrl };
}

function wrapBrandedHtml(
  eyebrow: string,
  heading: string,
  bodyHtml: string,
  opts?: BrandOptions,
): string {
  const { supportEmail, logoUrl } = resolveBrand(opts);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:24px 12px;background:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif;color:#0E1F1A;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE5E1;border-radius:14px;overflow:hidden;">',
    '<tr><td style="background:#133D31;padding:22px 26px;color:#FFFFFF;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>',
    `<td style="width:40px;vertical-align:middle;"><img src="${escapeHtml(logoUrl)}" alt="Odibrick" width="34" height="34" style="display:block;border-radius:6px;background:rgba(255,255,255,0.12);padding:3px;" /></td>`,
    '<td style="padding-left:12px;vertical-align:middle;">',
    `<div style="font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#A9D0C6;">${escapeHtml(eyebrow)}</div>`,
    '<div style="font-size:19px;font-weight:700;letter-spacing:-0.2px;color:#FFFFFF;margin-top:2px;">Odibrick Partner Onboarding</div>',
    '</td></tr></table></td></tr>',
    `<tr><td style="padding:28px 26px;"><h1 style="margin:0 0 14px;font-family:Georgia,\'Times New Roman\',serif;font-size:22px;line-height:1.3;color:#133D31;">${escapeHtml(heading)}</h1>${bodyHtml}</td></tr>`,
    '<tr><td style="padding:18px 26px;border-top:1px solid #E4EBE8;background:#FAF8F4;font-size:12px;line-height:1.6;color:#5B6B63;">',
    `<div style="margin-bottom:6px;">Need assistance? Contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#133D31;font-weight:600;text-decoration:none;">${escapeHtml(supportEmail)}</a>.</div>`,
    '<div>Cambliss Private Limited · Official Odibrick Partner Onboarding Notification. Security notice: Odibrick never sends permanent passwords by email and never asks for OTPs over phone or chat.</div>',
    '</td></tr></table></body></html>',
  ].join('');
}

export function renderPartnerEmailOtpTemplate(params: {
  otpCode: string;
  expiresMinutes: number;
  roleTrack: 'AGENT' | 'BUILDER';
  canonicalWebUrl?: string;
  supportEmail?: string;
}): RenderedEmailTemplate {
  const track = params.roleTrack === 'BUILDER' ? 'Builder' : 'Agent';
  const subject = `Your Odibrick ${track} onboarding verification code`;
  const htmlContent = wrapBrandedHtml(
    'Email Verification',
    'Verify your business email address',
    `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;color:#24352F;">Use this six-digit single-use verification code to verify your email address for your Odibrick <strong>${escapeHtml(track)}</strong> KYC application:</p>` +
      `<div style="margin:20px 0;padding:16px 20px;background:#EDF5F1;border:1px solid #C6D9D1;border-radius:10px;font-family:'Courier New',monospace;font-size:30px;font-weight:700;letter-spacing:8px;text-align:center;color:#133D31;">${escapeHtml(params.otpCode)}</div>` +
      `<p style="margin:0 0 10px;font-size:13.5px;line-height:1.6;color:#465E57;">This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once. Never share this code with anyone.</p>` +
      `<p style="margin:0;font-size:12.5px;color:#5B6B63;">If you did not request this verification code, you can safely ignore this email.</p>`,
    params,
  );
  const textContent = [
    `Odibrick ${track} Partner Onboarding — Email Verification`,
    '',
    `Your 6-digit single-use verification code is: ${params.otpCode}`,
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    '',
    'Security notice: Never share this code with anyone. If you did not request it, ignore this email.',
    `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
  ].join('\n');

  return { templateCode: 'PARTNER_EMAIL_OTP', subject, htmlContent, textContent };
}

export function renderPartnerApplicationSubmittedTemplate(params: {
  applicantName: string;
  referenceCode: string;
  roleTrack: 'AGENT' | 'BUILDER';
  canonicalWebUrl?: string;
  supportEmail?: string;
}): RenderedEmailTemplate {
  const track = params.roleTrack === 'BUILDER' ? 'Builder / Developer' : 'Agent / Broker';
  const subject = `Odibrick Partner Application Received (${params.referenceCode})`;
  const htmlContent = wrapBrandedHtml(
    'Application Received',
    'Your KYC application is in review',
    `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.65;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;">We have received your Odibrick <strong>${escapeHtml(track)}</strong> onboarding application and supporting documents.</p>` +
      `<div style="margin:18px 0;padding:14px 18px;background:#FAF8F4;border:1px solid #DCE5E1;border-radius:10px;font-size:14px;line-height:1.7;">` +
      `<div><strong>Application Reference:</strong> ${escapeHtml(params.referenceCode)}</div>` +
      `<div><strong>Partner Track:</strong> ${escapeHtml(track)}</div>` +
      `<div><strong>Current Status:</strong> Submitted for KYC Review</div>` +
      `</div>` +
      `<p style="margin:0;font-size:13.5px;line-height:1.65;color:#465E57;">Our internal KYC verification team will review your submitted details. Partner portal access is provisioned only after KYC approval and authorised administrator sign-off.</p>`,
    params,
  );
  const textContent = [
    `Hello ${params.applicantName},`,
    '',
    `We have received your Odibrick ${track} partner onboarding application.`,
    `Application Reference: ${params.referenceCode}`,
    'Current Status: Submitted for KYC Review',
    '',
    'Our internal KYC team will review your application. Account activation follows KYC approval and administrator sign-off.',
    `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
  ].join('\n');

  return { templateCode: 'PARTNER_APP_SUBMITTED', subject, htmlContent, textContent };
}

export function renderPartnerMoreInfoRequiredTemplate(params: {
  applicantName: string;
  referenceCode: string;
  summary: string;
  correctionUrl?: string;
  expiresHours?: number;
  canonicalWebUrl?: string;
  supportEmail?: string;
}): RenderedEmailTemplate {
  const safeUrl = params.correctionUrl ? assertTrustedCanonicalUrl(params.correctionUrl) : null;
  const subject = `Action required on Odibrick Application ${params.referenceCode}`;
  const htmlContent = wrapBrandedHtml(
    'KYC Clarification Requested',
    'Additional information is required',
    `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.65;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;">Our KYC verification team needs additional clarification before completing review of application <strong>${escapeHtml(params.referenceCode)}</strong>:</p>` +
      `<div style="margin:16px 0;padding:14px 16px;background:#FDF6E8;border:1px solid #EBD3A5;border-radius:10px;font-size:13.5px;line-height:1.65;color:#5E4110;">${escapeHtml(params.summary)}</div>` +
      (safeUrl
        ? `<p style="margin:20px 0;"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;padding:12px 22px;background:#133D31;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">Submit Requested Clarification</a></p>` +
          `<p style="margin:0;font-size:12.5px;color:#5B6B63;">This single-use correction link expires in ${params.expiresHours ?? 72} hours. Do not forward this link to others.</p>`
        : `<p style="margin:0;font-size:13px;color:#5B6B63;">Please reply to ${escapeHtml(params.supportEmail || 'partners@odibrick.com')} quoting reference <strong>${escapeHtml(params.referenceCode)}</strong> without attaching sensitive passwords.</p>`),
    params,
  );
  const textContent = [
    `Hello ${params.applicantName},`,
    '',
    `Additional information is requested for Odibrick application ${params.referenceCode}:`,
    params.summary,
    ...(safeUrl
      ? [
          '',
          `Submit your clarification using this single-use link (expires in ${params.expiresHours ?? 72} hours):`,
          safeUrl,
        ]
      : []),
    '',
    `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
  ].join('\n');
  return { templateCode: 'PARTNER_MORE_INFO_REQUIRED', subject, htmlContent, textContent };
}

export function renderPartnerKycDecisionTemplate(params: {
  applicantName: string;
  referenceCode: string;
  decision: 'APPROVED' | 'REJECTED';
  reason?: string;
  canonicalWebUrl?: string;
  supportEmail?: string;
}): RenderedEmailTemplate {
  const approved = params.decision === 'APPROVED';
  const subject = approved
    ? `Odibrick KYC Approved (${params.referenceCode})`
    : `Update on your Odibrick Partner Application (${params.referenceCode})`;
  const body = approved
    ? `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.65;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;">Your KYC verification for application <strong>${escapeHtml(params.referenceCode)}</strong> has been <strong>approved</strong>.</p>` +
      `<div style="margin:16px 0;padding:14px 18px;background:#E8F6EF;border:1px solid #BFE4D4;border-radius:10px;font-size:13.5px;line-height:1.65;color:#11574E;">Next step: An authorised Odibrick administrator will provision your partner account and send a separate single-use account activation invitation email.</div>`
    : `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.65;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;">Thank you for applying to Odibrick Partner Onboarding. We were unable to approve application <strong>${escapeHtml(params.referenceCode)}</strong> at this time.</p>` +
      (params.reason
        ? `<div style="margin:16px 0;padding:14px 16px;background:#FBE4E2;border:1px solid #F1C5C0;border-radius:10px;font-size:13.5px;line-height:1.65;color:#8A3024;"><strong>Summary:</strong> ${escapeHtml(params.reason)}</div>`
        : '') +
      `<p style="margin:0;font-size:13px;color:#5B6B63;">If you believe this decision requires review, contact ${escapeHtml(params.supportEmail || 'partners@odibrick.com')} with your reference code.</p>`;

  const textContent = approved
    ? [
        `Hello ${params.applicantName},`,
        '',
        `Your KYC verification for application ${params.referenceCode} has been approved.`,
        'An authorised Odibrick administrator will provision your partner account and send a separate single-use account activation link.',
        `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
      ].join('\n')
    : [
        `Hello ${params.applicantName},`,
        '',
        `We were unable to approve application ${params.referenceCode} at this time.`,
        ...(params.reason ? [`Summary: ${params.reason}`] : []),
        '',
        `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
      ].join('\n');

  return {
    templateCode: approved ? 'PARTNER_KYC_APPROVED' : 'PARTNER_KYC_REJECTED',
    subject,
    htmlContent: wrapBrandedHtml(
      approved ? 'KYC Approved' : 'Application Update',
      approved ? 'Your KYC verification is approved' : 'Update on your partner application',
      body,
      params,
    ),
    textContent,
  };
}

export function renderPartnerActivationInviteTemplate(params: {
  applicantName: string;
  referenceCode: string;
  roleTrack: 'AGENT' | 'BUILDER';
  loginEmail: string;
  activationUrl: string;
  expiresHours: number;
  isResend?: boolean;
  canonicalWebUrl?: string;
  supportEmail?: string;
}): RenderedEmailTemplate {
  const safeActivationUrl = assertTrustedCanonicalUrl(params.activationUrl);
  const track = params.roleTrack === 'BUILDER' ? 'Builder / Developer' : 'Agent / Broker';
  const templateCode = params.isResend
    ? 'PARTNER_ACTIVATION_EXPIRED_RESEND'
    : 'PARTNER_ACTIVATION_INVITE';
  const subject = params.isResend
    ? `Your renewed Odibrick Partner activation link (${params.referenceCode})`
    : `Activate your Odibrick Partner account (${params.referenceCode})`;
  const htmlContent = wrapBrandedHtml(
    params.isResend ? 'Renewed Activation Invitation' : 'Account Provisioned',
    'Set your password & activate your account',
    `<p style="margin:0 0 12px;font-size:14.5px;line-height:1.65;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14.5px;line-height:1.65;">${
        params.isResend
          ? 'As requested by an authorised Odibrick administrator, here is your renewed activation link. Any previous activation link has been revoked.'
          : `Your Odibrick <strong>${escapeHtml(track)}</strong> partner account has been provisioned following KYC approval.`
      }</p>` +
      `<div style="margin:16px 0;padding:14px 18px;background:#FAF8F4;border:1px solid #DCE5E1;border-radius:10px;font-size:13.5px;line-height:1.75;">` +
      `<div><strong>Application Reference:</strong> ${escapeHtml(params.referenceCode)}</div>` +
      `<div><strong>Approved Role:</strong> ${escapeHtml(track)}</div>` +
      `<div><strong>Login Email:</strong> ${escapeHtml(params.loginEmail)}</div>` +
      `</div>` +
      `<p style="margin:22px 0;"><a href="${escapeHtml(safeActivationUrl)}" style="display:inline-block;padding:13px 24px;background:#133D31;color:#FFFFFF;text-decoration:none;border-radius:8px;font-size:14.5px;font-weight:600;">Set Password &amp; Activate Account</a></p>` +
      `<p style="margin:0 0 8px;font-size:12.5px;line-height:1.6;color:#465E57;">This single-use link expires in <strong>${params.expiresHours} hours</strong>. Once activated, you may sign in to manage your properties on Odibrick.</p>` +
      `<p style="margin:0;font-size:12px;color:#5B6B63;">Security notice: Odibrick never sends permanent passwords by email. Never forward this activation link.</p>`,
    params,
  );
  const textContent = [
    `Hello ${params.applicantName},`,
    '',
    params.isResend
      ? 'Here is your renewed Odibrick partner activation link. Any previous activation link has been revoked.'
      : `Your Odibrick ${track} partner account has been provisioned following KYC approval.`,
    `Application Reference: ${params.referenceCode}`,
    `Approved Role: ${track}`,
    `Login Email: ${params.loginEmail}`,
    '',
    `Set your password and activate your account (single-use link, expires in ${params.expiresHours} hours):`,
    safeActivationUrl,
    '',
    'Security notice: Odibrick never sends permanent passwords by email. Never forward this activation link.',
    `Support: ${params.supportEmail || 'partners@odibrick.com'}`,
  ].join('\n');
  return { templateCode, subject, htmlContent, textContent };
}
