"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ChipRow, FilterChip } from "@/components/ui/FilterChip";
import { Toast, useToast } from "@/components/ui/Toast";
import { TrustedLenderBadge } from "@/components/ui/TrustedLenderBadge";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { AuditEntryText } from "./AdminAudit";
import { AdminShell } from "./AdminShell";
import {
  ADMIN_CARD,
  errorMessage,
  Field,
  formatDateTime,
  formatDay,
  LoadMore,
  Pill,
  SearchField,
  SectionStatus,
  TEXTAREA,
} from "./adminUi";

/** Users / Trusted Lenders: search members, inspect activity, grant/revoke. */
export function AdminUsers() {
  return (
    <AdminShell section="users">
      <UsersSection />
    </AdminShell>
  );
}

function UsersSection() {
  const [search, setSearch] = useState("");
  const [trustedOnly, setTrustedOnly] = useState(false);
  const [openId, setOpenId] = useState<Id<"users"> | null>(null);
  const toast = useToast(3800);
  const { results, status, loadMore } = usePaginatedQuery(
    api.admin.users,
    {
      trustedOnly: trustedOnly || undefined,
      search: search.trim() || undefined,
    },
    { initialNumItems: 20 },
  );

  return (
    <section aria-label="Users">
      <SearchField
        label="Search members"
        value={search}
        onChange={setSearch}
        placeholder="Search by name"
      />
      <ChipRow label="Filter members">
        <FilterChip
          label="All members"
          icon="user"
          active={!trustedOnly}
          onSelect={() => setTrustedOnly(false)}
          className="h-11"
        />
        <FilterChip
          label="Trusted Lenders"
          icon="check"
          active={trustedOnly}
          onSelect={() => setTrustedOnly(true)}
          className="h-11"
        />
      </ChipRow>

      {status === "LoadingFirstPage" ? (
        <SectionStatus>Loading members…</SectionStatus>
      ) : results.length === 0 ? (
        <EmptyState
          title="No members found"
          description="Try another search or filter."
          className="rounded-card bg-surface px-6 py-14"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {results.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                onClick={() => setOpenId(u.id)}
                aria-label={`${u.name} details`}
                className={`${ADMIN_CARD} flex w-full items-center justify-between gap-3 p-3.5 text-left md:px-5`}
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[16px] font-bold text-forest">
                      {u.name}
                    </span>
                    {u.isTrustedLender ? <TrustedLenderBadge compact /> : null}
                  </span>
                  <span className="mt-0.5 block truncate text-[13.5px] text-ink-soft">
                    {u.email ?? "No email stored"} · member since{" "}
                    {formatDay(u.memberSince)}
                  </span>
                </span>
                <span className="flex flex-none gap-1.5">
                  {u.role === "admin" ? (
                    <Pill tone="lavender">Admin</Pill>
                  ) : null}
                  {u.disabled ? <Pill tone="danger">Disabled</Pill> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <LoadMore status={status} onLoadMore={() => loadMore(20)} />

      <Dialog
        open={openId !== null}
        onClose={() => setOpenId(null)}
        label="Member details"
        panelClassName="max-h-[calc(100vh-24px)] max-w-[540px] overflow-auto rounded-modal p-[26px] shadow-modal"
      >
        {openId ? (
          <UserDetail
            id={openId}
            onClose={() => setOpenId(null)}
            onDone={(message) => {
              setOpenId(null);
              toast.show(message);
            }}
          />
        ) : null}
      </Dialog>
      <Toast message={toast.message} className="bottom-8" />
    </section>
  );
}

function UserDetail({
  id,
  onClose,
  onDone,
}: {
  id: Id<"users">;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const detail = useQuery(api.admin.user, { id });
  const grant = useMutation(api.admin.grantTrustedLender);
  const revoke = useMutation(api.admin.revokeTrustedLender);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (detail === undefined) return <SectionStatus>Loading…</SectionStatus>;
  if (detail === null)
    return <SectionStatus>This member no longer exists.</SectionStatus>;
  const { user, activity, audit, isSelf } = detail;
  const trusted = user.isTrustedLender;
  const canChange = !isSelf && !user.isDemo && !user.disabled;
  const needsReason = trusted;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (trusted) {
        await revoke({ userId: id, reason });
        onDone(`${user.name} is no longer a Trusted Lender.`);
      } else {
        await grant({ userId: id, reason: reason.trim() || undefined });
        onDone(`${user.name} is now a Trusted Lender.`);
      }
    } catch (e) {
      setError(
        errorMessage(e, "Couldn’t update this member. Please try again."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-[22px] font-extrabold tracking-tight text-forest">
          {user.name}
        </h3>
        {trusted ? <TrustedLenderBadge /> : null}
        {user.role === "admin" ? <Pill tone="lavender">Admin</Pill> : null}
      </div>
      <div className="mt-3">
        <Field label="Email">{user.email ?? "Not stored"}</Field>
        <Field label="Member since">{formatDay(user.memberSince)}</Field>
        <Field label="Listings">
          {activity.listings.active} active · {activity.listings.archived}{" "}
          archived · {activity.listings.removed} removed
        </Field>
        <Field label="Lent">
          {activity.lent.total} requests · {activity.lent.returned} returned ·{" "}
          {activity.lent.active} active
        </Field>
        <Field label="Borrowed">
          {activity.borrowed.total} requests · {activity.borrowed.returned}{" "}
          returned · {activity.borrowed.active} active
        </Field>
      </div>

      <h4 className="mt-5 mb-1 text-[16px] font-extrabold text-forest">
        Admin history
      </h4>
      {audit.length === 0 ? (
        <p className="m-0 text-[14px] text-ink-soft">No admin actions yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[14px] text-forest">
          {audit.map((e) => (
            <li key={e.id}>
              <span className="text-ink-soft">
                {formatDateTime(e.createdAt)} ·{" "}
              </span>
              <AuditEntryText entry={e} />
            </li>
          ))}
        </ul>
      )}

      {confirming && canChange ? (
        <div className="mt-5">
          <p className="m-0 text-[14.5px] leading-normal text-ink-muted">
            {trusted
              ? `${user.name} will no longer show the Trusted Lender badge.`
              : `${user.name} will show the Trusted Lender badge to members. It grants no extra permissions.`}{" "}
            This is recorded in the audit log.
          </p>
          <label className="mt-3 flex flex-col gap-2 text-[14.5px] font-bold text-forest">
            Reason {needsReason ? "(required)" : "(optional)"}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              rows={3}
              className={TEXTAREA}
            />
          </label>
        </div>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="mt-3.5 mb-0 rounded-field bg-danger-hover-bg px-4 py-3 text-[14.5px] font-semibold text-danger"
        >
          {error}
        </p>
      ) : null}
      {!canChange ? (
        <p className="mt-4 mb-0 text-[14px] text-ink-soft">
          {isSelf
            ? "You can’t change your own Trusted Lender status."
            : "This member’s Trusted Lender status can’t be changed."}
        </p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2.5">
        <Button
          variant="neutral"
          onClick={onClose}
          className="min-h-[50px] flex-[1_1_140px] text-[15px] font-bold"
        >
          Close
        </Button>
        {canChange ? (
          confirming ? (
            <Button
              variant={trusted ? "danger" : "primaryFlat"}
              onClick={() => void submit()}
              disabled={busy || (needsReason && reason.trim().length < 3)}
              className="min-h-[50px] flex-[1_1_160px] text-[15px] font-bold"
            >
              {busy ? "Saving…" : trusted ? "Yes, revoke" : "Yes, grant"}
            </Button>
          ) : (
            <Button
              variant={trusted ? "danger" : "primaryFlat"}
              onClick={() => setConfirming(true)}
              className="min-h-[50px] flex-[1_1_160px] text-[15px] font-bold"
            >
              {trusted ? "Revoke Trusted Lender" : "Grant Trusted Lender"}
            </Button>
          )
        ) : null}
      </div>
    </>
  );
}
