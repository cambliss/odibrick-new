function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderedEmailTemplate {
  templateCode: string;
  subject: string;
  htmlContent: string;
  textContent: string;
}

function wrapBrandedHtml(heading: string, bodyHtml: string): string {
  return [
    '<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#F7F5F0;font-family:Arial,sans-serif;color:#0E1F1A;">',
    '<div style="max-width:580px;margin:0 auto;background:#FFFFFF;border:1px solid #DCE5E1;border-radius:12px;overflow:hidden;">',
    '<div style="background:#133D31;padding:20px 24px;color:#FFFFFF;">',
    '<div style="font-size:20px;font-weight:700;letter-spacing:-0.3px;">Odibrick Partner Onboarding</div>',
    '</div>',
    `<div style="padding:24px;"><h1 style="margin:0 0 12px;font-size:20px;color:#0E1F1A;">${escapeHtml(heading)}</h1>${bodyHtml}</div>`,
    '<div style="padding:16px 24px;border-top:1px solid #DCE5E1;background:#FAFBF9;font-size:12px;color:#5B6B63;">',
    'Cambliss Private Limited · Official Odibrick Partner Onboarding Notification. Do not reply with sensitive documents or passwords.',
    '</div></div></body></html>',
  ].join('');
}

export function renderPartnerEmailOtpTemplate(params: {
  otpCode: string;
  expiresMinutes: number;
  roleTrack: 'AGENT' | 'BUILDER';
}): RenderedEmailTemplate {
  const track = params.roleTrack === 'BUILDER' ? 'Builder' : 'Agent';
  const subject = `Your Odibrick ${track} onboarding verification code`;
  const htmlContent = wrapBrandedHtml(
    'Verify your business email',
    `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;">Use this six-digit verification code to verify your email address for your Odibrick ${escapeHtml(track)} KYC application:</p>` +
      `<div style="margin:18px 0;padding:14px 18px;background:#EAF4EF;border:1px solid #C6D4CE;border-radius:8px;font-size:28px;font-weight:700;letter-spacing:6px;text-align:center;color:#133D31;">${escapeHtml(params.otpCode)}</div>` +
      `<p style="margin:0 0 10px;font-size:13px;color:#465E57;">This code expires in ${params.expiresMinutes} minutes and can only be used once. Never share this code with anyone.</p>` +
      `<p style="margin:0;font-size:12px;color:#5B6B63;">If you did not request this verification, you can safely ignore this email.</p>`,
  );
  const textContent = [
    `Odibrick ${track} Partner Onboarding — Email Verification`,
    '',
    `Your 6-digit verification code is: ${params.otpCode}`,
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'Never share this code with anyone. If you did not request it, ignore this email.',
  ].join('\n');

  return { templateCode: 'PARTNER_EMAIL_OTP', subject, htmlContent, textContent };
}

export function renderPartnerApplicationSubmittedTemplate(params: {
  applicantName: string;
  referenceCode: string;
  roleTrack: 'AGENT' | 'BUILDER';
}): RenderedEmailTemplate {
  const track = params.roleTrack === 'BUILDER' ? 'Builder / Developer' : 'Agent / Broker';
  const subject = `Odibrick Partner Application Received (${params.referenceCode})`;
  const htmlContent = wrapBrandedHtml(
    'Application received for KYC review',
    `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;">We have received your Odibrick ${escapeHtml(track)} onboarding application.</p>` +
      `<div style="margin:16px 0;padding:12px 16px;background:#F7FAF8;border:1px solid #DCE5E1;border-radius:8px;font-size:14px;"><strong>Application Reference:</strong> ${escapeHtml(params.referenceCode)}</div>` +
      `<p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#465E57;">Our internal KYC team will review your submitted information and supporting documents. Account activation follows KYC approval and authorised administrator sign-off.</p>`,
  );
  const textContent = [
    `Hello ${params.applicantName},`,
    '',
    `We have received your Odibrick ${track} partner onboarding application.`,
    `Application Reference: ${params.referenceCode}`,
    '',
    'Our internal KYC team will review your application. Account activation follows KYC approval and administrator sign-off.',
  ].join('\n');

  return { templateCode: 'PARTNER_APP_SUBMITTED', subject, htmlContent, textContent };
}

/** Phase 9C-ready template interfaces (kept non-active until KYC staff review & activation phases) */
export function renderPartnerMoreInfoRequiredTemplate(params: {
  applicantName: string;
  referenceCode: string;
  summary: string;
}): RenderedEmailTemplate {
  const subject = `Action required on Odibrick Application ${params.referenceCode}`;
  const htmlContent = wrapBrandedHtml(
    'Additional information requested',
    `<p style="margin:0 0 12px;font-size:14px;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 12px;font-size:14px;">Our KYC review team requires clarification on application <strong>${escapeHtml(params.referenceCode)}</strong>:</p>` +
      `<p style="margin:0;padding:12px;background:#FCF7EC;border:1px solid #E5D5B2;border-radius:8px;font-size:13px;">${escapeHtml(params.summary)}</p>`,
  );
  const textContent = `Hello ${params.applicantName},\n\nAdditional information is requested for application ${params.referenceCode}:\n${params.summary}`;
  return { templateCode: 'PARTNER_MORE_INFO_REQUIRED', subject, htmlContent, textContent };
}

export function renderPartnerKycDecisionTemplate(params: {
  applicantName: string;
  referenceCode: string;
  decision: 'APPROVED' | 'REJECTED';
  reason?: string;
}): RenderedEmailTemplate {
  const approved = params.decision === 'APPROVED';
  const subject = approved
    ? `Odibrick KYC Approved (${params.referenceCode})`
    : `Update on your Odibrick Partner Application (${params.referenceCode})`;
  const body = approved
    ? `<p style="margin:0 0 12px;font-size:14px;">Hello ${escapeHtml(params.applicantName)},</p><p style="margin:0;font-size:14px;">Your KYC verification for application <strong>${escapeHtml(params.referenceCode)}</strong> has been approved. An official account activation link will be sent once your partner account is provisioned.</p>`
    : `<p style="margin:0 0 12px;font-size:14px;">Hello ${escapeHtml(params.applicantName)},</p><p style="margin:0;font-size:14px;">We were unable to approve application <strong>${escapeHtml(params.referenceCode)}</strong> at this time.${params.reason ? ` Reason: ${escapeHtml(params.reason)}` : ''}</p>`;
  const textContent = approved
    ? `Hello ${params.applicantName},\n\nYour KYC verification for ${params.referenceCode} has been approved. An official activation invitation will follow.`
    : `Hello ${params.applicantName},\n\nWe were unable to approve application ${params.referenceCode}.${params.reason ? ` Reason: ${params.reason}` : ''}`;
  return {
    templateCode: approved ? 'PARTNER_KYC_APPROVED' : 'PARTNER_KYC_REJECTED',
    subject,
    htmlContent: wrapBrandedHtml(approved ? 'KYC verification approved' : 'Application update', body),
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
}): RenderedEmailTemplate {
  const track = params.roleTrack === 'BUILDER' ? 'Builder / Developer' : 'Agent / Broker';
  const templateCode = params.isResend
    ? 'PARTNER_ACTIVATION_EXPIRED_RESEND'
    : 'PARTNER_ACTIVATION_INVITE';
  const subject = params.isResend
    ? `Your renewed Odibrick Partner activation link (${params.referenceCode})`
    : `Activate your Odibrick Partner account (${params.referenceCode})`;
  const htmlContent = wrapBrandedHtml(
    'Set your password & activate your account',
    `<p style="margin:0 0 12px;font-size:14px;">Hello ${escapeHtml(params.applicantName)},</p>` +
      `<p style="margin:0 0 14px;font-size:14px;">Your Odibrick <strong>${escapeHtml(track)}</strong> partner account has been provisioned following KYC approval.</p>` +
      `<div style="margin:14px 0;padding:12px 16px;background:#F7FAF8;border:1px solid #DCE5E1;border-radius:8px;font-size:13px;line-height:1.7;">` +
      `<div><strong>Application Reference:</strong> ${escapeHtml(params.referenceCode)}</div>` +
      `<div><strong>Approved Role:</strong> ${escapeHtml(track)}</div>` +
      `<div><strong>Login Email:</strong> ${escapeHtml(params.loginEmail)}</div>` +
      `</div>` +
      `<p style="margin:16px 0;"><a href="${escapeHtml(params.activationUrl)}" style="display:inline-block;padding:12px 20px;background:#133D31;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:600;">Set Password &amp; Activate Account</a></p>` +
      `<p style="margin:0;font-size:12px;color:#5B6B63;">This single-use link expires in ${params.expiresHours} hours. Odibrick never sends permanent passwords by email.</p>`,
  );
  const textContent = [
    `Hello ${params.applicantName},`,
    '',
    `Your Odibrick ${track} partner account has been provisioned following KYC approval.`,
    `Application Reference: ${params.referenceCode}`,
    `Approved Role: ${track}`,
    `Login Email: ${params.loginEmail}`,
    '',
    `Set your password and activate your account (single-use link, expires in ${params.expiresHours} hours):`,
    params.activationUrl,
    '',
    'Odibrick never sends permanent passwords by email.',
  ].join('\n');
  return { templateCode, subject, htmlContent, textContent };
}
