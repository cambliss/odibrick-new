import type { Metadata } from 'next';
import Link from 'next/link';
import { serverApi, serverApiOrNull } from '@/lib/api';
import { Button, Card, CardHeader, EmptyState, StatusChip } from '@/components/ui';
import { ApplicationDecision } from './application-decision';
import { TenantApplicationActions } from './tenant-application-actions';
import { inr, relative, shortDate, titleCase } from '@/lib/format';

export const metadata: Metadata = { title: 'Applications', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

type Me = {
  id: number;
  roles: string[];
};

type Application = {
  id: number;
  public_id?: string;
  status: string;
  occupants?: number | null;
  household_type?: string | null;
  move_in_date?: string | null;
  tenure_months?: number | null;
  offered_rent?: number | null;
  offered_deposit?: number | null;
  message?: string | null;
  decision_note?: string | null;
  created_at: string;
  decided_at?: string | null;
  property_id: number;
  property_title?: string;
  title?: string;
  property_slug?: string;
  slug?: string;
  locality?: string;
  city?: string;
  rent_amount?: number | null;
  listed_by_role?: string | null;
  lister_name?: string | null;
  owner_name?: string | null;
  tenant_name?: string;
  tenant_public_id?: string;
  tenant_kyc?: string | null;
  tenant_kyc_status?: string | null;
  enquiry_id?: number | null;
  visit_id?: number | null;
  visit_status?: string | null;
  tenancy_id?: number | null;
  tenancy_stage?: string | null;
  legal_case_number?: string | null;
  legal_case_status?: string | null;
};

function resolvePropertySlug(application: Application): string | null {
  const slug = application.property_slug ?? application.slug;
  return slug && slug.trim() ? slug.trim() : null;
}

function resolvePropertyTitle(application: Application): string {
  return application.property_title ?? application.title ?? `Property #${application.property_id}`;
}

function resolveKycStatus(application: Application): string {
  return application.tenant_kyc_status ?? application.tenant_kyc ?? 'NOT_STARTED';
}

function KycBadge({ status }: { status: string }) {
  if (status === 'VERIFIED') {
    return (
      <span className="font-mono text-[11px] uppercase tracking-wider text-seal">
        ✦ Identity verified
      </span>
    );
  }
  return (
    <span className="font-mono text-[11px] uppercase tracking-wider text-muted">
      Identity not verified ({titleCase(status)})
    </span>
  );
}

function PropertyLink({ application }: { application: Application }) {
  const slug = resolvePropertySlug(application);
  const title = resolvePropertyTitle(application);
  if (!slug) {
    return <span className="font-medium">{title}</span>;
  }
  const href = slug.startsWith('/') ? slug : `/${slug}`;
  return (
    <Link href={href} className="underline underline-offset-2 hover:text-seal">
      {title}
    </Link>
  );
}

export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolvedParams = searchParams ? await searchParams : {};
  const rawAppId = Array.isArray(resolvedParams.applicationId)
    ? resolvedParams.applicationId[0]
    : resolvedParams.applicationId;
  const targetApplicationId = rawAppId && /^\d+$/.test(rawAppId) ? Number(rawAppId) : null;

  const me = await serverApiOrNull<Me>('/auth/me');
  const roles = me?.roles ?? [];
  const isManagement = roles.includes('SUPER_ADMIN') || roles.includes('ADMIN');

  if (isManagement) {
    const query = targetApplicationId ? `?applicationId=${targetApplicationId}` : '';
    const adminApps = await serverApi<{ data: Application[] }>(`/admin/applications${query}`);
    const list = adminApps.data ?? [];

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-semibold">Platform Applications</h1>
            <p className="mt-1 text-[15px] text-muted">
              Management oversight of rental applications, KYC verification status, linked visits, enquiries, and tenancies.
            </p>
          </div>
          {targetApplicationId ? (
            <Button href="/dashboard/applications" size="sm" variant="secondary">
              Show all applications
            </Button>
          ) : null}
        </div>

        <Card>
          <CardHeader
            title={targetApplicationId ? `Application #${targetApplicationId}` : `All Applications (${list.length})`}
            note="Platform-wide rental application ledger for Odibrick Management."
          />
          {list.length ? (
            <div className="divide-y divide-line">
              {list.map((application) => {
                const kycStatus = resolveKycStatus(application);
                const isHighlighted = targetApplicationId === application.id;
                return (
                  <div
                    key={application.id}
                    id={`application-${application.id}`}
                    className={`p-5 ${isHighlighted ? 'bg-indigo-50/50 ring-1 ring-inset ring-indigo-200' : ''}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-ink">
                            #{application.id}
                          </span>
                          <StatusChip status={application.status} />
                          <KycBadge status={kycStatus} />
                        </div>
                        <p className="font-display text-lg font-semibold">
                          {application.tenant_name ?? 'Unknown tenant'}
                        </p>
                        <p className="text-[14px] text-muted">
                          For <PropertyLink application={application} />
                          {application.locality ? `, ${application.locality}` : ''}
                          {application.city ? `, ${application.city}` : ''}
                        </p>
                        <p className="text-[13px] text-muted">
                          Listed by <span className="font-medium text-ink">{application.lister_name ?? '—'}</span>
                          {application.listed_by_role ? ` (${titleCase(application.listed_by_role)})` : ''}
                          {application.owner_name ? ` · Owner: ${application.owner_name}` : ''}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] uppercase tracking-wider text-muted">
                          {application.occupants ? <span>{application.occupants} occupants</span> : null}
                          {application.household_type ? <span>{titleCase(application.household_type)}</span> : null}
                          {application.move_in_date ? <span>Move in {shortDate(application.move_in_date)}</span> : null}
                          {application.tenure_months ? <span>{application.tenure_months} months</span> : null}
                          {application.offered_rent ? <span>Offer {inr(application.offered_rent)}</span> : null}
                          <span>Submitted {shortDate(application.created_at)} ({relative(application.created_at)})</span>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
                          {application.visit_id ? (
                            <span>
                              Visit #{application.visit_id}
                              {application.visit_status ? ` (${application.visit_status})` : ''}
                            </span>
                          ) : null}
                          {application.enquiry_id ? <span>Enquiry #{application.enquiry_id}</span> : null}
                          {application.tenancy_id ? (
                            <span>
                              Tenancy #{application.tenancy_id}
                              {application.tenancy_stage ? ` (${application.tenancy_stage})` : ''}
                            </span>
                          ) : null}
                          {application.legal_case_number ? (
                            <span>
                              Legal {application.legal_case_number}
                              {application.legal_case_status ? ` (${application.legal_case_status})` : ''}
                            </span>
                          ) : null}
                        </div>
                        {application.message ? (
                          <p className="mt-2 max-w-2xl rounded-card border border-line bg-paper px-3 py-2 text-[14px]">
                            {application.message}
                          </p>
                        ) : null}
                        {application.decision_note ? (
                          <p className="text-xs text-muted">
                            Decision note: <span className="text-ink">{application.decision_note}</span>
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-col items-end gap-2">
                        {application.tenancy_id ? (
                          <Button href={`/dashboard/tenancy/${application.tenancy_id}`} size="sm" variant="secondary">
                            Open tenancy
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-5">
              <EmptyState
                title={targetApplicationId ? `Application #${targetApplicationId} not found` : 'No applications found'}
                body={
                  targetApplicationId
                    ? 'No matching rental application exists for this ID.'
                    : 'Rental applications submitted across the platform will appear here.'
                }
                action={
                  targetApplicationId ? (
                    <Button href="/dashboard/applications" variant="secondary">
                      View all applications
                    </Button>
                  ) : undefined
                }
              />
            </div>
          )}
        </Card>
      </div>
    );
  }

  const [incoming, outgoing] = await Promise.all([
    serverApi<{ data: Application[] }>('/applications/received'),
    serverApi<{ data: Application[] }>('/applications/mine'),
  ]);

  const receivedAll = incoming.data ?? [];
  const sentAll = outgoing.data ?? [];
  const receivedList = targetApplicationId
    ? receivedAll.filter((app) => app.id === targetApplicationId)
    : receivedAll;
  const sentList = targetApplicationId
    ? sentAll.filter((app) => app.id === targetApplicationId)
    : sentAll;
  const targetMissing = Boolean(targetApplicationId && receivedList.length === 0 && sentList.length === 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold">Applications</h1>
          <p className="mt-1 text-[15px] text-muted">
            Accepting an application opens a legal case, pauses the listing, and rejects competing pending applications.
          </p>
        </div>
        {targetApplicationId ? (
          <Button href="/dashboard/applications" size="sm" variant="secondary">
            Show all applications
          </Button>
        ) : null}
      </div>

      {targetMissing ? (
        <Card>
          <div className="p-5">
            <EmptyState
              title={`Application #${targetApplicationId} is not available`}
              body="This application does not exist or is not accessible under your account role."
              action={
                <Button href="/dashboard/applications" variant="secondary">
                  View your applications
                </Button>
              }
            />
          </div>
        </Card>
      ) : null}

      {receivedList.length ? (
        <Card>
          <CardHeader
            title="Received"
            note="People who want to rent one of your properties."
          />
          <div className="divide-y divide-line">
            {receivedList.map((application) => {
              const kycStatus = resolveKycStatus(application);
              const isHighlighted = targetApplicationId === application.id;
              return (
                <div
                  key={application.id}
                  id={`application-${application.id}`}
                  className={`p-5 ${isHighlighted ? 'bg-indigo-50/50 ring-1 ring-inset ring-indigo-200' : ''}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-ink">#{application.id}</span>
                        <StatusChip status={application.status} />
                        <KycBadge status={kycStatus} />
                      </div>
                      <p className="mt-2 font-display text-lg font-semibold">{application.tenant_name}</p>
                      <p className="text-[14px] text-muted">
                        For <PropertyLink application={application} />
                        {application.locality ? `, ${application.locality}` : ''}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] uppercase tracking-wider text-muted">
                        {application.occupants ? <span>{application.occupants} occupants</span> : null}
                        {application.household_type ? <span>{titleCase(application.household_type)}</span> : null}
                        {application.move_in_date ? <span>Move in {shortDate(application.move_in_date)}</span> : null}
                        {application.tenure_months ? <span>{application.tenure_months} months</span> : null}
                        {application.offered_rent ? <span>Offer {inr(application.offered_rent)}</span> : null}
                        <span>Applied {relative(application.created_at)}</span>
                      </div>
                      {(application.visit_id || application.enquiry_id) ? (
                        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
                          {application.visit_id ? <span>Visit #{application.visit_id}</span> : null}
                          {application.enquiry_id ? <span>Enquiry #{application.enquiry_id}</span> : null}
                        </div>
                      ) : null}
                      {application.message ? (
                        <p className="mt-3 max-w-2xl rounded-card border border-line bg-paper px-3 py-2 text-[14px]">
                          {application.message}
                        </p>
                      ) : null}
                    </div>

                    <ApplicationDecision
                      applicationId={application.id}
                      status={application.status}
                      tenancyId={application.tenancy_id ?? undefined}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {(!targetApplicationId || sentList.length > 0) ? (
        <Card>
          <CardHeader title="Sent" note="Applications you have made." />
          <div className="p-5">
            {sentList.length ? (
              <ul className="divide-y divide-line">
                {sentList.map((application) => {
                  const isHighlighted = targetApplicationId === application.id;
                  return (
                    <li
                      key={application.id}
                      id={`application-${application.id}`}
                      className={`py-4 first:pt-0 ${isHighlighted ? 'rounded-lg bg-indigo-50/50 px-3 ring-1 ring-inset ring-indigo-200' : ''}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-ink">#{application.id}</span>
                            <PropertyLink application={application} />
                          </div>
                          <p className="mt-1 font-mono text-[11px] uppercase tracking-wider text-muted">
                            {application.locality}, {application.city} · applied {relative(application.created_at)}
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] uppercase tracking-wider text-muted">
                            {application.move_in_date ? <span>Move in {shortDate(application.move_in_date)}</span> : null}
                            {application.occupants ? <span>{application.occupants} occupants</span> : null}
                            {application.tenure_months ? <span>{application.tenure_months} months</span> : null}
                            {application.offered_rent ? <span>Offer {inr(application.offered_rent)}</span> : null}
                          </div>
                          {application.message ? (
                            <p className="mt-2 max-w-2xl rounded-card border border-line bg-paper px-3 py-2 text-[13px]">
                              {application.message}
                            </p>
                          ) : null}
                          {application.decision_note ? (
                            <p className="mt-1.5 text-xs text-muted">
                              Note: <span className="text-ink">{application.decision_note}</span>
                            </p>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusChip status={application.status} />
                          {application.tenancy_id ? (
                            <Button href={`/dashboard/tenancy/${application.tenancy_id}`} size="sm" variant="secondary">
                              Open tenancy
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      <div className="mt-3">
                        <TenantApplicationActions
                          applicationId={application.id}
                          status={application.status}
                          initialMoveInDate={application.move_in_date}
                          initialOccupants={application.occupants}
                          initialTenureMonths={application.tenure_months}
                          initialOfferedRent={application.offered_rent}
                          initialMessage={application.message}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState
                title="You have not applied anywhere yet"
                body="When you find a home you like, start the rental process from its page. You can track every step here."
                action={<Button href="/properties">Browse homes</Button>}
              />
            )}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
