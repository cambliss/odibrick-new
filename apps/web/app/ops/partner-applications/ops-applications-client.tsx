'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';

interface KpiSummary {
  total: number;
  submitted: number;
  underReview: number;
  moreInfoRequired: number;
  kycApproved: number;
  kycRejected: number;
  awaitingActivation: number;
  activated: number;
}

interface ApplicationRow {
  id: number;
  referenceCode: string;
  roleTrack: 'AGENT' | 'BUILDER';
  status: string;
  businessName: string;
  cities: string[];
  duplicateFlag: boolean;
  currentRevisionNo: number;
  assignedReviewerId: number | null;
  submittedAt: string;
  updatedAt: string;
}

const STATUS_BADGE: Record<string, string> = {
  SUBMITTED: 'bg-[#E1EEF7] text-[#2C5A78]',
  UNDER_REVIEW: 'bg-[#F6EEDC] text-[#7A5413]',
  MORE_INFO_REQUIRED: 'bg-[#FBE6D4] text-[#8E4A12]',
  KYC_APPROVED: 'bg-[#D6F0E3] text-[#11574E]',
  KYC_REJECTED: 'bg-[#FBE4E2] text-[#9B3B2E]',
  PROVISIONED: 'bg-[#E5E3F7] text-[#3E357A]',
  ACTIVATED: 'bg-[#133D31] text-white',
};

export function OpsPartnerApplicationsClient({
  initialKpis,
  initialRows,
}: {
  initialKpis?: KpiSummary;
  initialRows?: ApplicationRow[];
}) {
  const [kpis, setKpis] = useState<KpiSummary>(
    initialKpis ?? {
      total: 0,
      submitted: 0,
      underReview: 0,
      moreInfoRequired: 0,
      kycApproved: 0,
      kycRejected: 0,
      awaitingActivation: 0,
      activated: 0,
    },
  );
  const [rows, setRows] = useState<ApplicationRow[]>(initialRows ?? []);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(initialRows?.length ?? 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannerStatus, setScannerStatus] = useState<{
    available: boolean;
    workerConnected?: boolean;
    scannerReady?: boolean;
    signatureFresh?: boolean;
    activeWorkers: number;
    lastHeartbeatAt: string | null;
    lastSuccessfulScanAt: string | null;
    loadedEngineVersion: string | null;
    loadedSignatureVersion: string | null;
    pendingJobs: number;
    failedJobs: number;
    quarantinedDocuments: number;
  } | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (roleFilter) qs.set('roleTrack', roleFilter);
      if (cityFilter) qs.set('city', cityFilter);
      if (statusFilter) qs.set('status', statusFilter);
      qs.set('page', String(page));
      qs.set('perPage', '20');

      const res = await fetch(`/api/ops/partner-applications?${qs.toString()}`);
      if (!res.ok) {
        if (!initialRows) {
          throw new Error('Staff authentication required on Partner Operations surface.');
        }
        return;
      }
      const data = await res.json();
      setKpis(data.kpis);
      setRows(data.data ?? []);
      setTotal(data.meta?.total ?? 0);

      const scanRes = await fetch('/api/ops/partner-applications/scanner/status');
      if (scanRes.ok) {
        setScannerStatus(await scanRes.json());
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load partner applications.');
    } finally {
      setLoading(false);
    }
  }, [search, roleFilter, cityFilter, statusFilter, page, initialRows]);

  useEffect(() => {
    if (!initialRows) void loadList();
  }, [loadList, initialRows]);

  const kpiCards = [
    { label: 'Total Applications', value: kpis.total },
    { label: 'New Submissions', value: kpis.submitted },
    { label: 'Under Review', value: kpis.underReview },
    { label: 'More Info Required', value: kpis.moreInfoRequired },
    { label: 'KYC Approved', value: kpis.kycApproved },
    { label: 'Rejected', value: kpis.kycRejected },
    { label: 'Awaiting Activation', value: kpis.awaitingActivation },
    { label: 'Activated Partners', value: kpis.activated },
  ];

  return (
    <div className="min-h-screen bg-[#F7F5F0] font-brand-sans text-[#0E1F1A]">
      <header className="brickgrid bg-[#133D31] text-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 py-5 md:px-8">
          <div className="flex items-center gap-3">
            <img
              src="/brand/odibrick-monogram.png"
              alt="Odibrick"
              width={32}
              height={32}
              className="h-8 w-8 rounded-md bg-white/10 p-0.5"
            />
            <div>
              <span className="font-brand-condensed text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A9D0C6]">
                Internal Partner Operations · ops.odibrick.com
              </span>
              <h1 className="font-brand-serif text-[22px] font-semibold leading-tight text-white">
                Partner KYC &amp; Activation Control Centre
              </h1>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-[#C6D9D1]">
            <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1">
              KYC_TEAM · ADMIN · SUPER_ADMIN
            </span>
            <Link
              href="/ops/security"
              className="rounded-full border border-white/25 bg-white/10 px-3.5 py-1 font-medium text-white transition hover:bg-white/20"
            >
              Staff Security &amp; MFA
            </Link>
            <Link
              href="/ops/login"
              className="rounded-full border border-[#A9D0C6]/40 px-3.5 py-1 font-medium text-[#E5F2EE] transition hover:bg-white/10"
            >
              Staff Sign In
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1280px] px-5 py-8 md:px-8">
        {/* KPI Grid */}
        <section aria-label="Application KPI summary" className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-8">
          {kpiCards.map((c) => (
            <div key={c.label} className="rounded-xl border border-[#DCE5E1] bg-white p-4 shadow-sm">
              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5B6B63]">
                {c.label}
              </span>
              <strong className="mt-1.5 block font-brand-serif text-[26px] font-semibold text-[#133D31]">
                {c.value}
              </strong>
            </div>
          ))}
        </section>

        {/* Scanner Operations Status Strip */}
        {scannerStatus && (
          <section
            aria-label="Antivirus scanner operations"
            className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE5E1] bg-white px-5 py-3.5 text-[12.5px] shadow-sm"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`rounded-full px-3 py-0.5 text-[11.5px] font-semibold ${
                  scannerStatus.available
                    ? 'bg-[#D6F0E3] text-[#11574E]'
                    : scannerStatus.workerConnected
                      ? 'bg-[#F6EEDC] text-[#7A5413]'
                      : 'bg-[#FBE4E2] text-[#9B3B2E]'
                }`}
              >
                Scanner:{' '}
                {scannerStatus.available
                  ? 'ONLINE (READY)'
                  : scannerStatus.workerConnected
                    ? 'WORKER CONNECTED · SIGNATURES UPDATING'
                    : 'OFFLINE / FAIL-CLOSED'}
              </span>
              <span className="text-[#485952]">
                Engine: <strong>{scannerStatus.loadedEngineVersion || '—'}</strong>
                {scannerStatus.loadedSignatureVersion ? ` (Sig ${scannerStatus.loadedSignatureVersion})` : ''}
              </span>
              <span className="text-[#5B6B63]">
                Last heartbeat:{' '}
                {scannerStatus.lastHeartbeatAt
                  ? new Date(scannerStatus.lastHeartbeatAt).toLocaleString('en-IN')
                  : 'Never'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-medium text-[#133D31]">
              <span>Pending jobs: {scannerStatus.pendingJobs}</span>
              <span>Failed jobs: {scannerStatus.failedJobs}</span>
              <span>Quarantined docs: {scannerStatus.quarantinedDocuments}</span>
            </div>
          </section>
        )}

        {/* Filters */}
        <section className="mt-6 rounded-2xl border border-[#DCE5E1] bg-white p-4 shadow-sm">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search reference (ODB-PART-...)"
              aria-label="Search by application reference"
              className="min-h-[42px] rounded-lg border border-[#C6D4CE] px-3.5 text-[13.5px]"
            />
            <select
              value={roleFilter}
              onChange={(e) => {
                setPage(1);
                setRoleFilter(e.target.value);
              }}
              aria-label="Filter by partner role"
              className="min-h-[42px] rounded-lg border border-[#C6D4CE] bg-white px-3 text-[13.5px]"
            >
              <option value="">All Roles</option>
              <option value="AGENT">Agent / Broker</option>
              <option value="BUILDER">Builder / Developer</option>
            </select>
            <select
              value={cityFilter}
              onChange={(e) => {
                setPage(1);
                setCityFilter(e.target.value);
              }}
              aria-label="Filter by operating city"
              className="min-h-[42px] rounded-lg border border-[#C6D4CE] bg-white px-3 text-[13.5px]"
            >
              <option value="">All Cities</option>
              <option value="Bengaluru">Bengaluru</option>
              <option value="Bhubaneswar">Bhubaneswar</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              aria-label="Filter by status"
              className="min-h-[42px] rounded-lg border border-[#C6D4CE] bg-white px-3 text-[13.5px]"
            >
              <option value="">All Statuses</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="UNDER_REVIEW">Under Review</option>
              <option value="MORE_INFO_REQUIRED">More Info Required</option>
              <option value="KYC_APPROVED">KYC Approved</option>
              <option value="KYC_REJECTED">Rejected</option>
              <option value="PROVISIONED">Awaiting Activation</option>
              <option value="ACTIVATED">Activated</option>
            </select>
            <button
              type="button"
              onClick={() => void loadList()}
              className="min-h-[42px] rounded-lg bg-[#133D31] px-4 text-[13.5px] font-semibold text-white hover:bg-[#0B2A21]"
            >
              {loading ? 'Refreshing…' : 'Refresh Queue'}
            </button>
          </div>
        </section>

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-[#E5B8B3] bg-[#FDF3F2] px-4 py-3 text-[13px] text-[#9B3B2E]">
            {error}
          </div>
        )}

        {/* Table (minimal PII in list view) */}
        <section className="mt-5 overflow-hidden rounded-2xl border border-[#DCE5E1] bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13.5px]">
              <thead className="border-b border-[#DCE5E1] bg-[#FAFBF9] text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#5B6B63]">
                <tr>
                  <th className="px-4 py-3">Reference</th>
                  <th className="px-4 py-3">Track</th>
                  <th className="px-4 py-3">Business / Entity</th>
                  <th className="px-4 py-3">Cities</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Rev</th>
                  <th className="px-4 py-3">Updated</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBF0EE]">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-[#5B6B63]">
                      No partner applications match the selected filters.
                    </td>
                  </tr>
                ) : (
                  rows.map((r) => (
                    <tr key={r.id} className="hover:bg-[#FAFBF9]">
                      <td className="px-4 py-3.5 font-mono text-[12.5px] font-semibold text-[#133D31]">
                        {r.referenceCode}
                        {r.duplicateFlag && (
                          <span className="ml-2 rounded bg-[#FBE4E2] px-1.5 py-0.5 font-sans text-[10px] font-semibold text-[#9B3B2E]">
                            DUP
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-medium">{r.roleTrack}</td>
                      <td className="px-4 py-3.5">{r.businessName}</td>
                      <td className="px-4 py-3.5 text-[#465E57]">{(r.cities || []).join(', ')}</td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            STATUS_BADGE[r.status] || 'bg-[#E8EFEB] text-[#133D31]'
                          }`}
                        >
                          {r.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[12px] text-[#5B6B63]">
                        v{r.currentRevisionNo}
                      </td>
                      <td className="px-4 py-3.5 text-[12.5px] text-[#5B6B63]">
                        {new Date(r.updatedAt).toLocaleDateString('en-IN')}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <Link
                          href={`/ops/partner-applications/${r.id}`}
                          className="inline-flex min-h-[34px] items-center rounded-lg border border-[#C6D4CE] bg-white px-3 text-[12.5px] font-semibold text-[#133D31] hover:bg-[#EAF2EE]"
                        >
                          Inspect →
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-[#DCE5E1] bg-[#FAFBF9] px-4 py-3 text-[12.5px] text-[#5B6B63]">
            <span>Showing {rows.length} of {total} application(s)</span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-[#C6D4CE] bg-white px-3 py-1 disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page * 20 >= total}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-[#C6D4CE] bg-white px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
