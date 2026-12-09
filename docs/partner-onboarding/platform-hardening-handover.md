# Odibrick Phase 9D — Platform Hardening Handover (For Phase 9E Joint Firebase Integration)

**Source Branch:** `feat/phase9-platform-hardening`
**Target Integration Branch:** `feat/phase9-partner-kyc-onboarding` (via reviewed PR)
**Shared Baseline:** `5882f1a28f33dabe302c0a804e862ba1b6600c40`

---

## 1. Local Commits Since Shared Baseline `5882f1a`

| Commit SHA | Phase | Summary |
|---|---|---|
| `9d3a1ba` | 9D.1 | `feat(security): enforce staff TOTP MFA and secure operations access` (Migration `034`) |
| `4a7f185` | 9D.2 | `feat(notifications): harden Brevo transactional email delivery` (Migration `035`) |
| `3144c8f` | 9D.3 | `feat(security): harden KYC document scanning and quarantine` (Migration `036`) |
| `5f5cd7e` | 9D.4 | `feat(security): isolate partner operations and implement private KYC scan worker` (Migration `037`) |
| `08df3d2` | 9D.5 | `feat(ops): implement encrypted coordinated backups and disaster recovery` (0 new migrations) |
| `6b06a09` | 9D.6 | `fix(security): enforce DR sentinel startup guard, fail-closed KYC mode, and isolated restore staging` |

---

## 2. Firebase Ownership Boundary Verification

**Zero lines modified** across all Firebase-owned files:
- `apps/web/lib/firebase-phone-auth.ts` — untouched
- `apps/api/src/modules/partner-onboarding/mobile-verification.provider.ts` — untouched
- `docs/partner-onboarding/firebase-otp-handover.md` — untouched

`MobileVerificationProvider` contract and Firebase Authentication Emulator support remain 100% preserved.

---

## 3. Shared Files Modified (Coordination Required During Phase 9E Merge)

- `apps/api/package.json` & `package-lock.json` (added `otpauth` and `qrcode` for staff TOTP MFA)
- `apps/api/src/config/configuration.ts` & `apps/api/src/config/access-mode.ts`
- `apps/api/src/common/auth/auth.types.ts`, `decorators.ts`, `jwt-auth.guard.ts`, `partner-portal.guard.ts`
- `apps/api/src/modules/auth/auth.service.ts`
- `apps/api/src/modules/partner-onboarding/partner-onboarding.module.ts`, `partner-onboarding.service.ts`, `partner-ops.controller.ts`, `partner-ops-review.service.ts`
- `apps/web/middleware.ts`, `apps/web/next.config.mjs`, `apps/web/lib/access-mode.ts`, `apps/web/lib/partner-api-proxy.ts`, `apps/web/app/api/[...path]/route.ts`

**Migration Numbers Allocated & Frozen:** `034`, `035`, `036`, `037`. Any new Firebase-branch migration must start at **`038`**.

---

## 4. Required Joint Integration Tests in Phase 9E

1. End-to-end Agent & Builder registration with live/staging Firebase Phone Auth (real reCAPTCHA + India `+91` policy + real Firebase Admin SDK verification) alongside hardened Brevo email OTP, ClamAV scan worker, and Staff MFA.
2. Confirm Firebase token replay protection (`partner_mobile_verification_replays`) still rejects reused tokens and survives DR restore.
3. Confirm `FIREBASE_AUTH_EMULATOR_HOST` is rejected fail-closed in `NODE_ENV=production`.
4. Re-run full backend Jest, frontend unit suite, and all 4 production builds (`API`, `PARTNER_OPS`, `PARTNER_ONBOARDING`, `FULL`) after resolving any `package-lock.json` or `configuration.ts` merge conflicts.
