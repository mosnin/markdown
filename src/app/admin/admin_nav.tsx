"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowTrending, Dashboard, DocumentText, Payment, People } from "@/components/jiggicons";

const NAV_ITEMS = [
  { label: "Overview", href: "/admin", icon: Dashboard },
  { label: "Users", href: "/admin/users", icon: People },
  { label: "Subscriptions", href: "/admin/subscriptions", icon: Payment },
  { label: "Operator Usage", href: "/admin/operator_usage", icon: ArrowTrending },
  { label: "Audit Log", href: "/admin/audit-log", icon: DocumentText },
] as const;

export function AdminNav() {
  const pathname = usePathname();

  return (
    <ul className="space-y-0.5 px-2">
      {NAV_ITEMS.map((item) => {
        // Overview is active only when exactly /admin; others match prefix
        const isActive =
          item.href === "/admin"
            ? pathname === "/admin"
            : pathname.startsWith(item.href);

        return (
          <li key={item.href}>
            <Link
              href={item.href}
              className={[
                "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40",
                isActive
                  ? "bg-white/15 text-white font-medium"
                  : "text-white/60 hover:bg-white/10 hover:text-white",
              ].join(" ")}
              aria-current={isActive ? "page" : undefined}
            >
              <item.icon variant={isActive ? "solid" : "outline"} size={15} aria-hidden="true" />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
