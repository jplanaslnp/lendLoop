"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import type { ReactNode } from "react";

import {
  DesktopHeader,
  MobileBrandHeader,
} from "@/components/layout/SiteHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon, type IconName } from "@/components/ui/Icon";
import { QueryErrorBoundary } from "@/components/ui/QueryErrorBoundary";
import { ROUTES } from "@/config/navigation";
import { RequireAuth } from "@/features/auth/RequireAuth";
import { cn } from "@/lib/cn";
import { api } from "@convex/_generated/api";

export type AdminSection =
  "overview" | "listings" | "loans" | "users" | "audit";

const SECTIONS: {
  key: AdminSection;
  label: string;
  icon: IconName;
  href: string;
}[] = [
  { key: "overview", label: "Overview", icon: "grid", href: ROUTES.admin },
  {
    key: "listings",
    label: "Listings",
    icon: "box",
    href: ROUTES.adminSection("listings"),
  },
  {
    key: "loans",
    label: "Loans",
    icon: "swap",
    href: ROUTES.adminSection("loans"),
  },
  {
    key: "users",
    label: "Users",
    icon: "user",
    href: ROUTES.adminSection("users"),
  },
  {
    key: "audit",
    label: "Audit Log",
    icon: "lock",
    href: ROUTES.adminSection("audit"),
  },
];

/**
 * Admin dashboard frame (Phase 9). The page is gated in proxy.ts (signed
 * in) and the content only for admins; this check is presentation only —
 * every admin query and mutation is authorised again in Convex.
 */
export function AdminShell({
  section,
  children,
}: {
  section: AdminSection;
  children: ReactNode;
}) {
  const access = useQuery(api.admin.whoami);

  return (
    <div className="min-h-screen bg-sage pb-24 md:pb-16">
      <DesktopHeader />
      <MobileBrandHeader />
      <RequireAuth>
        <main className="mx-auto box-border max-w-[1440px] px-4 pt-[22px] md:px-8 md:pt-9 xl:px-14">
          <h1 className="m-0 text-[34px] leading-[1.05] font-extrabold tracking-tightest text-forest md:text-[44px]">
            Admin
          </h1>
          <p className="mt-2.5 mb-0 text-[15px] leading-[1.45] text-pretty text-ink-muted md:text-[17px]">
            Moderate listings, oversee loans and manage Trusted Lenders.
          </p>

          {access === undefined ? (
            <p role="status" className="m-0 py-16 text-center text-ink-soft">
              Checking access…
            </p>
          ) : !access.isAdmin ? (
            <div role="alert" className="mt-8">
              <EmptyState
                title="Admins only"
                description="Your account doesn’t have access to the admin dashboard."
                className="rounded-[20px] bg-surface px-6 py-[72px]"
              />
            </div>
          ) : (
            <>
              <nav
                aria-label="Admin sections"
                className="-mx-4 my-[18px] no-scrollbar flex gap-2.5 overflow-x-auto px-4 py-0.5 md:mx-0 md:mt-[26px] md:mb-7 md:px-0"
              >
                {SECTIONS.map((s) => {
                  const active = s.key === section;
                  return (
                    <Link
                      key={s.key}
                      href={s.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex h-11 flex-none items-center gap-2 rounded-full border border-solid px-[18px] text-sm whitespace-nowrap md:h-[46px]",
                        active
                          ? "border-primary bg-primary font-semibold text-white shadow-chip-active hover:text-white"
                          : "border-[rgba(47,70,54,.08)] bg-surface font-medium text-forest shadow-chip hover:text-forest",
                      )}
                    >
                      <Icon name={s.icon} size={18} strokeWidth={1.7} />
                      {s.label}
                    </Link>
                  );
                })}
              </nav>
              <QueryErrorBoundary
                fallback={(retry) => (
                  <div
                    role="alert"
                    className="flex flex-col items-center gap-4 py-12"
                  >
                    <EmptyState
                      title="Couldn’t load this section"
                      description="Check your connection and try again."
                      className="w-full rounded-[20px] bg-surface px-6 py-12"
                    />
                    <button
                      type="button"
                      onClick={retry}
                      className="rounded-full border-none bg-primary px-6 py-3 font-bold text-white"
                    >
                      Try again
                    </button>
                  </div>
                )}
              >
                {children}
              </QueryErrorBoundary>
            </>
          )}
        </main>
      </RequireAuth>
    </div>
  );
}
