"use client";

import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ChipRow, FilterChip } from "@/components/ui/FilterChip";
import { LoanStatusBadge } from "@/components/ui/StatusBadge";
import { Timeline, type TimelineStep } from "@/components/ui/Timeline";
import { LOAN_STATUS_STYLES } from "@/config/loanStatus";
import { toLoanStatus } from "@/features/loans/requestView";
import { formatRangeWithYear, parseIsoDate } from "@/lib/dates";
import { api } from "@convex/_generated/api";
import { addIsoDays } from "@convex/lib/requestRules";

import { AdminShell } from "./AdminShell";
import {
  ADMIN_CARD,
  Field,
  formatDateTime,
  LoadMore,
  SearchField,
  SectionStatus,
} from "./adminUi";

type AdminLoan = FunctionReturnType<typeof api.admin.loans>["page"][number];
type Status = AdminLoan["status"];

const FILTERS: { key: Status; label: string }[] = [
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "ready_for_pickup", label: "Ready" },
  { key: "borrowed", label: "On loan" },
  { key: "overdue", label: "Overdue" },
  { key: "return_pending", label: "Return pending" },
  { key: "returned", label: "Returned" },
  { key: "declined", label: "Declined" },
  { key: "cancelled", label: "Cancelled" },
];

const REASON_LABEL: Record<string, string> = {
  dates_taken: "Dates given to another request",
  listing_archived: "Listing removed by its owner",
  listing_removed: "Listing removed by an admin",
  due_date_passed: "Due date passed",
};

const ACTOR_LABEL = { borrower: "Borrower", owner: "Owner", system: "System" };

/** Stored `[startDate, endDate)` shown as the days of use. */
function periodOf(loan: AdminLoan): string {
  return formatRangeWithYear(
    parseIsoDate(loan.startDate),
    parseIsoDate(addIsoDays(loan.endDate, -1)),
  );
}

/** Loans: every request and loan, read-only (admins can't change them). */
export function AdminLoans() {
  return (
    <AdminShell section="loans">
      <LoansSection />
    </AdminShell>
  );
}

function LoansSection() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status | undefined>();
  const [open, setOpen] = useState<AdminLoan | null>(null);
  const {
    results,
    status: loadStatus,
    loadMore,
  } = usePaginatedQuery(
    api.admin.loans,
    { status, search: search.trim() || undefined },
    { initialNumItems: 20 },
  );

  return (
    <section aria-label="Loans">
      <SearchField
        label="Search loans"
        value={search}
        onChange={setSearch}
        placeholder="Search by listing, borrower or owner"
      />
      <ChipRow label="Filter loans by status">
        <FilterChip
          label="All"
          icon="grid"
          active={!status}
          onSelect={() => setStatus(undefined)}
          className="h-11"
        />
        {FILTERS.map((f) => (
          <FilterChip
            key={f.key}
            label={f.label}
            icon={LOAN_STATUS_STYLES[toLoanStatus(f.key)].icon}
            active={status === f.key}
            onSelect={() => setStatus(f.key)}
            className="h-11"
          />
        ))}
      </ChipRow>

      {loadStatus === "LoadingFirstPage" ? (
        <SectionStatus>Loading loans…</SectionStatus>
      ) : results.length === 0 ? (
        <EmptyState
          title="No loans found"
          description="Try another search or filter."
          className="rounded-card bg-surface px-6 py-14"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {results.map((loan) => (
            <li key={loan.id}>
              <button
                type="button"
                onClick={() => setOpen(loan)}
                aria-label={`${loan.listing.name} loan details`}
                className={`${ADMIN_CARD} flex w-full flex-col gap-1.5 p-3.5 text-left md:flex-row md:items-center md:justify-between md:gap-4 md:px-5`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[16px] font-bold text-forest">
                    {loan.listing.name}
                  </span>
                  <span className="mt-0.5 block truncate text-[13.5px] text-ink-soft">
                    {loan.borrower.name} borrows from {loan.owner.name} ·{" "}
                    {periodOf(loan)}
                  </span>
                </span>
                <LoanStatusBadge
                  status={toLoanStatus(loan.status)}
                  iconSize={14}
                  className="h-[28px] flex-none gap-1.5 self-start px-3 text-[13px] font-bold md:self-auto"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      <LoadMore status={loadStatus} onLoadMore={() => loadMore(20)} />

      <Dialog
        open={open !== null}
        onClose={() => setOpen(null)}
        label="Loan details"
        panelClassName="max-h-[calc(100vh-24px)] max-w-[560px] overflow-auto rounded-modal p-[26px] shadow-modal"
      >
        {open ? <LoanDetail loan={open} onClose={() => setOpen(null)} /> : null}
      </Dialog>
    </section>
  );
}

function LoanDetail({
  loan,
  onClose,
}: {
  loan: AdminLoan;
  onClose: () => void;
}) {
  const steps: TimelineStep[] = loan.history.map((e) => ({
    title: `${FILTERS.find((f) => f.key === e.to)?.label ?? e.to} · ${ACTOR_LABEL[e.actor]}`,
    subtitle: `${formatDateTime(e.at)}${e.reason ? ` · ${REASON_LABEL[e.reason] ?? e.reason}` : ""}`,
    kind:
      e.to === "declined"
        ? "failed"
        : e.to === "cancelled"
          ? "cancelled"
          : "done",
  }));
  const reason = loan.declineReason ?? loan.cancelReason ?? null;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 text-[22px] font-extrabold tracking-tight text-forest">
          {loan.listing.name}
        </h3>
        <LoanStatusBadge
          status={toLoanStatus(loan.status)}
          iconSize={15}
          className="h-[30px] gap-1.5 px-3 text-sm font-bold"
        />
      </div>
      <div className="mt-3">
        <Field label="Borrower">
          {loan.borrower.name}
          {loan.borrower.email ? ` · ${loan.borrower.email}` : ""}
        </Field>
        <Field label="Owner">
          {loan.owner.name}
          {loan.owner.email ? ` · ${loan.owner.email}` : ""}
        </Field>
        <Field label="Requested period">{periodOf(loan)}</Field>
        <Field label="Requested">{formatDateTime(loan.createdAt)}</Field>
        {loan.dueAt ? (
          <Field label="Overdue from">{formatDateTime(loan.dueAt)}</Field>
        ) : null}
        {loan.cancelledBy ? (
          <Field label="Cancelled by">{ACTOR_LABEL[loan.cancelledBy]}</Field>
        ) : null}
        {reason ? (
          <Field label="Reason">{REASON_LABEL[reason] ?? reason}</Field>
        ) : null}
      </div>
      <h4 className="mt-5 mb-0 text-[16px] font-extrabold text-forest">
        History
      </h4>
      {steps.length > 0 ? (
        <Timeline steps={steps} />
      ) : (
        <p className="mt-2 mb-0 text-[14px] text-ink-soft">
          No history recorded.
        </p>
      )}
      <p className="mt-4 mb-0 text-[13.5px] text-ink-soft">
        Read-only: only the borrower and the owner can change a loan.
      </p>
      <div className="mt-5 flex">
        <Button
          variant="neutral"
          onClick={onClose}
          className="min-h-[50px] flex-1 text-[15px] font-bold"
        >
          Close
        </Button>
      </div>
    </>
  );
}
