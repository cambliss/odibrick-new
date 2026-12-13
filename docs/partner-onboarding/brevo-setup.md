# Odibrick Partner Onboarding - Brevo Transactional Email Operator Setup Guide

> [!IMPORTANT]
> **Scope:** Operator runbook for configuring Brevo Transactional Email (REST API v3) for Odibrick Partner Onboarding (`partners@odibrick.com`). Do **not** modify DNS, create live API keys, or enable live email delivery until authorized for the live configuration step.

---

## 1. Brevo Free Plan Limits & Cost Governance (Verified Official Limits)

| Parameter | Brevo Free Plan Official Limit | Odibrick Recommended Production Setting |
| :--- | :--- | :--- |
| Daily Sending Limit | **300 emails / day** (account-wide shared pool; resets daily, no rollover) | `TRANSACTIONAL_EMAIL_DAILY_BUDGET=250` (50-email safety headroom) |
| Essential Notification Reserve | Shared pool (Brevo queues up to 1,000 overflow emails for next-day retry - unsuitable for 5-min OTPs) | `TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE=60` (reserved for Activation Invites & KYC Decisions) |
| Non-Essential Public OTP / Ack Cap | Shared pool | `EMAIL_OTP_DAILY_BUDGET=190` (`250 - 60`) |
| Transactional API Rate Limit | **300 requests / hour** (`/v3/smtp/*`) | Enforced via per-email, per-IP, and global hourly OTP limits |
| Monthly Subscription Cost | **\$0 / month** | Do not purchase credits or upgrade without explicit business approval |

---

## 2. Account Creation & Sender Verification

1. **Create or reuse the official Cambliss / Odibrick Brevo account** at `https://app.brevo.com` (enable 2FA on the Brevo console immediately).
2. Navigate to **Senders, Domains & Dedicated IPs -> Domains -> Add a domain** and enter **`odibrick.com`**.
3. Navigate to **Senders, Domains & Dedicated IPs -> Senders -> Add a sender**:
   - **From Name:** `Odibrick Partner Onboarding`
   - **From Email:** `partners@odibrick.com`
   - Complete the sender verification email sent to `partners@odibrick.com` (hosted on Zoho Mail).
4. Navigate to **SMTP & API -> API Keys -> Generate a new API key**:
   - Name: `odibrick-partner-onboarding-api-prod` (or `-staging` for staging).
   - Copy the `xkeysib-...` key **once** directly into the Render secret environment variable store. Never commit it to Git, chat logs, or tickets.

---

## 3. DNS Authentication (`odibrick.com`) - Preserving Existing Zoho Mail MX, SPF & DMARC

> [!CAUTION]
> **PRESERVE EXISTING ZOHO MAIL RECORDS:** Do **NOT** modify or delete existing Zoho Mail MX records, existing Zoho SPF TXT records, or existing DMARC policy/reporting records unless an explicit authorized change is approved.

1. **Preserve all existing Zoho Mail MX records** (`mx.zoho.in` / `mx2.zoho.in` / `mx3.zoho.in`) - **do NOT modify or delete any MX record**.
2. **Preserve the existing Zoho SPF TXT record** at `@` (`odibrick.com`) untouched:
   - Under current official Brevo domain authentication, Brevo authenticates outbound mail via **DKIM + Brevo verification TXT + DMARC alignment** and does **not** require adding `include:spf.brevo.com` to your domain's SPF record (Brevo sends with its own aligned envelope return-path).
   - **Do NOT add a second `v=spf1` TXT record** (RFC 7208 PermError) and **do NOT add a Brevo SPF include** unless explicitly required by a custom Brevo return-path configuration.
3. **Add Brevo Verification TXT & DKIM Records** (exact hostnames & values shown in Brevo Console -> Domains -> `odibrick.com`):
   - Brevo domain ownership TXT record (`brevo-code:...`) at `@`.
   - Brevo DKIM CNAME/TXT records (`brevo1._domainkey.odibrick.com`, `brevo2._domainkey.odibrick.com`, or `mail._domainkey` per Brevo Console's exact instructions).
4. **Preserve Existing DMARC Record** at `_dmarc.odibrick.com`:
   - If `_dmarc.odibrick.com` already exists, **keep the existing policy and reporting (`rua`) settings unchanged** unless an authorized DMARC policy change is explicitly approved.
   - Only if no `_dmarc.odibrick.com` record exists at all, add a non-disruptive monitoring record:
     ```text
     v=DMARC1; p=none; rua=mailto:dmarc@odibrick.com;
     ```
5. Click **Authenticate this email domain** in Brevo Console and confirm all checks show **Verified**.

---

## 4. Required Backend Environment Variables (Render API Service)

| Variable | Recommended Value | Notes |
| :--- | :--- | :--- |
| `NOTIFICATION_EMAIL_PROVIDER` | `brevo` | Leave `disabled` / `log` until live cutover |
| `BREVO_API_KEY` | *(Render Secret)* | `xkeysib-...` - never logged or committed |
| `BREVO_SENDER_EMAIL` | `partners@odibrick.com` | Must match verified Brevo sender |
| `BREVO_SENDER_NAME` | `Odibrick Partner Onboarding` | Display name |
| `BREVO_API_BASE_URL` | `https://api.brevo.com` | Must be HTTPS in production |
| `BREVO_TIMEOUT_MS` | `10000` | 10s request timeout (uncertain timeouts are never blindly retried) |
| `BREVO_MAX_RETRIES` | `2` | Bounded retries on HTTP 429 / 5xx only |
| `PARTNER_SUPPORT_EMAIL` | `partners@odibrick.com` | Shown in official email footers |
| `PARTNER_CANONICAL_WEB_URL` | `https://odibrick.com` | Trusted canonical base URL for activation/correction links |
| `TRANSACTIONAL_EMAIL_DAILY_BUDGET` | `250` | Account-wide rolling 24h cap (safely under 300/day Free limit) |
| `TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE` | `60` | Reserved for Activation Invites & KYC Decisions |
| `EMAIL_OTP_DAILY_BUDGET` | `190` | Non-essential OTP cap (`<= 250 - 60`) |

---

## 5. Controlled Live Verification & Troubleshooting

1. **Controlled Test Email**: After DNS authentication is verified and Render env vars are set on staging, trigger a single synthetic Partner Email OTP to an internal `@odibrick.com` inbox and inspect:
   - Email headers (`Authentication-Results`: `dkim=pass`, `spf=pass`, `dmarc=pass`).
   - `partner_notification_deliveries`: `provider_status = 'ACCEPTED'`, `provider = 'brevo'`, non-null `provider_message_id`.
   - API logs: confirm zero API keys, zero 6-digit OTPs, and zero activation tokens appear.
2. **Troubleshooting**:
   - `HTTP 401`: Invalid/revoked `BREVO_API_KEY`.
   - `HTTP 400 / 403`: Unverified sender `partners@odibrick.com` or domain authentication incomplete.
   - `HTTP 429`: Brevo hourly (300 RPH) or daily (300/day) cap hit - inspect `partner_notification_deliveries` daily volume.
   - `TIMED_OUT_UNCERTAIN`: Network timeout after HTTP dispatch - check Brevo Transactional Logs by recipient/timestamp before triggering an Ops resend.
3. **Budget Monitoring & Key Rotation**:
   - Review Brevo Console -> Transactional -> Statistics weekly; alert when daily usage exceeds 70% (`175/day`).
   - Rotate `BREVO_API_KEY` every 90 days (generate new key -> update Render secret -> redeploy -> verify test send -> revoke old key in Brevo).

---

## 6. Operator Cutover Checklist

- [ ] Brevo account created/verified with 2FA enabled.
- [ ] `odibrick.com` added in Brevo Domains; existing Zoho MX, Zoho SPF, and DMARC records verified untouched.
- [ ] Brevo DKIM + ownership TXT records verified green in Brevo Console (no duplicate SPF record added).
- [ ] `partners@odibrick.com` verified as sender in Brevo Console.
- [ ] API key generated and stored exclusively in Render secret environment variables.
- [ ] `TRANSACTIONAL_EMAIL_DAILY_BUDGET=250`, `TRANSACTIONAL_EMAIL_ESSENTIAL_RESERVE=60`, `EMAIL_OTP_DAILY_BUDGET=190` set.
- [ ] One controlled test email delivered to internal `@odibrick.com` inbox with `dkim=pass` & `spf=pass`.
