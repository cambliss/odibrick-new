import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { serverApi, serverApiOrNull } from '@/lib/api';
import { resolveWebAccessMode } from '@/lib/access-mode';
import { PARTNER_HOME } from '@/lib/partner-routes';
import { Badge, Button, Card, CardHeader, EmptyState, StatTile, StatusChip } from '@/components/ui';
import { RecordSpine } from '@/components/record-spine';
import { inr, propertyHref, relative, shortDate, titleCase } from '@/lib/format';

export const metadata: Metadata = { title: 'Dashboard', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

type Summary = {
  kycStatus: string;
  unreadNotifications: number;
  profileCompletion?: {
    isComplete: boolean;
    percentage: number;
    completedCount: number;
    totalRequired: number;
    missingFields: string[];
  };
  tasks: Array<{ label: string; href: string; severity: string }>;
  stats: {
    active_listings: number;
    draft_listings: number;
    new_leads: number;
    new_applications: number;
    my_applications: number;
    saved: number;
    active_tenancies: number;
  };
};

type Me = { fullName: string; roles: string[] };

type Tenancy = {
  id: number;
  stage: string;
  rent_amount: number;
  property_title: string;
  locality: string;
  city: string;
  counterparty_name?: string;
  start_date?: string;
  renewal_due_on?: string;
};

type Payment = {
  id: number;
  reference_code: string;
  purpose: string;
  total_amount: number;
  status: string;
  due_date?: string;
  direction: 'IN' | 'OUT';
};

type Notification = { id: number; title: string; body: string; created_at: string; action_url?: string };

export default async function DashboardPage() {
  // Restricted partner portal: there is no general dashboard — go straight to My Properties.
  if (resolveWebAccessMode() === 'PARTNER_ONBOARDING') redirect(PARTNER_HOME);

  const [me, summary, tenancies, payments, notifications, customerOverview] = await Promise.all([
    serverApi<Me>('/auth/me'),
    serverApi<Summary>('/me/summary'),
    serverApiOrNull<{ data: Tenancy[] }>('/tenancies'),
    serverApiOrNull<{ data: Payment[] }>('/payments', { query: { perPage: 5 } }),
    serverApiOrNull<Notification[]>('/notifications', { query: { limit: 5 } }),
    serverApiOrNull<any>('/customer/overview'),
  ]);

  const isLister = me.roles.some((r) => ['OWNER', 'AGENT', 'BUILDER'].includes(r));
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="space-y-6">
      <div>
        <p className="eyebrow">{greeting}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold">{me.fullName.split(' ')[0]}</h1>
      </div>

      {/* ------------------------------------------------ profile completion */}
      {summary.profileCompletion && !summary.profileCompletion.isComplete ? (
        <Card className="border-ochre/40 bg-ochre-soft/20">
          <CardHeader
            title={`Complete your profile (${summary.profileCompletion.percentage}%)`}
            note="Add your city, preferred localities, and role-specific preferences so we can match you with the right homes and locality captain. You can continue browsing properties at any time."
            action={
              <Link href="/dashboard/profile">
                <Button size="sm">Complete profile →</Button>
              </Link>
            }
          />
          <div className="px-5 pb-5">
            <p className="text-xs font-medium text-muted">
              Missing fields: {summary.profileCompletion.missingFields.join(' · ')}
            </p>
          </div>
        </Card>
      ) : null}

      {/* ------------------------------------------------------ next actions */}
      <Card>
        <CardHeader
          title="What needs doing"
          note={summary.tasks.length ? 'In the order we would deal with them.' : undefined}
          action={
            summary.unreadNotifications ? (
              <Link href="/dashboard/notifications">
                <Badge tone="ochre">{summary.unreadNotifications} unread</Badge>
              </Link>
            ) : null
          }
        />
        <div className="p-5">
          {summary.tasks.length ? (
            <ul className="space-y-2">
              {summary.tasks.map((task, index) => (
                <li key={`${task.href}-${index}`}>
                  <Link
                    href={task.href}
                    className={`flex items-center justify-between gap-4 rounded-card border px-4 py-3 transition-colors hover:border-seal ${
                      task.severity === 'ACTION' ? 'border-ochre/40 bg-ochre-soft/40' : 'border-line bg-white'
                    }`}
                  >
                    <span className="text-[15px]">{task.label}</span>
                    <span aria-hidden className="font-mono text-muted">
                      →
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[15px] text-muted">
              Nothing is waiting on you. Anything that needs your attention will show up here first.
            </p>
          )}
        </div>
      </Card>

      {/* ------------------------------------------------------------- stats */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {isLister ? (
          <>
            <StatTile label="Live listings" value={summary.stats.active_listings} />
            <StatTile
              label="Drafts"
              value={summary.stats.draft_listings}
              note={summary.stats.draft_listings ? 'Not visible to renters yet' : undefined}
            />
            <StatTile label="New leads" value={summary.stats.new_leads} />
            <StatTile label="New applications" value={summary.stats.new_applications} />
          </>
        ) : (
          <>
            <StatTile label="My applications" value={summary.stats.my_applications} />
            <StatTile label="Saved homes" value={customerOverview?.savedCount ?? summary.stats.saved} />
            <StatTile label="Saved searches" value={customerOverview?.savedSearchesCount ?? 0} />
            <StatTile label="Identity" value={titleCase(summary.kycStatus)} />
          </>
        )}
      </div>

      {/* -------------------------------------------------- personalized recommendations */}
      {customerOverview?.recommendations?.length ? (
        <Card>
          <CardHeader
            title="Recommended for You"
            note="Deterministic recommendations tailored to your search history, preferences, and shortlisted homes."
            action={
              <Link href="/properties">
                <Button variant="ghost" size="sm">
                  Explore all
                </Button>
              </Link>
            }
          />
          <div className="p-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {customerOverview.recommendations.slice(0, 3).map((rec: any, idx: number) => {
              const href = propertyHref(rec.property);
              return (
                <div
                  key={rec.property?.id || idx}
                  className="group relative flex flex-col justify-between rounded-card border border-line bg-white p-4 transition-all hover:border-seal hover:shadow-sm"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone="seal">
                        {rec.matchResult?.matchPercentage ? `${rec.matchResult.matchPercentage}% match` : 'Recommended'}
                      </Badge>
                      <span className="text-[11px] font-medium text-ink-muted">
                        {rec.category?.replace(/_/g, ' ')}
                      </span>
                    </div>

                    <div>
                      {href ? (
                        <Link href={href} className="block group">
                          <h4 className="font-semibold text-ink line-clamp-1 group-hover:text-brand-primary group-hover:underline">
                            {rec.property?.title || 'Untitled Property'}
                          </h4>
                        </Link>
                      ) : (
                        <h4 className="font-semibold text-ink line-clamp-1">
                          {rec.property?.title || 'Untitled Property'}
                        </h4>
                      )}
                      <p className="text-xs text-ink-muted">
                        {rec.property?.locality || '—'}, {rec.property?.city || '—'}
                      </p>
                    </div>

                    <div className="text-xs font-bold text-ink">
                      {inr(rec.property?.rentAmount)}/mo · {rec.property?.bedrooms ?? 0} BHK
                    </div>

                    <p className="text-[11px] text-muted italic bg-slate-50 p-2 rounded border border-border/50">
                      &ldquo;{rec.explanation}&rdquo;
                    </p>
                  </div>

                  <div className="pt-3 mt-3 border-t border-line flex items-center justify-between">
                    {href ? (
                      <Link
                        href={href}
                        className="text-xs font-semibold text-brand-primary hover:underline focus:outline-none focus:ring-2 focus:ring-seal focus:ring-offset-1 rounded"
                      >
                        View home →
                      </Link>
                    ) : (
                      <span className="text-xs font-semibold text-ink-muted">
                        Unavailable
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* ------------------------------------------------------- tenancies */}
        <Card>
          <CardHeader
            title="Tenancies"
            action={
              tenancies?.data?.length ? (
                <Button href="/dashboard/tenancies" variant="ghost" size="sm">
                  All
                </Button>
              ) : null
            }
          />
          <div className="p-5">
            {tenancies?.data?.length ? (
              <ul className="space-y-3">
                {tenancies.data.slice(0, 3).map((tenancy) => (
                  <li key={tenancy.id}>
                    <Link
                      href={`/dashboard/tenancy/${tenancy.id}`}
                      className="block rounded-card border border-line p-4 transition-colors hover:border-seal"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{tenancy.property_title}</p>
                          <p className="text-[13px] text-muted">
                            {tenancy.locality}, {tenancy.city}
                            {tenancy.counterparty_name ? ` · ${tenancy.counterparty_name}` : ''}
                          </p>
                        </div>
                        <StatusChip status={tenancy.stage} />
                      </div>
                      <p className="mt-2 font-mono text-[12px] uppercase tracking-wider text-muted">
                        {inr(tenancy.rent_amount)}/month
                        {tenancy.renewal_due_on ? ` · renews ${shortDate(tenancy.renewal_due_on)}` : ''}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[15px] text-muted">
                No tenancy yet. One is created automatically when an application is accepted.
              </p>
            )}
          </div>
        </Card>

        {/* --------------------------------------------------------- payments */}
        <Card>
          <CardHeader
            title="Payments"
            action={
              <Button href="/dashboard/payments" variant="ghost" size="sm">
                Ledger
              </Button>
            }
          />
          <div className="p-5">
            {payments?.data?.length ? (
              <ul className="divide-y divide-line">
                {payments.data.slice(0, 5).map((payment) => (
                  <li key={payment.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
                    <div className="min-w-0">
                      <p className="truncate text-[15px]">{titleCase(payment.purpose)}</p>
                      <p className="font-mono text-[11px] uppercase tracking-wider text-muted">
                        {payment.reference_code}
                        {payment.due_date ? ` · due ${shortDate(payment.due_date)}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="tabular font-medium">
                        {payment.direction === 'OUT' ? '−' : '+'}
                        {inr(payment.total_amount)}
                      </p>
                      <StatusChip status={payment.status} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[15px] text-muted">
                Nothing on the ledger yet. Deposits and rent appear here with a reference number once an
                agreement is executed.
              </p>
            )}
          </div>
        </Card>
      </div>

      {/* --------------------------------------------------------- activity */}
      <Card>
        <CardHeader title="Recent activity" />
        <div className="p-5">
          {notifications?.length ? (
            <RecordSpine
              events={notifications.map((n) => ({
                title: n.title,
                detail: n.body,
                occurred_at: n.created_at,
              }))}
              dense
            />
          ) : (
            <EmptyState
              title="Nothing recorded yet"
              body="Verifications, agreements, payments and condition reports all show up here as they happen."
            />
          )}
        </div>
      </Card>
    </div>
  );
}
