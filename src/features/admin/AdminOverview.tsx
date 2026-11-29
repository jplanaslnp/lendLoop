"use client";

import { useQuery } from "convex/react";

import { api } from "@convex/_generated/api";

import { AdminShell } from "./AdminShell";
import { SectionStatus, StatCard } from "./adminUi";

/** Overview: real platform statistics (demo data excluded in Convex). */
export function AdminOverview() {
  return (
    <AdminShell section="overview">
      <OverviewStats />
    </AdminShell>
  );
}

function OverviewStats() {
  const stats = useQuery(api.admin.overview);
  if (stats === undefined)
    return <SectionStatus>Loading statistics…</SectionStatus>;
  return (
    <section aria-label="Platform statistics">
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active listings"
          value={stats.activeListings}
          icon="box"
        />
        <StatCard
          label="Archived listings"
          value={stats.archivedListings}
          icon="trash"
        />
        <StatCard
          label="Borrow requests"
          value={stats.totalRequests}
          icon="send"
        />
        <StatCard
          label="Pending requests"
          value={stats.pendingRequests}
          icon="clock"
        />
        <StatCard label="Active loans" value={stats.activeLoans} icon="swap" />
        <StatCard
          label="Overdue loans"
          value={stats.overdueLoans}
          icon="alert"
        />
        <StatCard
          label="Trusted Lenders"
          value={stats.trustedLenders}
          icon="check"
        />
        <StatCard
          label="Removed by admins"
          value={stats.removedListings}
          icon="ban"
        />
      </div>
      <p className="mt-4 mb-0 text-[13.5px] text-ink-soft">
        Demo data is excluded. Active loans are items currently with a borrower
        (on loan, overdue or return pending).
      </p>
    </section>
  );
}
