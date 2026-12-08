# Odibrick Partner Onboarding — Firebase Mobile OTP Handover

**Target Feature Branch**: `feat/phase9-firebase-otp`
**Integration Target Branch**: `feat/phase9-partner-kyc-onboarding` (Pull Request required; never merge directly into `main`)
**Scope**: Mobile phone OTP verification strictly for pre-account Agent & Builder KYC onboarding.

> **Architectural Invariant**: Firebase Authentication is used **exclusively** as a mobile phone-number verification mechanism. It must **never** create an Odibrick `users` row, assign `AGENT`/`BUILDER` roles, issue Odibrick JWT cookies (`odb_at`/`odb_rt`), or grant `My Properties` access. Do **not** enable Firebase Hosting, Firestore, Realtime Database, Firebase Storage, or Cloud Functions.

---

## 1. Current Implementation Status (Implemented vs Pending)

### Already Implemented & Verified Locally
- **Installed SDKs**:
  - Frontend (`apps/web/package.json`): `firebase` (`^13.4.0`) — modular `firebase/app` + `firebase/auth` only.
  - Backend (`apps/api/package.json`): `firebase-admin` (`^14.5.1`) — modular `firebase-admin/app` + `firebase-admin/auth`.
- **Frontend Wrapper** (`apps/web/lib/firebase-phone-auth.ts`):
  - Indian mobile E.164 normalization (`normalizeIndianMobileE164`, `+91[6-9]\d{9}`).
  - Invisible `RecaptchaVerifier` + `signInWithPhoneNumber`.
  - Emulator connection via `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` (non-production only).
  - Error mapping for invalid/expired OTP, too-many-requests, quota-exceeded, and reCAPTCHA failures.
  - Immediate `signOut(auth)` after extracting `idToken` so Firebase browser auth state is not persisted.
- **Wizard Step 1 UI** (`apps/web/components/partner-onboarding/partner-kyc-wizard.tsx`):
  - Explicit user consent checkbox required before sending mobile number to Firebase.
  - Send OTP, 6-digit OTP input, Verify, 60s resend cooldown, and backend-confirmed Verified badge.
  - Changing the mobile number immediately invalidates verification state.
- **Backend Verification & Replay Protection**:
  - `apps/api/src/modules/partner-onboarding/mobile-verification.provider.ts`: `MobileVerificationProvider`, `FirebaseMobileVerificationProvider`, `DisabledMobileVerificationProvider`, `validateDecodedFirebasePhoneClaims`.
  - `apps/api/src/modules/partner-onboarding/partner-onboarding.service.ts`: `verifyMobile()` + transactional MySQL replay lock in `partner_mobile_verification_replays` (migration `032`).
  - Verified locally against a disposable Docker MySQL 8.4 container and Docker Firebase Auth Emulator (`node:20-alpine` running `firebase-tools@13.31.1` on `127.0.0.1:9099`).

### Pending (Owned by Senior Developer on `feat/phase9-firebase-otp`)
- Provision separate Dev and Prod Firebase projects (no billing activated yet).
- Configure live Phone Authentication, authorized domains, India-only (`+91`) SMS region allowlist, Firebase App Check (reCAPTCHA Enterprise/v3), and Identity Platform SMS quotas/alerts.
- Execute real-device live SMS verification acceptance tests in the Dev Firebase project (and verify production token signature/revocation checks with real service-account credentials).
- Harden browser `RecaptchaVerifier` lifecycle across retries, network stalls, and component remounts if needed during real-browser testing.

---

## 2. Source File Paths & Ownership

### Owned Exclusively by Senior Developer (`feat/phase9-firebase-otp`)
- `apps/web/lib/firebase-phone-auth.ts`
- `apps/api/src/modules/partner-onboarding/mobile-verification.provider.ts`
- `docs/partner-onboarding/firebase-otp-handover.md`

### Shared Files Requiring Coordination Before Modification
- `apps/web/components/partner-onboarding/partner-kyc-wizard.tsx` (Step 1 Mobile OTP UI hooks)
- `apps/api/src/modules/partner-onboarding/partner-onboarding.service.ts` (`verifyMobile` & session binding)
- `apps/api/src/modules/partner-onboarding/partner-onboarding.controller.ts`
- `apps/api/src/modules/partner-onboarding/partner-onboarding.module.ts`
- `apps/api/src/config/configuration.ts`
- `package-lock.json`
- **Historical Migrations `001`–`033`**: **DO NOT MODIFY.** New migrations must be numbered centrally (`034+`) via coordination.

---

## 3. Provider Interface & API Endpoint Contracts

### `MobileVerificationProvider` Interface (`apps/api/src/modules/partner-onboarding/mobile-verification.provider.ts`)
```ts
export interface VerifiedMobileIdentity {
  uid: string;
  phoneNumber: string; // normalized E.164 (+91XXXXXXXXXX)
  authTimeSec: number;
  projectId: string;
  signInProvider: string;
  isEmulatorToken: boolean;
}

export interface MobileVerificationProvider {
  readonly name: string;
  verifyIdToken(idToken: string): Promise<VerifiedMobileIdentity>;
}
```
Do not break this interface without coordination with the platform-hardening track.

### Existing API Contract
1. **Create Scoped Application Session**:
   - `POST /api/partner-onboarding/sessions`
   - Body: `{ "roleTrack": "AGENT" | "BUILDER" }`
   - Sets `HttpOnly; SameSite=Lax; Secure (prod); Path=/api/partner-onboarding` cookie `odb_app_sid` (only `SHA-256(token)` stored in `partner_application_sessions`).
2. **Verify Mobile OTP Token**:
   - `POST /api/partner-onboarding/sessions/verify-mobile`
   - Requires valid `odb_app_sid` cookie + same-origin CSRF headers (`Origin`/`Sec-Fetch-Site`).
   - Body:
     ```json
     {
       "mobile": "+91 9876543210",
       "firebaseIdToken": "<Firebase ID token>",
       "firebaseConsentAccepted": true
     }
     ```
   - Response (`201`/`200`):
     ```json
     {
       "verified": true,
       "mobileE164": "+919876543210",
       "provider": "firebase"
     }
     ```
   - Error Responses: `400` (consent missing, invalid Indian mobile, or phone number mismatch), `401` (invalid/expired/wrong-project/stale `auth_time` token), `403` (unsigned/emulator token in production), `409` (replayed auth event across sessions or consumed session), `404` (`PARTNER_PUBLIC_ONBOARDING_ENABLED=false`).

---

## 4. Token Validation, Session Binding & Durable Replay Protection

- **Normalization**: Both frontend and backend normalize Indian numbers to strict E.164 `^\+91[6-9]\d{9}$`.
- **Firebase ID Token Validation** (`validateDecodedFirebasePhoneClaims`):
  - Verifies signature via `firebase-admin/auth` (`verifyIdToken(idToken, !isEmulator)`).
  - Validates `aud === FIREBASE_PROJECT_ID` and `iss === https://securetoken.google.com/${FIREBASE_PROJECT_ID}`.
  - Requires `firebase.sign_in_provider === 'phone'`.
  - Requires `auth_time` within `300` seconds (5 minutes) so a refreshed token is never accepted as a new phone verification.
  - Requires `decoded.phone_number === normalizedMobile`.
- **Application-Session Binding & Durable Replay Protection**:
  - Computes `event_key_hash = HMAC-SHA256(OTP_HMAC_KEY, "fb-phone-v1:" + projectId + ":" + uid + ":" + authTimeSec + ":" + phoneE164)` (does **not** assume Firebase provides a `jti` claim).
  - Inserts `event_key_hash` into `partner_mobile_verification_replays` (`UNIQUE KEY uq_pmvr_event_key`) inside the same MySQL transaction (`SELECT ... FOR UPDATE` on `partner_application_sessions`). Survives restarts and blocks token replay across separate sessions (`409 Conflict`).
- **Production Security Restrictions**:
  - When `NODE_ENV === 'production'`, `FirebaseMobileVerificationProvider` throws fatally if `FIREBASE_AUTH_EMULATOR_HOST` is set and rejects any unsigned (`alg: "none"`) or emulator token with `403 Forbidden`.

---

## 5. Local Firebase Auth Emulator Setup & Synthetic Test Procedure

Use a disposable local MySQL 8.4 instance and the Firebase Auth Emulator (never staging/production DBs or live SMS):

```bash
# Option A: Docker Firebase Auth Emulator (recommended on Node 24 workstations)
mkdir -p ./tmp-fb-emu
printf '{"emulators":{"auth":{"host":"0.0.0.0","port":9099}}}' > ./tmp-fb-emu/firebase.json
docker run -d --rm --name odibrick-fb-emu -p 127.0.0.1:9099:9099 \
  -v "$(pwd)/tmp-fb-emu:/emu" -w /emu node:20-alpine \
  sh -c "npm i -g firebase-tools@13.31.1 && firebase emulators:start --only auth --project odibrick-dev-test"

# Option B: Local CLI (Node 20/22)
firebase emulators:start --only auth --project odibrick-dev-test
```

### Fictional Phone Numbers (Zero SMS Cost)
- In Emulator mode, any valid Indian synthetic E.164 number (e.g., `+919876500001`, `+919876500002`) can be used.
- Retrieve the generated 6-digit code from:
  `GET http://127.0.0.1:9099/emulator/v1/projects/odibrick-dev-test/verificationCodes`
- For the Dev Firebase Console (non-emulator), register fictional test numbers under **Authentication → Sign-in method → Phone → Phone numbers for testing** (e.g., `+91 9000000001` → `123456`). Never register test numbers in the Production Firebase project.

---

## 6. Environment Variables (Zero Credentials Committed)

### Frontend (`apps/web` — public keys only; NEVER put service-account keys here)
```dotenv
PARTNER_PUBLIC_ONBOARDING_ENABLED=true
NEXT_PUBLIC_PARTNER_PUBLIC_ONBOARDING_ENABLED=true
NEXT_PUBLIC_FIREBASE_API_KEY=<web-api-key>
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=<project-id>.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=<project-id>
NEXT_PUBLIC_FIREBASE_APP_ID=<web-app-id>
# Local dev only (NEVER set in production):
NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
```

### Backend (`apps/api` — server-side secrets only)
```dotenv
PARTNER_PUBLIC_ONBOARDING_ENABLED=true
MOBILE_VERIFICATION_PROVIDER=firebase
FIREBASE_PROJECT_ID=<project-id>
FIREBASE_CLIENT_EMAIL=<service-account-email>
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
OTP_HMAC_KEY=<independent-32+-char-random-secret>
# Local dev only (throws fatal error if set when NODE_ENV=production):
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
```

---

## 7. Firebase Project & Security Configuration Checklist (Dev vs Prod)

1. **Project Separation**: Maintain two completely separate Firebase projects: `odibrick-partner-dev` and `odibrick-partner-prod`. Never share credentials or authorized domains across them.
2. **Phone Authentication**: Enable **Authentication → Sign-in method → Phone** only. Disable Email/Password, Anonymous, and other unused providers.
3. **Authorized Domains**:
   - Dev project: `localhost`, `127.0.0.1`, staging preview domain.
   - Prod project: `odibrick.com` (and `www.odibrick.com` if applicable) only — remove `localhost` from Prod.
4. **India-Only SMS Region Policy**: Under **Authentication → Settings → SMS region policy**, configure **Allowlist** containing **India (`+91`) ONLY** to block international SMS pumping.
5. **reCAPTCHA & Abuse Protection**:
   - Enable **Firebase App Check** (reCAPTCHA Enterprise or reCAPTCHA v3) and enforce it on Firebase Authentication.
   - Enable **Identity Platform SMS Pumping Protection** (available on Identity Platform / Blaze).
   - Keep `RecaptchaVerifier` active on the frontend; do not bypass reCAPTCHA in production.
6. **Billing Exposure & Quota Limitations**:
   - Firebase Blaze plan bills per verified SMS for India (verify current Google Cloud Identity Platform India SMS pricing before activating billing).
   - **Critical caveat**: Google Cloud Billing budget alerts send notifications but do **not** automatically enforce a hard SMS spending cutoff. Configure explicit Identity Platform daily SMS quotas and budget alert notifications before enabling Blaze billing.

---

## 8. Required Real-Provider Acceptance Tests (Before PR Merge)

1. Live SMS OTP delivery & verification on real Indian `+91` mobile in `odibrick-partner-dev`.
2. Invalid 6-digit OTP, expired OTP, resend after 60s, and mobile-number change invalidation in browser.
3. Backend rejection of: wrong-project token (`401`), stale `auth_time > 300s` (`401`), mobile mismatch (`400`), cross-session replay (`409`), unsigned/emulator token in `NODE_ENV=production` (`403`).
4. Confirmation that completing Firebase phone verification creates **zero** `users` rows, **zero** `odb_at`/`odb_rt` cookies, and grants **zero** access to `/dashboard/properties`.
5. Non-India phone number (`+1...`, `+44...`) rejected by both UI/backend normalization and Firebase India-only SMS region policy.

---

## 9. Pull Request & Integration Workflow

1. Clone and check out `feat/phase9-firebase-otp` (never commit `.env*`, service-account JSON, or real phone numbers/PII).
2. Run backend tests (`npm test --workspace=@odibrick/api`), frontend tests, `tsc --noEmit`, and secret scans before opening a PR.
3. Open a reviewed Pull Request from **`feat/phase9-firebase-otp`** → **`feat/phase9-partner-kyc-onboarding`**.
4. Do **not** merge into `main` or modify live Render/Netlify deployments without explicit release approval.
