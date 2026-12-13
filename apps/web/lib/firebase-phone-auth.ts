'use client';

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signOut,
  type ConfirmationResult,
  type Auth,
} from 'firebase/auth';

const INDIAN_E164_RE = /^\+91[6-9]\d{9}$/;

export function normalizeIndianMobileE164(raw: string): string | null {
  const cleaned = String(raw ?? '').replace(/[\s\-()]/g, '').trim();
  if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  if (INDIAN_E164_RE.test(cleaned)) return cleaned;
  return null;
}

export function isFirebaseWebConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID &&
      process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  );
}

let emulatorConnected = false;
let activeRecaptchaVerifier: RecaptchaVerifier | null = null;

function getFirebaseClientAuth(): Auth {
  if (!isFirebaseWebConfigured()) {
    throw new Error(
      'Firebase phone verification is not configured in this environment. Set NEXT_PUBLIC_FIREBASE_* variables or connect the Firebase Auth Emulator.',
    );
  }
  const appName = 'odibrick-partner-phone-verify';
  const existing = getApps().find((a: FirebaseApp) => a.name === appName);
  const app =
    existing ??
    initializeApp(
      {
        apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
        projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
      },
      appName,
    );

  const auth = getAuth(app);
  const emulatorHost = (process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST ?? '').trim();
  if (emulatorHost && !emulatorConnected && process.env.NODE_ENV !== 'production') {
    const url = emulatorHost.startsWith('http') ? emulatorHost : `http://${emulatorHost}`;
    connectAuthEmulator(auth, url, { disableWarnings: true });
    emulatorConnected = true;
  }
  return auth;
}

export function mapFirebasePhoneError(err: any): string {
  const code = String(err?.code ?? '');
  if (code === 'auth/invalid-verification-code') return 'Invalid 6-digit OTP code. Please check and try again.';
  if (code === 'auth/code-expired') return 'This OTP code has expired. Please request a new OTP.';
  if (code === 'auth/too-many-requests') return 'Too many OTP attempts. Please wait before trying again.';
  if (code === 'auth/quota-exceeded') return 'SMS verification quota exceeded temporarily. Please try again later.';
  if (code === 'auth/captcha-check-failed') return 'reCAPTCHA check failed. Please retry.';
  return err?.message || 'Unable to complete mobile verification. Please try again.';
}

export async function requestFirebasePhoneOtp(
  mobileRaw: string,
  recaptchaContainerId: string,
): Promise<ConfirmationResult> {
  const e164 = normalizeIndianMobileE164(mobileRaw);
  if (!e164) {
    throw new Error('Enter a valid Indian (+91) 10-digit mobile number.');
  }
  const auth = getFirebaseClientAuth();
  if (activeRecaptchaVerifier) {
    try {
      activeRecaptchaVerifier.clear();
    } catch {
      // ignore cleanup error
    }
    activeRecaptchaVerifier = null;
  }
  if (typeof document !== 'undefined') {
    const host = document.getElementById(recaptchaContainerId);
    if (host) host.innerHTML = '';
  }
  const verifier = new RecaptchaVerifier(auth, recaptchaContainerId, { size: 'invisible' });
  activeRecaptchaVerifier = verifier;
  try {
    return await signInWithPhoneNumber(auth, e164, verifier);
  } catch (err) {
    try {
      verifier.clear();
    } catch {
      // ignore cleanup error
    }
    if (activeRecaptchaVerifier === verifier) activeRecaptchaVerifier = null;
    throw new Error(mapFirebasePhoneError(err));
  }
}

export async function confirmFirebasePhoneOtpAndGetToken(
  confirmation: ConfirmationResult,
  code: string,
): Promise<string> {
  try {
    const credential = await confirmation.confirm(code);
    const idToken = await credential.user.getIdToken(true);
    // Do not persist Firebase browser auth state longer than necessary
    await signOut(getFirebaseClientAuth()).catch(() => undefined);
    return idToken;
  } catch (err) {
    throw new Error(mapFirebasePhoneError(err));
  }
}
