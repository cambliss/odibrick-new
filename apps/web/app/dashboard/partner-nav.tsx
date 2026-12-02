'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { PARTNER_NAV_ITEMS } from '@/lib/partner-routes';

/** Restricted partner portal navigation: My Properties and Add a property only. */
export function PartnerNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Partner portal" className="lg:sticky lg:top-6 lg:self-start">
      <ul className="flex gap-1 overflow-x-auto pb-2 lg:block lg:space-y-0.5 lg:overflow-visible lg:pb-0">
        {PARTNER_NAV_ITEMS.map((item) => {
          const isAdd = item.href.endsWith('/new');
          const active = isAdd
            ? pathname === item.href
            : pathname.startsWith(item.href) && pathname !== PARTNER_NAV_ITEMS[1].href;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`block whitespace-nowrap rounded-card px-3 py-2 text-[14px] transition-colors ${
                  active ? 'bg-seal-soft font-medium text-seal-deep' : 'text-muted hover:bg-white hover:text-ink'
                }`}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
