"use client";

import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { EmptyState } from "@/components/ui/EmptyState";
import { api } from "@convex/_generated/api";

import { AdminShell } from "./AdminShell";
import { ADMIN_CARD, formatDateTime, LoadMore, SectionStatus } from "./adminUi";

type AuditEntry = FunctionReturnType<typeof api.admin.auditLog>["page"][number];

const ACTION_LABEL: Record<AuditEntry["action"], string> = {
  listing_removed: "removed listing",
  trusted_lender_granted: "granted Trusted Lender to",
  trusted_lender_revoked: "revoked Trusted Lender from",
  admin_role_granted: "made admin:",
  admin_role_revoked: "removed admin role from",
};

/** "Ana P. removed listing Drill · reason" */
export function AuditEntryText({ entry }: { entry: AuditEntry }) {
  return (
    <>
      <strong>{entry.admin ? entry.admin.name : "Operator"}</strong>{" "}
      {ACTION_LABEL[entry.action]} <strong>{entry.targetName}</strong>
      {entry.details?.pendingRequestsCancelled
        ? ` (${entry.details.pendingRequestsCancelled} pending request${entry.details.pendingRequestsCancelled === 1 ? "" : "s"} cancelled)`
        : ""}
      {entry.reason ? (
        <span className="text-ink-soft"> · “{entry.reason}”</span>
      ) : null}
    </>
  );
}

/** Audit Log: every administrative action, newest first (read-only). */
export function AdminAudit() {
  return (
    <AdminShell section="audit">
      <AuditSection />
    </AdminShell>
  );
}

function AuditSection() {
  const { results, status, loadMore } = usePaginatedQuery(
    api.admin.auditLog,
    {},
    { initialNumItems: 30 },
  );
  if (status === "LoadingFirstPage")
    return <SectionStatus>Loading the audit log…</SectionStatus>;
  return (
    <section aria-label="Audit log">
      {results.length === 0 ? (
        <EmptyState
          title="No admin actions yet"
          description="Listing removals and Trusted Lender changes appear here."
          className="rounded-card bg-surface px-6 py-14"
        />
      ) : (
        <ol className={`${ADMIN_CARD} m-0 list-none p-0`}>
          {results.map((e) => (
            <li
              key={e.id}
              className="flex flex-col gap-0.5 border-b border-solid border-[rgba(47,70,54,.08)] px-4 py-3 text-[14.5px] text-forest last:border-b-0 md:flex-row md:gap-4 md:px-5"
            >
              <time className="flex-none text-[13.5px] text-ink-soft md:w-[190px]">
                {formatDateTime(e.createdAt)}
              </time>
              <span className="min-w-0">
                <AuditEntryText entry={e} />
              </span>
            </li>
          ))}
        </ol>
      )}
      <LoadMore status={status} onLoadMore={() => loadMore(30)} />
      <p className="mt-4 mb-0 text-[13.5px] text-ink-soft">
        Entries can’t be edited or deleted.
      </p>
    </section>
  );
}
