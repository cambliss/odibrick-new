# Odibrick Application Access Modes & Shared Backend Security Architecture

## 1. Three Fail-Closed Application Access Modes

| Surface | `APP_ACCESS_MODE` | Allowed Routes & APIs | Blocked Routes & APIs |
| :--- | :--- | :--- | :--- |
| **A. Internal Dev / Full Marketplace** | `FULL` | Full marketplace, customer, partner, and admin routes | Ops/Worker still disabled unless feature flags are explicitly `true` |
| **B. Public Partner Portal (`odibrick.com`)** | `PARTNER_ONBOARDING` | Partner login, My Properties, private listing CRUD, gated public partner landing/KYC wizard (`PARTNER_PUBLIC_ONBOARDING_ENABLED=true`), `/activate` | Marketplace search, generic `/register`, `/ops/*` UI (404), `/api/ops/*` proxy (403), `/_next/image` (403) |
| **C. Dedicated Staff Operations (`ops.odibrick.com`)** | `PARTNER_OPS` | **ONLY** `/ops/login`, `/ops/security`, `/ops/partner-applications/*`, `/api/ops/auth/*`, `/api/ops/partner-applications/*`, `/api/health` | **ALL** marketplace routes, `/properties`, `/register`, `/login`, `/dashboard/*`, `/api/auth/*`, `/api/properties/*`, `/api/ops/scan-worker/*`, `/_next/image` |

Unknown or mismatched `APP_ACCESS_MODE` / `EXPECTED_APP_ACCESS_MODE` values **fail closed immediately** (API refuses to boot; Web returns `503 Service Unavailable`).

---

## 2. Secure Shared Backend Architecture (Zero Additional Subscriptions)

Both the public partner Netlify site (`APP_ACCESS_MODE=PARTNER_ONBOARDING`) and the dedicated internal staff Netlify site (`APP_ACCESS_MODE=PARTNER_OPS`, `PARTNER_OPS_STAFF_SURFACE_ENABLED=true`) may safely share the **single existing Render backend API** running with:
- `APP_ACCESS_MODE=PARTNER_ONBOARDING`
- `PARTNER_OPS_STAFF_SURFACE_ENABLED=true`
- `PARTNER_SCAN_WORKER_ENABLED=true` (when outbound worker is active)

### Defense-in-Depth Boundaries (Never Relying on CORS, Hostname, or Hidden UI)
1. **Narrowly Scoped Guard Allowlisting**: `PartnerPortalGuard` denies all unmarked routes by default and permits `@PartnerOpsSurface()` ONLY when `PARTNER_OPS_STAFF_SURFACE_ENABLED=true` and `@PartnerWorkerSurface()` ONLY when `PARTNER_SCAN_WORKER_ENABLED=true`.
2. **Separate Cookie Boundaries**:
   - Partner portal cookies: `odb_at`, `odb_rt` (`path: '/'`).
   - Staff Ops cookies: **`odb_ops_at`** (`path: '/api/ops'`, `HttpOnly`, `SameSite=Strict`, `Secure`), **`odb_ops_rt`** (`path: '/api/ops/auth'`), **`odb_ops_mfa`** (`path: '/api/ops/auth'`).
   - `JwtAuthGuard` strictly extracts ONLY `odb_ops_at` (or Bearer) on `/api/ops/*` — partner `odb_at` cookies are **ignored** on `/api/ops/*`.
3. **Mandatory Server-Side Staff MFA & Live DB Checks**: Every `/api/ops/partner-applications/*` and authenticated `/api/ops/auth/*` endpoint enforces `StaffMfaGuard`: JWT `mfa === true`, live DB `users.status = 'ACTIVE'`, monotonic `session_version`, `staff_mfa_credentials.status = 'ACTIVE'`, live `user_roles` & `role_permissions`, and same-origin / `X-Odibrick-Ops-Csrf: 1` CSRF validation.
4. **Separate Worker Authentication**: `/api/ops/scan-worker/*` uses revocable worker credentials (`X-Odibrick-Worker-Id` + `X-Odibrick-Worker-Key`) and per-job cryptographic lease tokens (`X-Odibrick-Lease-Token`), completely isolated from JWTs and blocked at the Web API proxy.
5. **Mandatory KYC Enforcement**: `PARTNER_KYC_ENFORCEMENT_MODE` defaults strictly to `ENFORCED` and never silently falls back to `DEMO_ISOLATED`.
