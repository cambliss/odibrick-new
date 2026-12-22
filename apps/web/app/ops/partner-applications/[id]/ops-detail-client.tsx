'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';

export function OpsApplicationDetailClient({ applicationId }: { applicationId: number }) {
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [authorizeInvite, setAuthorizeInvite] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ops/partner-applications/${applicationId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Unable to load application detail.');
      setDetail(data);
      setInternalNotes(data?.verification?.internalNotes || '');
    } catch (err: any) {
      setError(err?.message || 'Unable to load application detail.');
    } finally {
      setLoading(false);
    }
  }, [applicationId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  async function postAction(path: string, method = 'POST', body?: unknown) {
    setError(null);
    setActionMsg(null);
    const res = await fetch(`/api/ops/partner-applications/${applicationId}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Odibrick-Ops-Csrf': '1' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.message || 'Action failed.');
      return;
    }
    if (data?.queued) {
      setActionMsg(
        data.alreadyQueued
          ? `Document is already queued for worker antivirus scan (Job #${data.jobId}).`
          : `Queued for asynchronous worker antivirus scan (Job #${data.jobId}).`,
      );
    } else {
      setActionMsg(`Completed: ${path.replace(/^\//, '')}`);
    }
    await loadDetail();
  }

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <header className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between px-5 py-5 md:px-8">
          <div>
            <Link href="/ops/partner-applications" className="text-[12.5px] text-[#A9D0C6] hover:underline">
              ← Back to Partner Applications Queue
            </Link>
            <h1 className="mt-1 font-brand-serif text-[24px] font-semibold">
              {detail ? `${detail.referenceCode} · ${detail.roleTrack}` : `Application #${applicationId}`}
            </h1>
          </div>
          {detail && (
            <span className="rounded-full bg-white/15 px-3.5 py-1.5 text-[12px] font-semibold">
              {detail.status.replace(/_/g, ' ')} (v{detail.currentRevisionNo})
            </span>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] space-y-6 px-5 py-8 md:px-8">
        {error && (
          <div role="alert" className="rounded-xl border border-[#E5B8B3] bg-[#FDF3F2] px-4 py-3 text-[13px] text-[#9B3B2E]">
            {error}
          </div>
        )}
        {actionMsg && (
          <div role="status" className="rounded-xl border border-[#B8DEC9] bg-[#EAF6EF] px-4 py-3 text-[13px] text-[#11574E]">
            {actionMsg}
          </div>
        )}

        {loading || !detail ? (
          <div className="rounded-2xl border border-[#DCE5E1] bg-white p-8 text-[#5B6B63]">
            {loading ? 'Loading application dossier…' : 'Application unavailable.'}
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[1.35fr_0.65fr]">
            <div className="space-y-6">
              {/* Applicant & Verified Contacts */}
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <h2 className="font-brand-serif text-[20px] font-semibold">Applicant &amp; Contact Verification</h2>
                <dl className="mt-4 grid gap-3 text-[13.5px] sm:grid-cols-2">
                  <div><dt className="text-[#5B6B63]">Full Name</dt><dd className="font-semibold">{detail.applicant.fullName}</dd></div>
                  <div><dt className="text-[#5B6B63]">Designation</dt><dd className="font-semibold">{detail.applicant.designation || '—'}</dd></div>
                  <div>
                    <dt className="text-[#5B6B63]">Mobile (OTP Verified)</dt>
                    <dd className="font-semibold text-[#11574E]">{detail.applicant.mobileE164} ✓</dd>
                  </div>
                  <div>
                    <dt className="text-[#5B6B63]">Email (OTP Verified)</dt>
                    <dd className="font-semibold text-[#11574E]">{detail.applicant.email} ✓</dd>
                  </div>
                  <div className="sm:col-span-2"><dt className="text-[#5B6B63]">Address</dt><dd className="font-semibold">{detail.applicant.contactAddress}</dd></div>
                </dl>
              </section>

              {/* Business & RERA */}
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <h2 className="font-brand-serif text-[20px] font-semibold">Business &amp; Regulatory Profile</h2>
                <dl className="mt-4 grid gap-3 text-[13.5px] sm:grid-cols-2">
                  <div><dt className="text-[#5B6B63]">Business</dt><dd className="font-semibold">{detail.business.businessName || 'Individual'} ({detail.business.entityConstitution})</dd></div>
                  <div><dt className="text-[#5B6B63]">PAN / GSTIN</dt><dd className="font-semibold">{detail.business.panLast4 ? `••••••${detail.business.panLast4}` : '—'} / {detail.business.gstin || '—'}</dd></div>
                  <div><dt className="text-[#5B6B63]">Operating Cities</dt><dd className="font-semibold">{(detail.business.cities || []).join(', ')}</dd></div>
                  <div><dt className="text-[#5B6B63]">Categories</dt><dd className="font-semibold">{(detail.business.categories || []).join(', ')}</dd></div>
                  <div><dt className="text-[#5B6B63]">RERA Status</dt><dd className="font-semibold">{detail.regulatory.reraStatus}</dd></div>
                  <div><dt className="text-[#5B6B63]">RERA Number / State</dt><dd className="font-semibold">{detail.regulatory.reraNumber || '—'} ({detail.regulatory.reraState || '—'})</dd></div>
                  {detail.regulatory.projectNames && (
                    <div className="sm:col-span-2"><dt className="text-[#5B6B63]">Project Name(s)</dt><dd className="font-semibold">{detail.regulatory.projectNames}</dd></div>
                  )}
                </dl>
              </section>

              {/* Supporting Documents */}
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-brand-serif text-[20px] font-semibold">Supporting Documents (Antivirus &amp; KYC Verification)</h2>
                  <span className="text-[11.5px] text-[#5B6B63]">
                    Antivirus CLEAN ≠ KYC authentic (manual review required)
                  </span>
                </div>
                <div className="mt-4 space-y-3">
                  {(detail.documents || []).map((doc: any) => (
                    <div key={doc.publicId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE5E1] bg-[#FAFBF9] p-4 text-[13px]">
                      <div className="space-y-1">
                        <strong className="block">{doc.docSlot} — {doc.filename}</strong>
                        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-semibold ${
                              doc.scanStatus === 'CLEAN'
                                ? 'bg-[#D6F0E3] text-[#11574E]'
                                : doc.scanStatus === 'INFECTED' || doc.scanStatus === 'SCAN_FAILED'
                                  ? 'bg-[#FBE4E2] text-[#9B3B2E]'
                                  : 'bg-[#F6EEDC] text-[#7A5413]'
                            }`}
                          >
                            AV: {doc.scanStatus}
                          </span>
                          <span className="rounded-full bg-[#E9EFEC] px-2.5 py-0.5 font-semibold text-[#2C453D]">
                            KYC Review: {doc.reviewStatus}
                          </span>
                          {doc.scannedAt && (
                            <span className="text-[#5B6B63]">
                              Last scan: {new Date(doc.scannedAt).toLocaleString('en-IN')}
                            </span>
                          )}
                        </div>
                        {doc.lastScanError && doc.scanStatus !== 'CLEAN' && (
                          <div className="text-[11.5px] text-[#9B3B2E]">{doc.lastScanError}</div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {doc.canDownload ? (
                          <a
                            href={`/api/ops/partner-applications/${applicationId}/documents/${doc.publicId}/stream`}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg border border-[#133D31] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#133D31]"
                          >
                            Audited Download
                          </a>
                        ) : (
                          <span className="rounded-lg bg-[#F5EBD6] px-3 py-1.5 text-[12px] font-semibold text-[#7A5413]">
                            Blocked ({doc.scanStatus})
                          </span>
                        )}
                        {doc.canRescan && (
                          <button
                            type="button"
                            onClick={() => void postAction(`/documents/${doc.publicId}/rescan`, 'POST')}
                            className="rounded-lg border border-[#2C5A4C] bg-[#EDF5F1] px-3 py-1.5 text-[12px] font-semibold text-[#133D31]"
                          >
                            Rescan Document
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!doc.canDownload}
                          onClick={() => void postAction(`/documents/${doc.publicId}`, 'PATCH', { reviewStatus: 'APPROVED' })}
                          className="rounded-lg bg-[#176B60] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
                        >
                          Approve Doc
                        </button>
                        <button
                          type="button"
                          onClick={() => void postAction(`/documents/${doc.publicId}`, 'PATCH', { reviewStatus: 'NEEDS_REPLACEMENT', comment: 'Please upload a clearer document.' })}
                          className="rounded-lg border border-[#C6D4CE] bg-white px-3 py-1.5 text-[12px] font-medium text-[#9B3B2E]"
                        >
                          Request Replace
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            {/* Right Column: KYC Review & Admin Provisioning Controls */}
            <aside className="space-y-6">
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <h2 className="font-brand-serif text-[19px] font-semibold">KYC Team Verification</h2>
                {detail.verification.duplicateFlag && (
                  <div className="mt-3 rounded-lg border border-[#E5B8B3] bg-[#FDF3F2] p-3 text-[12px] text-[#9B3B2E]">
                    Duplicate contact/PAN warning flagged. Confirm compliance resolution before approving.
                  </div>
                )}

                <div className="mt-4 space-y-2.5 text-[13px]">
                  {[
                    ['identityVerified', 'Identity verified'],
                    ['regulatoryVerified', 'Regulatory / RERA verified'],
                    ['businessVerified', 'Business profile verified'],
                    ['complianceResolved', 'Compliance / duplicate check resolved'],
                  ].map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(detail.verification[key])}
                        onChange={(e) => void postAction('/verification-checks', 'PATCH', { [key]: e.target.checked })}
                        className="h-4 w-4 accent-[#176B60]"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>

                <textarea
                  rows={3}
                  value={internalNotes}
                  onChange={(e) => setInternalNotes(e.target.value)}
                  placeholder="Private internal KYC notes (never shown to applicant)"
                  className="mt-4 w-full rounded-lg border border-[#C6D4CE] p-2.5 text-[13px]"
                />
                <button
                  type="button"
                  onClick={() => void postAction('/verification-checks', 'PATCH', { internalNotes })}
                  className="mt-2 w-full rounded-lg border border-[#C6D4CE] bg-[#FAFBF9] py-2 text-[12.5px] font-semibold text-[#133D31]"
                >
                  Save Internal Notes
                </button>

                <div className="mt-5 space-y-2.5 border-t border-[#DCE5E1] pt-4">
                  {detail.status === 'SUBMITTED' && (
                    <button
                      type="button"
                      onClick={() => void postAction('/start-review')}
                      className="w-full rounded-lg bg-[#133D31] py-2.5 text-[13.5px] font-semibold text-white"
                    >
                      Start Review
                    </button>
                  )}

                  {detail.status === 'UNDER_REVIEW' && (
                    <>
                      <input
                        type="text"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Reason (required for More Info / Reject)"
                        className="w-full rounded-lg border border-[#C6D4CE] px-3 py-2 text-[13px]"
                      />
                      <button
                        type="button"
                        onClick={() => void postAction('/approve', 'POST', { expectedRevisionNo: detail.currentRevisionNo, notes: reason })}
                        className="w-full rounded-lg bg-[#176B60] py-2.5 text-[13.5px] font-semibold text-white"
                      >
                        Approve KYC (Rev v{detail.currentRevisionNo})
                      </button>
                      <button
                        type="button"
                        onClick={() => void postAction('/request-more-info', 'POST', { reason })}
                        className="w-full rounded-lg border border-[#C6D4CE] bg-white py-2 text-[13px] font-semibold text-[#7A5413]"
                      >
                        Request Additional Info
                      </button>
                      <button
                        type="button"
                        onClick={() => void postAction('/reject', 'POST', { reason })}
                        className="w-full rounded-lg border border-[#E5B8B3] bg-[#FDF3F2] py-2 text-[13px] font-semibold text-[#9B3B2E]"
                      >
                        Reject KYC
                      </button>
                    </>
                  )}
                </div>
              </section>

              {/* Admin Provisioning Box */}
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <h2 className="font-brand-serif text-[19px] font-semibold">Admin Account Provisioning</h2>
                <p className="mt-1.5 text-[12.5px] text-[#5B6B63]">
                  Restricted to ADMIN / SUPER_ADMIN only after KYC_APPROVED. Sends a single-use activation link (never a plaintext password).
                </p>

                {detail.status === 'KYC_APPROVED' && (
                  <div className="mt-4 space-y-3">
                    <label className="flex items-start gap-2 text-[12.5px]">
                      <input
                        type="checkbox"
                        checked={authorizeInvite}
                        onChange={(e) => setAuthorizeInvite(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-[#133D31]"
                      />
                      <span>I authorise provisioning this partner account and dispatching the official activation invitation email.</span>
                    </label>
                    <button
                      type="button"
                      disabled={!authorizeInvite}
                      onClick={() => void postAction('/provision', 'POST', { authorizeInvitationEmail: authorizeInvite })}
                      className="w-full rounded-lg bg-[#133D31] py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-45"
                    >
                      Provision &amp; Send Activation Invite
                    </button>
                  </div>
                )}

                {detail.status === 'PROVISIONED' && (
                  <div className="mt-4 space-y-3">
                    {detail.activationInvitation && (
                      <div className="rounded-xl border border-[#DCE5E1] bg-[#FAF8F4] p-3 text-[12px] text-[#354841]">
                        <div>
                          <strong>Invitation Status:</strong>{' '}
                          {detail.activationInvitation.usedAt
                            ? 'Activated / Used'
                            : detail.activationInvitation.revokedAt
                              ? 'Revoked'
                              : detail.activationInvitation.isExpired
                                ? 'Expired'
                                : 'Active (Awaiting Partner)'}
                        </div>
                        <div className="mt-0.5">
                          <strong>Expires:</strong>{' '}
                          {new Date(detail.activationInvitation.expiresAt).toLocaleString('en-IN')}
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => void postAction('/resend-invite')}
                      className="w-full rounded-lg border border-[#133D31] bg-white py-2.5 text-[13px] font-semibold text-[#133D31] transition hover:bg-[#F0F5F3]"
                    >
                      Revoke Old Link &amp; Resend Activation Invite
                    </button>
                  </div>
                )}
              </section>

              {/* Transactional Notification Delivery Tracking */}
              <section className="rounded-2xl border border-[#DCE5E1] bg-white p-6 shadow-sm">
                <h2 className="font-brand-serif text-[19px] font-semibold">Transactional Notifications</h2>
                <p className="mt-1 text-[12px] text-[#5B6B63]">
                  Tracks provider acceptance vs failure (sanitized; never exposes OTPs or activation tokens).
                </p>
                <div className="mt-3.5 space-y-2.5">
                  {(!detail.notifications || detail.notifications.length === 0) ? (
                    <p className="text-[12.5px] text-[#5B6B63]">No notification delivery records yet.</p>
                  ) : (
                    detail.notifications.map((n: any) => (
                      <div
                        key={n.id}
                        className="rounded-xl border border-[#E4EBE8] bg-[#FAFBF9] p-3 text-[12px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <strong className="font-mono text-[11.5px] text-[#133D31]">
                            {n.templateCode}
                          </strong>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              n.providerStatus === 'ACCEPTED'
                                ? 'bg-[#D6F0E3] text-[#11574E]'
                                : n.providerStatus === 'SUPERSEDED'
                                  ? 'bg-[#ECEEEB] text-[#5B6B63]'
                                  : 'bg-[#FBE4E2] text-[#9B3B2E]'
                            }`}
                          >
                            {n.providerStatus}
                          </span>
                        </div>
                        <div className="mt-1 text-[#485952]">
                          Provider: <strong>{n.provider}</strong> · Attempts: {n.attempts}/{n.maxAttempts}
                          {n.providerMessageId ? ` · MsgID: ${n.providerMessageId}` : ''}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#5B6B63]">
                          {n.sentAt
                            ? `Accepted: ${new Date(n.sentAt).toLocaleString('en-IN')}`
                            : `Attempted: ${new Date(n.createdAt).toLocaleString('en-IN')}`}
                        </div>
                        {n.lastError && (
                          <div className="mt-1.5 rounded-lg bg-[#FDF3F2] px-2.5 py-1.5 text-[11.5px] text-[#9B3B2E]">
                            {n.lastError}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
