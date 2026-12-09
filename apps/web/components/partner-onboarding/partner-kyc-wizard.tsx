'use client';

import { useState, useRef, useEffect, type ChangeEvent, type FormEvent } from 'react';
import Link from 'next/link';
import type { ConfirmationResult } from 'firebase/auth';
import {
  confirmFirebasePhoneOtpAndGetToken,
  normalizeIndianMobileE164,
  requestFirebasePhoneOtp,
} from '@/lib/firebase-phone-auth';
import { PartnerOnboardingNav } from './partner-onboarding-nav';
import { PartnerOnboardingFooter } from './partner-onboarding-footer';

export type WizardPartnerRole = 'AGENT' | 'BUILDER';
export type OtpChannelState = 'unverified' | 'sending' | 'awaiting_code' | 'verifying' | 'verified';

export interface UploadedDocRecord {
  publicId: string;
  docSlot: string;
  filename: string;
  sizeBytes: number;
  status: string;
  scanStatus: string;
}

export interface PartnerKycFormState {
  role: WizardPartnerRole;
  fullName: string;
  designation: string;
  mobile: string;
  firebaseConsentAccepted: boolean;
  email: string;
  contactAddress: string;
  businessName: string;
  entity: string;
  registration: string;
  pan: string;
  gst: string;
  office: string;
  website: string;
  cities: string[];
  localities: string;
  categories: string[];
  experience: string;
  listings: string;
  notes: string;
  reraStatus: '' | 'Registered' | 'Pending' | 'Not applicable / not registered';
  reraNo: string;
  reraState: string;
  reraExpiry: string;
  extraRera: string;
  reraExplanation: string;
  project: string;
  authority: string;
  idType: string;
  declare: boolean;
  consent: boolean;
  signName: string;
  signDate: string;
}

const STEPS = [
  { num: '01', title: 'Partner info & OTP' },
  { num: '02', title: 'Business profile' },
  { num: '03', title: 'Operating details' },
  { num: '04', title: 'Regulatory details' },
  { num: '05', title: 'Supporting documents' },
  { num: '06', title: 'Review & declaration' },
] as const;

const OPERATING_CITIES = ['Bengaluru', 'Bhubaneswar'] as const;
const LISTING_CATEGORIES = ['Rent', 'Sale', 'PG / Co-living'] as const;
const ENTITY_TYPES = [
  'Individual',
  'Sole proprietorship',
  'Partnership',
  'LLP',
  'Private limited company',
  'Public limited company',
  'Other',
] as const;
const ID_TYPES = [
  'Passport',
  'Driving licence',
  'Voter ID',
  'Masked Aadhaar (voluntary)',
  'Other acceptable government ID',
] as const;

const MAX_DOC_BYTES = 4 * 1024 * 1024;
const ALLOWED_DOC_RE = /\.(pdf|jpe?g|png)$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GST_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

function todayIso(): string {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

function createInitialState(initialRole: WizardPartnerRole): PartnerKycFormState {
  return {
    role: initialRole,
    fullName: '',
    designation: '',
    mobile: '',
    firebaseConsentAccepted: false,
    email: '',
    contactAddress: '',
    businessName: '',
    entity: '',
    registration: '',
    pan: '',
    gst: '',
    office: '',
    website: '',
    cities: [],
    localities: '',
    categories: [],
    experience: '',
    listings: '',
    notes: '',
    reraStatus: '',
    reraNo: '',
    reraState: '',
    reraExpiry: '',
    extraRera: '',
    reraExplanation: '',
    project: '',
    authority: '',
    idType: '',
    declare: false,
    consent: false,
    signName: '',
    signDate: todayIso(),
  };
}

interface OtpBoxProps {
  idPrefix: string;
  channelLabel: string;
  helperText: string;
  targetValue: string;
  targetValid: boolean;
  canSend: boolean;
  otpStatus: OtpChannelState;
  codeInput: string;
  countdownSeconds: number;
  busy: boolean;
  feedback: string | null;
  feedbackKind?: 'info' | 'error' | 'success';
  onCodeChange: (val: string) => void;
  onSendClick: () => void;
  onVerifyClick: () => void;
  onResendClick: () => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function ContactOtpPanel({
  idPrefix,
  channelLabel,
  helperText,
  targetValue,
  targetValid,
  canSend,
  otpStatus,
  codeInput,
  countdownSeconds,
  busy,
  feedback,
  feedbackKind = 'info',
  onCodeChange,
  onSendClick,
  onVerifyClick,
  onResendClick,
}: OtpBoxProps) {
  const isVerified = otpStatus === 'verified';
  const isSending = otpStatus === 'sending';
  const isVerifying = otpStatus === 'verifying';
  const isAwaiting = otpStatus === 'awaiting_code' || isVerifying;

  const badgeClass = isVerified
    ? 'bg-[#D6F0E3] text-[#11574E]'
    : isSending || isVerifying
      ? 'bg-[#E1EEF7] text-[#2C5A78]'
      : isAwaiting
        ? 'bg-[#E1EEF7] text-[#2C5A78]'
        : 'bg-[#F5EBD6] text-[#7A5413]';

  const badgeLabel = isVerified
    ? 'Verified'
    : isSending
      ? 'Sending code…'
      : isVerifying
        ? 'Verifying…'
        : isAwaiting
          ? 'Code sent — enter 6-digit OTP'
          : 'Verification required';

  return (
    <div
      className={`rounded-xl border p-4 transition-colors ${
        isVerified
          ? 'border-[#B8DEC9] bg-[#F2FAF5]'
          : 'border-[#D4E0DA] bg-[#F7FAF8]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-[13px] font-semibold text-[#0E1F1A]">{channelLabel}</span>
          <span className="mt-0.5 block text-[11.5px] text-[#5B6B63]">{helperText}</span>
        </div>
        <span
          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClass}`}
        >
          {badgeLabel}
        </span>
      </div>

      {isVerified ? (
        <p className="mt-2.5 text-[12.5px] font-medium text-[#11574E]">
          Verified contact: <strong>{targetValue.trim()}</strong>
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          {!isAwaiting && (
            <button
              type="button"
              onClick={onSendClick}
              disabled={!canSend || busy || countdownSeconds > 0}
              className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-[#133D31] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#0B2A21] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isSending ? 'Sending…' : 'Send OTP'}
            </button>
          )}

          {isAwaiting && (
            <>
              <input
                id={`${idPrefix}-otp-code`}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={codeInput}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
                  if (pasted) {
                    e.preventDefault();
                    onCodeChange(pasted);
                  }
                }}
                onChange={(e) => onCodeChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter 6-digit OTP"
                aria-label={`${channelLabel} 6-digit code`}
                disabled={busy}
                className="min-h-[40px] w-[156px] rounded-lg border border-[#C6D4CE] bg-white px-3 text-[13.5px] font-medium tracking-[0.16em] text-[#0E1F1A] focus:border-[#133D31] focus:outline-none focus:ring-2 focus:ring-[#133D31]/20 disabled:bg-[#EFF3F1]"
              />

              <button
                type="button"
                onClick={onVerifyClick}
                disabled={busy || codeInput.length !== 6}
                className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-[#133D31] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#0B2A21] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isVerifying ? 'Verifying…' : 'Verify OTP'}
              </button>

              <button
                type="button"
                onClick={onResendClick}
                disabled={!canSend || busy || countdownSeconds > 0}
                className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-white px-3.5 text-[12.5px] font-medium text-[#39524A] hover:bg-[#EAF1EE] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {countdownSeconds > 0 ? `Resend in ${countdownSeconds}s` : 'Resend OTP'}
              </button>
            </>
          )}
        </div>
      )}

      {!isVerified && !targetValid && targetValue.trim().length > 0 && (
        <p className="mt-2 text-[11.5px] text-[#9B3B2E]" role="alert">
          Enter a valid{' '}
          {channelLabel.toLowerCase().includes('mobile')
            ? 'Indian (+91) 10-digit mobile number'
            : 'business email address'}{' '}
          before requesting an OTP.
        </p>
      )}

      {feedback && (
        <p
          role={feedbackKind === 'error' ? 'alert' : 'status'}
          className={`mt-2.5 rounded-lg border px-3 py-2 text-[12px] leading-relaxed ${
            feedbackKind === 'success'
              ? 'border-[#B8DEC9] bg-[#EAF6EF] text-[#11574E]'
              : feedbackKind === 'error'
                ? 'border-[#E5B8B3] bg-[#FDF3F2] text-[#9B3B2E]'
                : 'border-[#E5D5B2] bg-[#FCF7EC] text-[#6B4A10]'
          }`}
        >
          {feedback}
        </p>
      )}
    </div>
  );
}

export function PartnerKycWizard({ initialRole }: { initialRole: WizardPartnerRole }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<PartnerKycFormState>(() => createInitialState(initialRole));
  const [stepError, setStepError] = useState<string | null>(null);
  const [sessionReady, setSessionReady] = useState(false);

  // Mobile OTP (Firebase + Backend Verification)
  const [mobileOtpStatus, setMobileOtpStatus] = useState<OtpChannelState>('unverified');
  const [mobileOtpCode, setMobileOtpCode] = useState('');
  const [mobileBusy, setMobileBusy] = useState(false);
  const [mobileCooldown, setMobileCooldown] = useState(0);
  const [mobileFeedback, setMobileFeedback] = useState<string | null>(null);
  const [mobileFeedbackKind, setMobileFeedbackKind] = useState<'info' | 'error' | 'success'>('info');
  const firebaseConfirmationRef = useRef<ConfirmationResult | null>(null);

  // Email OTP (Brevo + Backend Verification)
  const [emailOtpStatus, setEmailOtpStatus] = useState<OtpChannelState>('unverified');
  const [emailOtpCode, setEmailOtpCode] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [emailFeedback, setEmailFeedback] = useState<string | null>(null);
  const [emailFeedbackKind, setEmailFeedbackKind] = useState<'info' | 'error' | 'success'>('info');

  // Private KYC Documents (session-scoped)
  const [uploadedDocs, setUploadedDocs] = useState<Record<string, UploadedDocRecord | null>>({});
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);
  const [fileErrors, setFileErrors] = useState<Record<string, string>>({});

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<{
    referenceCode: string;
    roleTrack: WizardPartnerRole;
    acknowledgementSent: boolean;
  } | null>(null);

  const [pendingRoleSwitch, setPendingRoleSwitch] = useState<WizardPartnerRole | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const isBuilder = form.role === 'BUILDER';
  const isReraRegistered = form.reraStatus === 'Registered';
  const needsReraExplanation = Boolean(form.reraStatus) && !isReraRegistered;

  const mobileValid = normalizeIndianMobileE164(form.mobile) !== null;
  const emailValid = EMAIL_RE.test(form.email.trim());
  const bothContactsVerified = mobileOtpStatus === 'verified' && emailOtpStatus === 'verified';

  const hasRoleSpecificData = Boolean(
    form.businessName.trim() ||
      form.reraStatus ||
      form.reraNo.trim() ||
      form.project.trim() ||
      form.authority.trim() ||
      Object.values(uploadedDocs).some(Boolean) ||
      mobileOtpStatus === 'verified' ||
      emailOtpStatus === 'verified',
  );

  function requestRoleChange(nextRole: WizardPartnerRole) {
    if (nextRole === form.role) return;
    if (hasRoleSpecificData) {
      setPendingRoleSwitch(nextRole);
      return;
    }
    updateField('role', nextRole);
  }

  function confirmRoleSwitch() {
    if (!pendingRoleSwitch) return;
    const next = pendingRoleSwitch;
    setPendingRoleSwitch(null);
    updateField('role', next);
  }

  // Cooldown timers
  useEffect(() => {
    if (emailCooldown <= 0) return;
    const t = setInterval(() => setEmailCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [emailCooldown]);

  useEffect(() => {
    if (mobileCooldown <= 0) return;
    const t = setInterval(() => setMobileCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [mobileCooldown]);

  // Create/ensure scoped pre-auth application session for current role track
  async function ensureApplicationSession(roleTrack: WizardPartnerRole): Promise<boolean> {
    try {
      const res = await fetch('/api/partner-onboarding/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleTrack }),
      });
      if (!res.ok) return false;
      setSessionReady(true);
      return true;
    } catch {
      return false;
    }
  }

  useEffect(() => {
    void ensureApplicationSession(initialRole);
  }, [initialRole]);

  function updateField<K extends keyof PartnerKycFormState>(key: K, value: PartnerKycFormState[K]) {
    setStepError(null);
    setForm((prev) => {
      if (key === 'role' && value !== prev.role) {
        const nextRole = value as WizardPartnerRole;
        setMobileOtpStatus('unverified');
        setEmailOtpStatus('unverified');
        setUploadedDocs({});
        firebaseConfirmationRef.current = null;
        void ensureApplicationSession(nextRole);
        return {
          ...prev,
          role: nextRole,
          reraStatus: '',
          reraNo: '',
          reraState: '',
          reraExpiry: '',
          extraRera: '',
          reraExplanation: '',
          project: '',
          authority: '',
        };
      }
      if (key === 'mobile' && value !== prev.mobile) {
        setMobileOtpStatus('unverified');
        setMobileOtpCode('');
        setMobileFeedback(null);
        firebaseConfirmationRef.current = null;
      }
      if (key === 'email' && value !== prev.email) {
        setEmailOtpStatus('unverified');
        setEmailOtpCode('');
        setEmailFeedback(null);
      }
      return { ...prev, [key]: value };
    });
  }

  function toggleMulti(key: 'cities' | 'categories', val: string) {
    setStepError(null);
    setForm((prev) => {
      const list = prev[key];
      const next = list.includes(val) ? list.filter((item) => item !== val) : [...list, val];
      return { ...prev, [key]: next };
    });
  }

  async function handleSendMobileOtp() {
    if (!mobileValid || !form.firebaseConsentAccepted) return;
    setMobileBusy(true);
    setMobileOtpStatus('sending');
    setMobileFeedback(null);
    try {
      if (!sessionReady) {
        const ok = await ensureApplicationSession(form.role);
        if (!ok) throw new Error('Verification service is currently unavailable. Please try again shortly.');
      }
      const confirmation = await requestFirebasePhoneOtp(form.mobile, 'firebase-recaptcha-host');
      firebaseConfirmationRef.current = confirmation;
      setMobileOtpStatus('awaiting_code');
      setMobileCooldown(60);
      setMobileFeedbackKind('info');
      setMobileFeedback('A 6-digit verification code has been requested for your mobile number.');
    } catch (err: any) {
      setMobileOtpStatus('unverified');
      setMobileFeedbackKind('error');
      setMobileFeedback(err?.message || 'Unable to send mobile verification code. Please try again.');
    } finally {
      setMobileBusy(false);
    }
  }

  async function handleVerifyMobileOtp() {
    if (!firebaseConfirmationRef.current || mobileOtpCode.length !== 6) {
      setMobileFeedbackKind('error');
      setMobileFeedback('Request an OTP first and enter the 6-digit code.');
      return;
    }
    setMobileBusy(true);
    setMobileOtpStatus('verifying');
    setMobileFeedback(null);
    try {
      const idToken = await confirmFirebasePhoneOtpAndGetToken(
        firebaseConfirmationRef.current,
        mobileOtpCode,
      );
      const res = await fetch('/api/partner-onboarding/sessions/verify-mobile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobile: form.mobile,
          firebaseIdToken: idToken,
          firebaseConsentAccepted: form.firebaseConsentAccepted,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Verification code is invalid or expired.');
      }
      setMobileOtpStatus('verified');
      firebaseConfirmationRef.current = null;
      setMobileFeedbackKind('success');
      setMobileFeedback(`Mobile number ${data.mobileE164 ?? ''} verified.`);
    } catch (err: any) {
      setMobileOtpStatus('awaiting_code');
      setMobileFeedbackKind('error');
      setMobileFeedback(err?.message || 'Invalid or expired verification code.');
    } finally {
      setMobileBusy(false);
    }
  }

  async function handleSendEmailOtp() {
    if (!emailValid) return;
    setEmailBusy(true);
    setEmailOtpStatus('sending');
    setEmailFeedback(null);
    try {
      if (!sessionReady) {
        const ok = await ensureApplicationSession(form.role);
        if (!ok) throw new Error('Verification service is currently unavailable. Please try again shortly.');
      }
      const res = await fetch('/api/partner-onboarding/sessions/email-otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Unable to send email verification code.');
      }
      setEmailOtpStatus('awaiting_code');
      setEmailCooldown(Number(data?.resendCooldownSeconds ?? 60));
      setEmailFeedbackKind('info');
      setEmailFeedback('Verification code sent to your business email (valid for 5 minutes).');
    } catch (err: any) {
      setEmailOtpStatus('unverified');
      setEmailFeedbackKind('error');
      setEmailFeedback(err?.message || 'Unable to send email verification code. Please try again.');
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleVerifyEmailOtp() {
    if (emailOtpCode.length !== 6) return;
    setEmailBusy(true);
    setEmailOtpStatus('verifying');
    setEmailFeedback(null);
    try {
      const res = await fetch('/api/partner-onboarding/sessions/email-otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email.trim(), code: emailOtpCode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Invalid or expired email verification code.');
      }
      setEmailOtpStatus('verified');
      setEmailFeedbackKind('success');
      setEmailFeedback(`Business email ${data.email ?? form.email.trim()} verified.`);
    } catch (err: any) {
      setEmailOtpStatus('awaiting_code');
      setEmailFeedbackKind('error');
      setEmailFeedback(err?.message || 'Email verification failed.');
    } finally {
      setEmailBusy(false);
    }
  }

  async function handleFileUpload(slot: string, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    if (!ALLOWED_DOC_RE.test(file.name)) {
      setFileErrors((prev) => ({ ...prev, [slot]: 'Choose a PDF, JPG, JPEG, or PNG file.' }));
      return;
    }
    if (file.size > MAX_DOC_BYTES) {
      setFileErrors((prev) => ({ ...prev, [slot]: 'File exceeds 4 MiB maximum size.' }));
      return;
    }

    setFileErrors((prev) => ({ ...prev, [slot]: '' }));
    setUploadingSlot(slot);
    try {
      if (!sessionReady) {
        const ok = await ensureApplicationSession(form.role);
        if (!ok) throw new Error('Application session is not active.');
      }
      const fd = new FormData();
      fd.append('docSlot', slot);
      fd.append('file', file);
      const res = await fetch('/api/partner-onboarding/documents', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || 'Document upload failed.');
      }
      setUploadedDocs((prev) => ({ ...prev, [slot]: data }));
    } catch (err: any) {
      setFileErrors((prev) => ({ ...prev, [slot]: err?.message || 'Upload failed.' }));
    } finally {
      setUploadingSlot(null);
    }
  }

  async function handleRemoveDoc(slot: string) {
    const doc = uploadedDocs[slot];
    if (!doc) return;
    try {
      await fetch(`/api/partner-onboarding/documents/${encodeURIComponent(doc.publicId)}`, {
        method: 'DELETE',
      });
      setUploadedDocs((prev) => ({ ...prev, [slot]: null }));
    } catch {
      // ignore
    }
  }

  function validateStep(index: number): string | null {
    if (index === 0) {
      if (form.fullName.trim().length < 2) return 'Enter your full legal name.';
      if (!mobileValid) return 'Enter a valid Indian 10-digit mobile number (+91 optional).';
      if (!emailValid) return 'Enter a valid business email address.';
      if (form.contactAddress.trim().length < 5) return 'Enter your correspondence address.';
      return null;
    }
    if (index === 1) {
      if (!form.entity) return 'Select your business constitution.';
      if (form.pan.trim() && !PAN_RE.test(form.pan.trim().toUpperCase())) {
        return 'Enter a valid 10-character PAN (e.g. ABCDE1234F) or leave blank.';
      }
      if (form.gst.trim() && !GST_RE.test(form.gst.trim().toUpperCase())) {
        return 'Enter a valid 15-character GSTIN or leave blank.';
      }
      return null;
    }
    if (index === 2) {
      if (form.cities.length === 0) return 'Select at least one operating city.';
      if (form.categories.length === 0) return 'Select at least one listing purpose.';
      return null;
    }
    if (index === 3) {
      if (!form.reraStatus) return 'Select your RERA registration status.';
      if (isReraRegistered) {
        if (!form.reraNo.trim()) return 'Enter your RERA registration number.';
        if (!form.reraState) return 'Select the RERA issuing state.';
      } else if (!form.reraExplanation.trim()) {
        return 'Provide an application reference or explanation for your RERA status.';
      }
      if (isBuilder && !form.project.trim()) {
        return 'Enter your project name(s) for Builder onboarding.';
      }
      return null;
    }
    if (index === 4) {
      if (!form.idType) return 'Select an identity proof type.';
      const hasFileErr = Object.values(fileErrors).some(Boolean);
      if (hasFileErr) return 'Resolve the invalid file selection(s) before continuing.';
      return null;
    }
    return null;
  }

  function goToStep(nextIndex: number) {
    setStep(nextIndex);
    setStepError(null);
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function handleNext() {
    const err = validateStep(step);
    if (err) {
      setStepError(err);
      return;
    }
    if (step < STEPS.length - 1) goToStep(step + 1);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setStepError(null);
    if (!bothContactsVerified) {
      setStepError('Both mobile OTP and email OTP must be verified before submitting.');
      return;
    }
    if (!form.declare || !form.consent || form.signName.trim().length < 2) {
      setStepError('Complete the applicant declaration, privacy consent, and signatory name.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/partner-onboarding/applications/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: form.fullName.trim(),
          designation: form.designation.trim() || undefined,
          mobile: form.mobile.trim(),
          email: form.email.trim(),
          contactAddress: form.contactAddress.trim(),
          businessName: form.businessName.trim() || undefined,
          entity: form.entity,
          registration: form.registration.trim() || undefined,
          pan: form.pan.trim() || undefined,
          gst: form.gst.trim() || undefined,
          office: form.office.trim() || undefined,
          website: form.website.trim() || undefined,
          cities: form.cities,
          localities: form.localities.trim() || undefined,
          categories: form.categories,
          experience: form.experience ? Number(form.experience) : undefined,
          listings: form.listings ? Number(form.listings) : undefined,
          notes: form.notes.trim() || undefined,
          reraStatus: form.reraStatus,
          reraNo: form.reraNo.trim() || undefined,
          reraState: form.reraState || undefined,
          reraExpiry: form.reraExpiry || undefined,
          extraRera: form.extraRera.trim() || undefined,
          reraExplanation: form.reraExplanation.trim() || undefined,
          project: form.project.trim() || undefined,
          authority: form.authority.trim() || undefined,
          idType: form.idType,
          declare: form.declare,
          consent: form.consent,
          signName: form.signName.trim(),
          signDate: form.signDate,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          Array.isArray(data?.message)
            ? data.message.join(' ')
            : data?.message || 'Application submission failed.',
        );
      }
      setSubmittedResult({
        referenceCode: data.referenceCode,
        roleTrack: data.roleTrack ?? form.role,
        acknowledgementSent: Boolean(data.acknowledgementSent),
      });
    } catch (err: any) {
      setStepError(err?.message || 'Application submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  const inputClass =
    'mt-1.5 w-full min-h-[44px] rounded-lg border border-[#C6D4CE] bg-white px-3.5 py-2.5 text-[14px] text-[#0E1F1A] placeholder:text-[#7E918A] focus:border-[#133D31] focus:outline-none focus:ring-2 focus:ring-[#133D31]/20';
  const labelClass = 'block text-[13px] font-semibold text-[#0E1F1A]';
  const uploadedDocCount = Object.values(uploadedDocs).filter(Boolean).length;

  const step0FieldsValid = validateStep(0) === null;
  const step0FullyComplete = step0FieldsValid && bothContactsVerified;
  const stepStatuses = [
    step0FullyComplete ? 'complete' : step0FieldsValid ? 'otp_pending' : 'pending',
    validateStep(1) === null ? 'complete' : 'pending',
    validateStep(2) === null ? 'complete' : 'pending',
    validateStep(3) === null ? 'complete' : 'pending',
    validateStep(4) === null ? 'complete' : 'pending',
    bothContactsVerified && form.declare && form.consent && form.signName.trim().length >= 2
      ? 'complete'
      : 'pending',
  ] as const;

  const completedSectionCount = submittedResult
    ? STEPS.length
    : stepStatuses.filter((s) => s === 'complete').length;
  const verifiedPct = Math.round((completedSectionCount / STEPS.length) * 100);
  const readyToSubmit =
    bothContactsVerified &&
    step0FieldsValid &&
    validateStep(1) === null &&
    validateStep(2) === null &&
    validateStep(3) === null &&
    validateStep(4) === null &&
    form.declare &&
    form.consent &&
    form.signName.trim().length >= 2;

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <PartnerOnboardingNav
        active="apply"
        applyHref={isBuilder ? '/agent/apply' : '/builder/apply'}
        applyLabel={isBuilder ? 'Switch to Agent Application' : 'Switch to Builder Application'}
      />

      {/* Hidden invisible reCAPTCHA mount for Firebase Phone Auth */}
      <div id="firebase-recaptcha-host" />

      <main className="mx-auto grid max-w-[1200px] items-start gap-7 px-4 py-8 md:px-8 md:py-10 lg:grid-cols-[310px_minmax(0,1fr)]">
        {/* Sidebar */}
        <aside className="rounded-2xl bg-[#133D31] p-6 text-white lg:sticky lg:top-24">
          <p className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
            Odibrick Partner Onboarding
          </p>
          <h1 className="mt-3 font-brand-serif text-[26px] font-semibold leading-[1.18] text-white">
            {isBuilder ? 'Apply as an Odibrick Builder' : 'Apply as an Odibrick Agent'}
          </h1>
          <p className="mt-2.5 text-[13px] leading-relaxed text-[#C6D9D1]">
            Complete all six steps with mobile &amp; email OTP verification, business profile, RERA
            status, and supporting documents.
          </p>

          <ol
            className="mt-6 hidden space-y-0 border-t border-white/15 lg:block"
            aria-label="Application steps"
          >
            {STEPS.map((item, idx) => {
              const active = idx === step && !submittedResult;
              const status = submittedResult ? 'complete' : stepStatuses[idx];
              const isDone = status === 'complete';
              const isOtpPending = status === 'otp_pending';
              const canJump = !submittedResult && (idx <= step || isDone || isOtpPending);
              return (
                <li
                  key={item.num}
                  aria-current={active ? 'step' : undefined}
                  className="border-b border-white/10"
                >
                  <button
                    type="button"
                    disabled={!canJump}
                    onClick={() => canJump && goToStep(idx)}
                    className={`flex w-full items-center justify-between gap-2 py-3 text-left text-[13px] transition-colors disabled:cursor-default ${
                      active
                        ? 'font-semibold text-white'
                        : isDone
                          ? 'text-[#C5E4DA] hover:text-white'
                          : isOtpPending
                            ? 'text-[#F6D79A] hover:text-white'
                            : 'text-[#95B2A8]'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <span
                        className={`grid h-7 w-7 flex-none place-items-center rounded-full border text-[11px] ${
                          active
                            ? 'border-[#A6D9C8] bg-[#A6D9C8] font-bold text-[#133D31]'
                            : isDone
                              ? 'border-[#438B79] bg-[#266458] text-white'
                              : isOtpPending
                                ? 'border-[#E6B85C] bg-[#5C4315] font-bold text-[#FCE3AF]'
                                : 'border-white/25 text-[#B7CEC6]'
                        }`}
                      >
                        {isDone ? '✓' : isOtpPending ? '!' : item.num}
                      </span>
                      <span>{item.title}</span>
                    </span>
                    {isOtpPending && !active && (
                      <span className="rounded-full bg-[#5C4315] px-2 py-0.5 text-[10px] font-semibold text-[#FCE3AF]">
                        OTP pending
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="mt-5 border-t border-white/15 pt-4 text-[12px] leading-relaxed text-[#C6D9D1]">
            <strong className="block text-white">KYC verification &amp; activation</strong>
            Account activation follows mobile &amp; email verification, internal KYC review, and
            approval. Submitting this form does not automatically create an account.
          </div>
        </aside>

        {/* Form Panel */}
        <section
          ref={panelRef}
          aria-label="Partner KYC application wizard"
          className="overflow-hidden rounded-2xl border border-[#DCE5E1] bg-white shadow-sm"
        >
          {submittedResult ? (
            <div className="p-8 text-center md:p-12">
              <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#EAF4EF] text-[28px] font-bold text-[#176B60]">
                ✓
              </div>
              <h2 className="mt-5 font-brand-serif text-[28px] font-semibold text-[#0E1F1A]">
                Application submitted for KYC review
              </h2>
              <p className="mx-auto mt-3 max-w-[540px] text-[15px] leading-relaxed text-[#465E57]">
                Your {submittedResult.roleTrack === 'BUILDER' ? 'Builder' : 'Agent'} onboarding
                application has been recorded. Your account is <strong>not active yet</strong> —
                access to My Properties follows internal KYC approval and an official activation
                invitation from Odibrick.
              </p>
              <div className="mx-auto mt-6 max-w-[380px] rounded-xl border border-[#C6D4CE] bg-[#F7FAF8] px-5 py-4">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-[#5B6B63]">
                  Application Reference
                </span>
                <strong className="mt-1 block font-mono text-[20px] text-[#133D31]">
                  {submittedResult.referenceCode}
                </strong>
              </div>
              <div className="mt-7 flex flex-wrap justify-center gap-3">
                <Link
                  href="/"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#C6D4CE] bg-white px-5 text-[14px] font-medium text-[#133D31] hover:bg-[#F2F6F3]"
                >
                  Return to Partner Programme
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate autoComplete="off">
              <div className="p-6 md:p-9">
                {/* Progress — distinguishes current step from actual completed/verified sections */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-semibold text-[#5B6B63]">
                  <span>
                    STEP {step + 1} OF {STEPS.length} · {STEPS[step].title.toUpperCase()}
                  </span>
                  <span className="flex items-center gap-2">
                    {!bothContactsVerified && step > 0 && (
                      <span className="rounded-full bg-[#F5EBD6] px-2.5 py-0.5 text-[11px] font-semibold text-[#7A5413]">
                        Contact OTP pending
                      </span>
                    )}
                    <span>
                      {completedSectionCount} of {STEPS.length} sections ready ({verifiedPct}%)
                    </span>
                  </span>
                </div>
                <div
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E8EFEB]"
                  role="progressbar"
                  aria-label="KYC application completion"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={verifiedPct}
                >
                  <div
                    className="h-full rounded-full bg-[#176B60] transition-all duration-200"
                    style={{ width: `${verifiedPct}%` }}
                  />
                </div>

                {/* STEP 1: Partner Info & Contact OTP */}
                {step === 0 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Partner information &amp; contact verification
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Confirm your partner role, enter your details, and verify both mobile and
                        business email before submission.
                      </p>
                    </div>

                    <fieldset>
                      <legend className={labelClass}>
                        Apply as <span className="text-[#176B60]">*</span>
                      </legend>
                      <div className="mt-2 grid gap-3 sm:grid-cols-2">
                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${
                            form.role === 'AGENT'
                              ? 'border-[#176B60] bg-[#EAF4EF]'
                              : 'border-[#DCE5E1] bg-white hover:bg-[#FAFBF9]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="role"
                            value="AGENT"
                            checked={form.role === 'AGENT'}
                            onChange={() => requestRoleChange('AGENT')}
                            className="mt-1 accent-[#176B60]"
                          />
                          <span>
                            <strong className="block text-[14px] text-[#0E1F1A]">
                              Agent / Broker
                            </strong>
                            <small className="block text-[12px] text-[#5B6B63]">
                              Individual agent or real estate agency
                            </small>
                          </span>
                        </label>

                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${
                            form.role === 'BUILDER'
                              ? 'border-[#176B60] bg-[#EAF4EF]'
                              : 'border-[#DCE5E1] bg-white hover:bg-[#FAFBF9]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="role"
                            value="BUILDER"
                            checked={form.role === 'BUILDER'}
                            onChange={() => requestRoleChange('BUILDER')}
                            className="mt-1 accent-[#176B60]"
                          />
                          <span>
                            <strong className="block text-[14px] text-[#0E1F1A]">
                              Builder / Developer
                            </strong>
                            <small className="block text-[12px] text-[#5B6B63]">
                              Promoter or development company
                            </small>
                          </span>
                        </label>
                      </div>
                      {pendingRoleSwitch && (
                        <div
                          role="alert"
                          className="mt-3 rounded-xl border border-[#E5C98B] bg-[#FCF7EC] p-3.5 text-[12.5px] text-[#6B4A10]"
                        >
                          <p className="font-semibold">
                            Switch to {pendingRoleSwitch === 'BUILDER' ? 'Builder / Developer' : 'Agent / Broker'}?
                          </p>
                          <p className="mt-1">
                            Switching partner tracks clears regulatory details, uploaded documents,
                            and contact verifications for this session.
                          </p>
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={confirmRoleSwitch}
                              className="inline-flex min-h-[34px] items-center rounded-lg bg-[#133D31] px-3.5 text-[12px] font-semibold text-white hover:bg-[#0B2A21]"
                            >
                              Confirm switch
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingRoleSwitch(null)}
                              className="inline-flex min-h-[34px] items-center rounded-lg border border-[#C6D4CE] bg-white px-3.5 text-[12px] font-medium text-[#0E1F1A] hover:bg-[#F2F6F3]"
                            >
                              Keep current track
                            </button>
                          </div>
                        </div>
                      )}
                    </fieldset>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="fullName" className={labelClass}>
                          Full legal name <span className="text-[#176B60]">*</span>
                        </label>
                        <input
                          id="fullName"
                          type="text"
                          required
                          maxLength={120}
                          value={form.fullName}
                          onChange={(e) => updateField('fullName', e.target.value)}
                          placeholder="As per identity document"
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label htmlFor="designation" className={labelClass}>
                          Designation
                        </label>
                        <input
                          id="designation"
                          type="text"
                          maxLength={100}
                          value={form.designation}
                          onChange={(e) => updateField('designation', e.target.value)}
                          placeholder="e.g. Proprietor, Director"
                          className={inputClass}
                        />
                      </div>
                    </div>

                    {/* Mobile + Firebase OTP */}
                    <div className="space-y-2.5">
                      <div>
                        <label htmlFor="mobile" className={labelClass}>
                          Indian mobile number (+91) <span className="text-[#176B60]">*</span>
                        </label>
                        <input
                          id="mobile"
                          type="tel"
                          inputMode="tel"
                          required
                          value={form.mobile}
                          onChange={(e) => updateField('mobile', e.target.value)}
                          placeholder="+91 9876543210"
                          className={inputClass}
                        />
                        <span className="mt-1 block text-[11.5px] text-[#5B6B63]">
                          Indian 10-digit mobile number (+91 optional). Changing this number
                          invalidates previous verification.
                        </span>
                      </div>

                      <label className="flex cursor-pointer items-start gap-2 text-[12px] text-[#38524F]">
                        <input
                          type="checkbox"
                          checked={form.firebaseConsentAccepted}
                          onChange={(e) => updateField('firebaseConsentAccepted', e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#176B60]"
                        />
                        <span>
                          I consent to sending my mobile number to Google Firebase Phone
                          Authentication strictly for SMS OTP verification.
                        </span>
                      </label>

                      <ContactOtpPanel
                        idPrefix="mobile"
                        channelLabel="Mobile OTP Verification"
                        helperText="6-digit SMS code sent to your Indian (+91) mobile number."
                        targetValue={form.mobile}
                        targetValid={mobileValid}
                        canSend={mobileValid && form.firebaseConsentAccepted}
                        otpStatus={mobileOtpStatus}
                        codeInput={mobileOtpCode}
                        countdownSeconds={mobileCooldown}
                        busy={mobileBusy}
                        feedback={mobileFeedback}
                        feedbackKind={mobileFeedbackKind}
                        onCodeChange={setMobileOtpCode}
                        onSendClick={() => void handleSendMobileOtp()}
                        onVerifyClick={() => void handleVerifyMobileOtp()}
                        onResendClick={() => void handleSendMobileOtp()}
                      />
                    </div>

                    {/* Email + Brevo OTP */}
                    <div className="space-y-2.5">
                      <div>
                        <label htmlFor="email" className={labelClass}>
                          Business email <span className="text-[#176B60]">*</span>
                        </label>
                        <input
                          id="email"
                          type="email"
                          required
                          maxLength={150}
                          value={form.email}
                          onChange={(e) => updateField('email', e.target.value)}
                          placeholder="name@company.com"
                          className={inputClass}
                        />
                        <span className="mt-1 block text-[11.5px] text-[#5B6B63]">
                          Used for application status updates and your official activation link.
                          Changing this email resets verification.
                        </span>
                      </div>
                      <ContactOtpPanel
                        idPrefix="email"
                        channelLabel="Email OTP Verification"
                        helperText="6-digit verification code sent to your business email (valid 5 minutes)."
                        targetValue={form.email}
                        targetValid={emailValid}
                        canSend={emailValid}
                        otpStatus={emailOtpStatus}
                        codeInput={emailOtpCode}
                        countdownSeconds={emailCooldown}
                        busy={emailBusy}
                        feedback={emailFeedback}
                        feedbackKind={emailFeedbackKind}
                        onCodeChange={setEmailOtpCode}
                        onSendClick={() => void handleSendEmailOtp()}
                        onVerifyClick={() => void handleVerifyEmailOtp()}
                        onResendClick={() => void handleSendEmailOtp()}
                      />
                    </div>

                    <div>
                      <label htmlFor="contactAddress" className={labelClass}>
                        Correspondence address <span className="text-[#176B60]">*</span>
                      </label>
                      <textarea
                        id="contactAddress"
                        rows={3}
                        required
                        maxLength={500}
                        value={form.contactAddress}
                        onChange={(e) => updateField('contactAddress', e.target.value)}
                        placeholder="Street, locality, city, state, PIN code"
                        className={inputClass}
                      />
                    </div>
                  </div>
                )}

                {/* STEP 2: Business Profile */}
                {step === 1 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Business profile
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Provide your registered business and tax details where applicable.
                      </p>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label htmlFor="businessName" className={labelClass}>
                          {isBuilder ? 'Builder / developer company name' : 'Agency / business name'}
                        </label>
                        <input
                          id="businessName"
                          type="text"
                          maxLength={150}
                          value={form.businessName}
                          onChange={(e) => updateField('businessName', e.target.value)}
                          placeholder="Registered or trading name"
                          className={inputClass}
                        />
                      </div>

                      <div>
                        <label htmlFor="entity" className={labelClass}>
                          Business constitution <span className="text-[#176B60]">*</span>
                        </label>
                        <select
                          id="entity"
                          required
                          value={form.entity}
                          onChange={(e) => updateField('entity', e.target.value)}
                          className={inputClass}
                        >
                          <option value="">Select type</option>
                          {ENTITY_TYPES.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="registration" className={labelClass}>
                          CIN / LLPIN / Firm registration no.
                        </label>
                        <input
                          id="registration"
                          type="text"
                          maxLength={50}
                          value={form.registration}
                          onChange={(e) => updateField('registration', e.target.value)}
                          placeholder="If applicable"
                          className={inputClass}
                        />
                      </div>

                      <div>
                        <label htmlFor="pan" className={labelClass}>
                          PAN (if needed for verification)
                        </label>
                        <input
                          id="pan"
                          type="text"
                          maxLength={10}
                          value={form.pan}
                          onChange={(e) => updateField('pan', e.target.value.toUpperCase())}
                          placeholder="ABCDE1234F"
                          className={`${inputClass} uppercase`}
                        />
                      </div>

                      <div>
                        <label htmlFor="gst" className={labelClass}>
                          GSTIN (if registered)
                        </label>
                        <input
                          id="gst"
                          type="text"
                          maxLength={15}
                          value={form.gst}
                          onChange={(e) => updateField('gst', e.target.value.toUpperCase())}
                          placeholder="15-character GSTIN"
                          className={`${inputClass} uppercase`}
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="office" className={labelClass}>
                          Office address
                        </label>
                        <textarea
                          id="office"
                          rows={3}
                          maxLength={500}
                          value={form.office}
                          onChange={(e) => updateField('office', e.target.value)}
                          placeholder="Registered or principal business address"
                          className={inputClass}
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor="website" className={labelClass}>
                          Business website
                        </label>
                        <input
                          id="website"
                          type="url"
                          maxLength={250}
                          value={form.website}
                          onChange={(e) => updateField('website', e.target.value)}
                          placeholder="https://example.com"
                          className={inputClass}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 3: Operating Details */}
                {step === 2 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Operating details
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Select your service locations and property listing categories.
                      </p>
                    </div>

                    <fieldset>
                      <legend className={labelClass}>
                        Operating cities <span className="text-[#176B60]">*</span>
                      </legend>
                      <div className="mt-2 flex flex-wrap gap-5">
                        {OPERATING_CITIES.map((city) => (
                          <label
                            key={city}
                            className="inline-flex cursor-pointer items-center gap-2 text-[14px]"
                          >
                            <input
                              type="checkbox"
                              checked={form.cities.includes(city)}
                              onChange={() => toggleMulti('cities', city)}
                              className="h-4 w-4 accent-[#176B60]"
                            />
                            <span>{city}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div>
                      <label htmlFor="localities" className={labelClass}>
                        Preferred localities
                      </label>
                      <textarea
                        id="localities"
                        rows={2}
                        maxLength={500}
                        value={form.localities}
                        onChange={(e) => updateField('localities', e.target.value)}
                        placeholder="e.g. Whitefield, Electronic City, Patia"
                        className={inputClass}
                      />
                    </div>

                    <fieldset>
                      <legend className={labelClass}>
                        Listing purposes <span className="text-[#176B60]">*</span>
                      </legend>
                      <div className="mt-2 flex flex-wrap gap-5">
                        {LISTING_CATEGORIES.map((cat) => (
                          <label
                            key={cat}
                            className="inline-flex cursor-pointer items-center gap-2 text-[14px]"
                          >
                            <input
                              type="checkbox"
                              checked={form.categories.includes(cat)}
                              onChange={() => toggleMulti('categories', cat)}
                              className="h-4 w-4 accent-[#176B60]"
                            />
                            <span>{cat}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="experience" className={labelClass}>
                          Years of experience
                        </label>
                        <input
                          id="experience"
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={form.experience}
                          onChange={(e) => updateField('experience', e.target.value)}
                          placeholder="e.g. 5"
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label htmlFor="listings" className={labelClass}>
                          Approximate number of active listings
                        </label>
                        <input
                          id="listings"
                          type="number"
                          min={0}
                          step={1}
                          value={form.listings}
                          onChange={(e) => updateField('listings', e.target.value)}
                          placeholder="e.g. 25"
                          className={inputClass}
                        />
                      </div>
                    </div>

                    <div>
                      <label htmlFor="notes" className={labelClass}>
                        Additional information
                      </label>
                      <textarea
                        id="notes"
                        rows={3}
                        maxLength={1000}
                        value={form.notes}
                        onChange={(e) => updateField('notes', e.target.value)}
                        placeholder="Tell us about your business"
                        className={inputClass}
                      />
                    </div>
                  </div>
                )}

                {/* STEP 4: Regulatory Details */}
                {step === 3 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Regulatory details
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Provide the applicable RERA information for your business activities.
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#D4E3DC] bg-[#F3F9F5] p-3.5 text-[12.5px] leading-relaxed text-[#34574E]">
                      Agent registration and project registration are separate. Requirements depend
                      on the relevant state, project, and activity. Odibrick’s KYC team verifies
                      applicability during onboarding.
                    </div>

                    <fieldset>
                      <legend className={labelClass}>
                        {isBuilder
                          ? 'Project RERA registration status'
                          : 'Agent RERA registration status'}{' '}
                        <span className="text-[#176B60]">*</span>
                      </legend>
                      <div className="mt-2.5 flex flex-wrap gap-5">
                        {(
                          [
                            ['Registered', 'Registered'],
                            ['Pending', 'Application pending'],
                            ['Not applicable / not registered', 'Not applicable / not registered'],
                          ] as const
                        ).map(([val, label]) => (
                          <label
                            key={val}
                            className="inline-flex cursor-pointer items-center gap-2 text-[14px]"
                          >
                            <input
                              type="radio"
                              name="reraStatus"
                              value={val}
                              checked={form.reraStatus === val}
                              onChange={() => updateField('reraStatus', val)}
                              className="accent-[#176B60]"
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    {isReraRegistered && (
                      <div className="grid gap-4 rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4 sm:grid-cols-2">
                        <div>
                          <label htmlFor="reraNo" className={labelClass}>
                            {isBuilder
                              ? 'Project RERA registration number'
                              : 'Agent RERA registration number'}{' '}
                            <span className="text-[#176B60]">*</span>
                          </label>
                          <input
                            id="reraNo"
                            type="text"
                            required
                            maxLength={100}
                            value={form.reraNo}
                            onChange={(e) => updateField('reraNo', e.target.value)}
                            className={inputClass}
                          />
                        </div>
                        <div>
                          <label htmlFor="reraState" className={labelClass}>
                            Issuing state <span className="text-[#176B60]">*</span>
                          </label>
                          <select
                            id="reraState"
                            required
                            value={form.reraState}
                            onChange={(e) => updateField('reraState', e.target.value)}
                            className={inputClass}
                          >
                            <option value="">Select state</option>
                            <option value="Karnataka">Karnataka</option>
                            <option value="Odisha">Odisha</option>
                            <option value="Other">Other</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="reraExpiry" className={labelClass}>
                            Registration validity / expiry
                          </label>
                          <input
                            id="reraExpiry"
                            type="date"
                            value={form.reraExpiry}
                            onChange={(e) => updateField('reraExpiry', e.target.value)}
                            className={inputClass}
                          />
                        </div>
                        <div>
                          <label htmlFor="extraRera" className={labelClass}>
                            Additional registration numbers
                          </label>
                          <input
                            id="extraRera"
                            type="text"
                            maxLength={300}
                            value={form.extraRera}
                            onChange={(e) => updateField('extraRera', e.target.value)}
                            placeholder="If operating in multiple states/projects"
                            className={inputClass}
                          />
                        </div>
                      </div>
                    )}

                    {needsReraExplanation && (
                      <div>
                        <label htmlFor="reraExplanation" className={labelClass}>
                          Application reference or explanation{' '}
                          <span className="text-[#176B60]">*</span>
                        </label>
                        <textarea
                          id="reraExplanation"
                          rows={3}
                          required
                          maxLength={500}
                          value={form.reraExplanation}
                          onChange={(e) => updateField('reraExplanation', e.target.value)}
                          placeholder="Explain pending status or why registration is not applicable"
                          className={inputClass}
                        />
                      </div>
                    )}

                    {isBuilder && (
                      <div>
                        <label htmlFor="project" className={labelClass}>
                          Project name(s) <span className="text-[#176B60]">*</span>
                        </label>
                        <textarea
                          id="project"
                          rows={2}
                          required
                          maxLength={500}
                          value={form.project}
                          onChange={(e) => updateField('project', e.target.value)}
                          placeholder="Enter project name(s)"
                          className={inputClass}
                        />
                      </div>
                    )}

                    <div>
                      <label htmlFor="authority" className={labelClass}>
                        {isBuilder
                          ? 'Promoter / authorised signatory details'
                          : 'Owner / agency authorisation details'}
                      </label>
                      <textarea
                        id="authority"
                        rows={3}
                        maxLength={500}
                        value={form.authority}
                        onChange={(e) => updateField('authority', e.target.value)}
                        placeholder="Authorisation or representative details, if applicable"
                        className={inputClass}
                      />
                    </div>
                  </div>
                )}

                {/* STEP 5: Supporting Documents */}
                {step === 4 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Supporting documents
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Upload required supporting documents individually (PDF, JPG, JPEG, or PNG;
                        max 4 MiB per file).
                      </p>
                    </div>

                    <div className="rounded-xl border border-[#D4E3DC] bg-[#F3F9F5] p-3.5 text-[12.5px] leading-relaxed text-[#34574E]">
                      Documents are stored privately in an isolated KYC vault separate from property
                      photographs and retained in quarantine until security screening completes.
                    </div>

                    <div>
                      <label htmlFor="idType" className={labelClass}>
                        Identity proof type <span className="text-[#176B60]">*</span>
                      </label>
                      <select
                        id="idType"
                        required
                        value={form.idType}
                        onChange={(e) => updateField('idType', e.target.value)}
                        className={inputClass}
                      >
                        <option value="">Select identity proof</option>
                        {ID_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      {[
                        {
                          id: 'identityFile',
                          label: 'Identity proof',
                          hint: 'Government-issued photo ID matching your selected ID type',
                          required: true,
                        },
                        {
                          id: 'addressFile',
                          label: 'Address proof',
                          hint: 'Recent utility bill, bank statement, or official address document',
                          required: true,
                        },
                        {
                          id: 'panFile',
                          label: 'PAN card copy',
                          hint: 'Individual or business PAN card if applicable',
                          required: false,
                        },
                        {
                          id: 'gstFile',
                          label: 'GST certificate',
                          hint: 'Upload if your agency or company is GST registered',
                          required: false,
                        },
                        {
                          id: 'companyFile',
                          label: isBuilder
                            ? 'Company / incorporation certificate'
                            : 'Business registration',
                          hint: isBuilder
                            ? 'COI, LLP agreement, or firm registration certificate'
                            : 'Shop & Establishment, partnership deed, or COI (if applicable)',
                          required: false,
                        },
                        ...(isReraRegistered
                          ? [
                              {
                                id: 'reraFile',
                                label: isBuilder
                                  ? 'Project RERA certificate'
                                  : 'Agent RERA certificate',
                                hint: 'Copy of valid state RERA registration certificate',
                                required: true,
                              },
                            ]
                          : []),
                        {
                          id: 'authFile',
                          label: 'Authorisation letter / supporting documents',
                          hint: 'Board resolution or signatory authorisation letter, if applicable',
                          required: false,
                          full: true,
                        },
                      ].map((slot) => {
                        const uploaded = uploadedDocs[slot.id];
                        const isUploading = uploadingSlot === slot.id;
                        const errText = fileErrors[slot.id];
                        return (
                          <div
                            key={slot.id}
                            className={`flex flex-col justify-between rounded-xl border p-4 transition-colors ${
                              errText
                                ? 'border-[#E5B8B3] bg-[#FDF7F6]'
                                : uploaded
                                  ? 'border-[#A7D3BE] bg-[#F2FAF5]'
                                  : 'border-dashed border-[#A7BCB3] bg-[#FAFCFB] hover:border-[#176B60]'
                            } ${slot.full ? 'sm:col-span-2' : ''}`}
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2">
                                <span className="text-[13.5px] font-semibold text-[#0E1F1A]">
                                  {slot.label}
                                  {slot.required && <span className="ml-0.5 text-[#176B60]">*</span>}
                                </span>
                                <span
                                  className={`flex-none rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                                    slot.required
                                      ? 'bg-[#E3EFEA] text-[#133D31]'
                                      : 'bg-[#EEF2F0] text-[#5B6B63]'
                                  }`}
                                >
                                  {slot.required ? 'Required' : 'Optional'}
                                </span>
                              </div>
                              <p className="mt-1 text-[12px] leading-relaxed text-[#5B6B63]">
                                {slot.hint}
                              </p>
                              <p className="mt-1 text-[11px] font-medium text-[#6C7F78]">
                                PDF, JPG, JPEG, or PNG · Max 4 MiB
                              </p>
                            </div>

                            <input
                              id={slot.id}
                              type="file"
                              accept=".pdf,.jpg,.jpeg,.png"
                              disabled={isUploading}
                              onChange={(e) => void handleFileUpload(slot.id, e)}
                              className="sr-only"
                            />

                            <div className="mt-3.5">
                              {isUploading ? (
                                <div className="flex items-center gap-2 rounded-lg border border-[#C6DCEB] bg-[#F0F7FC] px-3 py-2 text-[12px] font-medium text-[#2C5A78]">
                                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#2C5A78]" />
                                  Uploading securely…
                                </div>
                              ) : uploaded ? (
                                <div className="rounded-lg border border-[#B8DEC9] bg-white px-3 py-2.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-[12.5px] font-semibold text-[#11574E]">
                                      {uploaded.filename}
                                    </span>
                                    <span className="flex-none rounded-full bg-[#D6F0E3] px-2 py-0.5 text-[10.5px] font-semibold text-[#11574E]">
                                      {uploaded.scanStatus || uploaded.status}
                                    </span>
                                  </div>
                                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[#5B6B63]">
                                    <span>{formatFileSize(uploaded.sizeBytes)}</span>
                                    <div className="flex items-center gap-3">
                                      <label
                                        htmlFor={slot.id}
                                        className="cursor-pointer font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                                      >
                                        Replace
                                      </label>
                                      <button
                                        type="button"
                                        onClick={() => void handleRemoveDoc(slot.id)}
                                        className="font-semibold text-[#9B3B2E] underline underline-offset-2 hover:text-[#78291E]"
                                      >
                                        Remove
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <label
                                  htmlFor={slot.id}
                                  className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#C6D4CE] bg-white px-3.5 text-[12.5px] font-semibold text-[#133D31] shadow-xs transition-colors hover:border-[#133D31] hover:bg-[#EAF1EE]"
                                >
                                  <svg
                                    viewBox="0 0 20 20"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.75"
                                    className="h-4 w-4"
                                    aria-hidden="true"
                                  >
                                    <path
                                      d="M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 14.5v1A1.5 1.5 0 005.5 17h9a1.5 1.5 0 001.5-1.5v-1"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                  Browse files
                                </label>
                              )}

                              {errText && (
                                <p className="mt-2 text-[12px] font-medium text-[#9B3B2E]" role="alert">
                                  {errText}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* STEP 6: Review & Declaration */}
                {step === 5 && (
                  <div className="mt-7 space-y-5">
                    <div>
                      <h2 className="font-brand-serif text-[26px] font-semibold text-[#0E1F1A]">
                        Review &amp; declaration
                      </h2>
                      <p className="mt-1 text-[14px] text-[#5B6B63]">
                        Confirm your application summary and complete the onboarding declaration.
                      </p>
                    </div>

                    {/* Readiness status summary */}
                    <div
                      className={`rounded-xl border p-4 ${
                        readyToSubmit
                          ? 'border-[#B8DEC9] bg-[#EAF6EF]'
                          : 'border-[#E5C98B] bg-[#FCF7EC]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p
                            className={`text-[13.5px] font-semibold ${
                              readyToSubmit ? 'text-[#11574E]' : 'text-[#6B4A10]'
                            }`}
                          >
                            {readyToSubmit
                              ? 'Application ready for submission'
                              : !bothContactsVerified
                                ? 'Contact verification pending before submission'
                                : 'Complete declaration and signatory details below'}
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#465E57]">
                            Details entered · Mobile:{' '}
                            <strong>{mobileOtpStatus === 'verified' ? 'Verified' : 'Pending'}</strong>{' '}
                            · Email:{' '}
                            <strong>{emailOtpStatus === 'verified' ? 'Verified' : 'Pending'}</strong>{' '}
                            · Documents uploaded: <strong>{uploadedDocCount}</strong>
                          </p>
                        </div>
                        {!bothContactsVerified && (
                          <button
                            type="button"
                            onClick={() => goToStep(0)}
                            className="inline-flex min-h-[36px] items-center justify-center rounded-lg bg-[#133D31] px-3.5 text-[12px] font-semibold text-white hover:bg-[#0B2A21]"
                          >
                            Verify contacts in Step 1 →
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Section-by-section summary with direct Edit buttons */}
                    <div className="space-y-3">
                      <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4">
                        <div className="flex items-center justify-between gap-2 border-b border-[#E5ECE9] pb-2.5">
                          <h3 className="text-[13px] font-semibold text-[#0E1F1A]">
                            1. Partner &amp; contact verification
                          </h3>
                          <button
                            type="button"
                            onClick={() => goToStep(0)}
                            className="text-[12px] font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                          >
                            Edit
                          </button>
                        </div>
                        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-[180px_1fr]">
                          <dt className="text-[#5B6B63]">Partner track</dt>
                          <dd className="font-semibold text-[#0E1F1A]">
                            {isBuilder ? 'Builder / Developer' : 'Agent / Broker'}
                          </dd>
                          <dt className="text-[#5B6B63]">Applicant</dt>
                          <dd className="font-semibold text-[#0E1F1A]">{form.fullName || '—'}</dd>
                          <dt className="text-[#5B6B63]">Mobile OTP</dt>
                          <dd
                            className={`font-semibold ${
                              mobileOtpStatus === 'verified' ? 'text-[#11574E]' : 'text-[#9B3B2E]'
                            }`}
                          >
                            {mobileOtpStatus === 'verified' ? (
                              `Verified (${form.mobile})`
                            ) : (
                              <button
                                type="button"
                                onClick={() => goToStep(0)}
                                className="text-left font-semibold text-[#9B3B2E] underline underline-offset-2 hover:text-[#78291E]"
                              >
                                Not verified — verify in Step 1
                              </button>
                            )}
                          </dd>
                          <dt className="text-[#5B6B63]">Email OTP</dt>
                          <dd
                            className={`font-semibold ${
                              emailOtpStatus === 'verified' ? 'text-[#11574E]' : 'text-[#9B3B2E]'
                            }`}
                          >
                            {emailOtpStatus === 'verified' ? (
                              `Verified (${form.email})`
                            ) : (
                              <button
                                type="button"
                                onClick={() => goToStep(0)}
                                className="text-left font-semibold text-[#9B3B2E] underline underline-offset-2 hover:text-[#78291E]"
                              >
                                Not verified — verify in Step 1
                              </button>
                            )}
                          </dd>
                        </dl>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4">
                          <div className="flex items-center justify-between gap-2 border-b border-[#E5ECE9] pb-2">
                            <h3 className="text-[13px] font-semibold text-[#0E1F1A]">
                              2. Business profile
                            </h3>
                            <button
                              type="button"
                              onClick={() => goToStep(1)}
                              className="text-[12px] font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                            >
                              Edit
                            </button>
                          </div>
                          <p className="mt-2.5 text-[13px] font-semibold text-[#0E1F1A]">
                            {form.businessName || 'Individual / not provided'}
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#5B6B63]">
                            {form.entity || 'Constitution not selected'}
                            {form.pan ? ` · PAN: ${form.pan}` : ''}
                          </p>
                        </div>

                        <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4">
                          <div className="flex items-center justify-between gap-2 border-b border-[#E5ECE9] pb-2">
                            <h3 className="text-[13px] font-semibold text-[#0E1F1A]">
                              3. Operating details
                            </h3>
                            <button
                              type="button"
                              onClick={() => goToStep(2)}
                              className="text-[12px] font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                            >
                              Edit
                            </button>
                          </div>
                          <p className="mt-2.5 text-[13px] font-semibold text-[#0E1F1A]">
                            {form.cities.join(', ') || 'No cities selected'}
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#5B6B63]">
                            {form.categories.join(', ') || 'No categories selected'}
                          </p>
                        </div>

                        <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4">
                          <div className="flex items-center justify-between gap-2 border-b border-[#E5ECE9] pb-2">
                            <h3 className="text-[13px] font-semibold text-[#0E1F1A]">
                              4. Regulatory details
                            </h3>
                            <button
                              type="button"
                              onClick={() => goToStep(3)}
                              className="text-[12px] font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                            >
                              Edit
                            </button>
                          </div>
                          <p className="mt-2.5 text-[13px] font-semibold text-[#0E1F1A]">
                            RERA: {form.reraStatus || 'Not selected'}
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#5B6B63]">
                            {isReraRegistered
                              ? `${form.reraNo || '—'} (${form.reraState || '—'})`
                              : form.reraExplanation || 'Explanation pending'}
                            {isBuilder && form.project ? ` · Project: ${form.project}` : ''}
                          </p>
                        </div>

                        <div className="rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4">
                          <div className="flex items-center justify-between gap-2 border-b border-[#E5ECE9] pb-2">
                            <h3 className="text-[13px] font-semibold text-[#0E1F1A]">
                              5. Supporting documents
                            </h3>
                            <button
                              type="button"
                              onClick={() => goToStep(4)}
                              className="text-[12px] font-semibold text-[#133D31] underline underline-offset-2 hover:text-[#0B2A21]"
                            >
                              Edit
                            </button>
                          </div>
                          <p className="mt-2.5 text-[13px] font-semibold text-[#0E1F1A]">
                            {uploadedDocCount} file(s) uploaded
                          </p>
                          <p className="mt-0.5 text-[12px] text-[#5B6B63]">
                            ID type: {form.idType || 'Not selected'}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div>
                      <strong className="text-[14px] text-[#0E1F1A]">Applicant declaration</strong>
                      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[13px] text-[#38524F]">
                        <li>
                          I confirm that the information and documents provided are accurate to the
                          best of my knowledge.
                        </li>
                        <li>
                          I confirm that I have the necessary authority to act on behalf of my
                          business and to list properties that I am authorised to represent.
                        </li>
                        <li>
                          I agree to comply with applicable laws and Odibrick’s published partner
                          terms once supplied.
                        </li>
                        <li>
                          I understand that onboarding is subject to internal KYC review and
                          administrator approval, and does not automatically create an account or
                          approve any individual property or project.
                        </li>
                      </ol>
                    </div>

                    <div className="rounded-xl border border-[#D4E3DC] bg-[#F3F9F5] p-3.5 text-[12.5px] leading-relaxed text-[#34574E]">
                      <strong>Privacy notice:</strong> Odibrick processes KYC information strictly
                      for partner verification, account governance, and regulatory compliance.
                    </div>

                    <div className="space-y-2.5">
                      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
                        <input
                          type="checkbox"
                          checked={form.declare}
                          onChange={(e) => updateField('declare', e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#176B60]"
                        />
                        <span>I confirm the above applicant declaration. *</span>
                      </label>
                      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
                        <input
                          type="checkbox"
                          checked={form.consent}
                          onChange={(e) => updateField('consent', e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#176B60]"
                        />
                        <span>I acknowledge the privacy notice. *</span>
                      </label>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="signName" className={labelClass}>
                          Applicant / authorised signatory name{' '}
                          <span className="text-[#176B60]">*</span>
                        </label>
                        <input
                          id="signName"
                          type="text"
                          maxLength={120}
                          value={form.signName}
                          onChange={(e) => updateField('signName', e.target.value)}
                          placeholder="Type full name"
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label htmlFor="signDate" className={labelClass}>
                          Date <span className="text-[#176B60]">*</span>
                        </label>
                        <input
                          id="signDate"
                          type="date"
                          value={form.signDate}
                          onChange={(e) => updateField('signDate', e.target.value)}
                          className={inputClass}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {stepError && (
                  <div
                    role="alert"
                    className="mt-5 rounded-lg border border-[#E5B8B3] bg-[#FDF3F2] px-4 py-3 text-[13px] text-[#9B3B2E]"
                  >
                    {stepError}
                  </div>
                )}
              </div>

              {/* Footer Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#DCE5E1] bg-[#FCFDFC] px-6 py-4 md:px-9">
                <button
                  type="button"
                  disabled={step === 0}
                  onClick={() => goToStep(step - 1)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#DCE5E1] bg-white px-5 text-[14px] font-semibold text-[#0E1F1A] hover:bg-[#F2F6F3] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  ← Back
                </button>

                <div className="flex flex-wrap items-center gap-3">
                  <Link
                    href="/login"
                    className="text-[13px] font-medium text-[#465E57] underline-offset-4 hover:text-[#133D31] hover:underline"
                  >
                    Already approved? Partner Login
                  </Link>

                  {step < STEPS.length - 1 ? (
                    <button
                      type="button"
                      onClick={handleNext}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#133D31] px-6 text-[14px] font-semibold text-white hover:bg-[#0B2A21]"
                    >
                      Continue →
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={submitting || !bothContactsVerified}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#133D31] px-6 text-[14px] font-semibold text-white hover:bg-[#0B2A21] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {submitting ? 'Submitting…' : 'Submit Partner Application'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </section>
      </main>

      <PartnerOnboardingFooter />
    </div>
  );
}
