"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ChipRow, FilterChip } from "@/components/ui/FilterChip";
import { Toast, useToast } from "@/components/ui/Toast";
import { getCategory } from "@/config/categories";
import { ROUTES } from "@/config/navigation";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";

import { AdminShell } from "./AdminShell";
import {
  ADMIN_CARD,
  errorMessage,
  Field,
  formatDay,
  LoadMore,
  Pill,
  SearchField,
  SectionStatus,
  TEXTAREA,
} from "./adminUi";

type ListingStatus = "active" | "archived" | "removed";
const STATUS_LABEL: Record<ListingStatus, string> = {
  active: "Active",
  archived: "Archived",
  removed: "Removed",
};

/** Listings: every listing, with search, a status filter and removal. */
export function AdminListings() {
  return (
    <AdminShell section="listings">
      <ListingsSection />
    </AdminShell>
  );
}

function ListingsSection() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ListingStatus | undefined>();
  const [openId, setOpenId] = useState<Id<"listings"> | null>(null);
  const toast = useToast(3800);
  const {
    results,
    status: loadStatus,
    loadMore,
  } = usePaginatedQuery(
    api.admin.listings,
    { status, search: search.trim() || undefined },
    { initialNumItems: 20 },
  );

  return (
    <section aria-label="Listings">
      <SearchField
        label="Search listings"
        value={search}
        onChange={setSearch}
        placeholder="Search by listing name"
      />
      <ChipRow label="Filter listings by status">
        <FilterChip
          label="All"
          icon="grid"
          active={!status}
          onSelect={() => setStatus(undefined)}
          className="h-11"
        />
        {(["active", "archived", "removed"] as const).map((s) => (
          <FilterChip
            key={s}
            label={STATUS_LABEL[s]}
            icon={s === "active" ? "check" : s === "archived" ? "box" : "ban"}
            active={status === s}
            onSelect={() => setStatus(s)}
            className="h-11"
          />
        ))}
      </ChipRow>

      {loadStatus === "LoadingFirstPage" ? (
        <SectionStatus>Loading listings…</SectionStatus>
      ) : results.length === 0 ? (
        <EmptyState
          title="No listings found"
          description="Try another search or filter."
          className="rounded-card bg-surface px-6 py-14"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {results.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                onClick={() => setOpenId(l.id)}
                aria-label={`${l.name} details`}
                className={`${ADMIN_CARD} grid w-full grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-3.5 p-2.5 text-left md:grid-cols-[96px_minmax(0,1fr)_auto] md:p-3`}
              >
                <span
                  className="aspect-[4/3] w-full rounded-[10px] bg-image bg-cover bg-center"
                  style={
                    l.photo ? { backgroundImage: `url(${l.photo})` } : undefined
                  }
                />
                <span className="min-w-0">
                  <span className="block truncate text-[16px] font-bold text-forest">
                    {l.name}
                  </span>
                  <span className="mt-0.5 block truncate text-[13.5px] text-ink-soft">
                    {l.owner.name} · {l.locationLabel}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1.5">
                  <Pill
                    tone={
                      l.status === "removed"
                        ? "danger"
                        : l.status === "active"
                          ? "lavender"
                          : "neutral"
                    }
                  >
                    {STATUS_LABEL[l.status]}
                  </Pill>
                  {l.isDemo ? <Pill>Demo</Pill> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <LoadMore status={loadStatus} onLoadMore={() => loadMore(20)} />

      <Dialog
        open={openId !== null}
        onClose={() => setOpenId(null)}
        label="Listing details"
        panelClassName="max-h-[calc(100vh-24px)] max-w-[520px] overflow-auto rounded-modal p-[26px] shadow-modal"
      >
        {openId ? (
          <ListingDetail
            id={openId}
            onClose={() => setOpenId(null)}
            onRemoved={(name) => {
              setOpenId(null);
              toast.show(`${name} was removed.`);
            }}
          />
        ) : null}
      </Dialog>
      <Toast message={toast.message} className="bottom-8" />
    </section>
  );
}

function ListingDetail({
  id,
  onClose,
  onRemoved,
}: {
  id: Id<"listings">;
  onClose: () => void;
  onRemoved: (name: string) => void;
}) {
  const detail = useQuery(api.admin.listing, { id });
  const remove = useMutation(api.admin.removeListing);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (detail === undefined) return <SectionStatus>Loading…</SectionStatus>;
  if (detail === null)
    return <SectionStatus>This listing no longer exists.</SectionStatus>;
  const { listing, requests, removable } = detail;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await remove({ id, reason });
      onRemoved(listing.name);
    } catch (e) {
      setError(
        errorMessage(e, "Couldn’t remove the listing. Please try again."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="m-0 text-[22px] font-extrabold tracking-tight text-forest">
        {listing.name}
      </h3>
      <div className="mt-3">
        <Field label="Owner">
          {listing.owner.name}
          {listing.owner.email ? ` · ${listing.owner.email}` : ""}
        </Field>
        <Field label="Category">{getCategory(listing.category).label}</Field>
        <Field label="Area">{listing.locationLabel}</Field>
        <Field label="Status">
          {STATUS_LABEL[listing.status]}
          {listing.isDemo ? " · demo data" : ""}
        </Field>
        <Field label="Listed">{formatDay(listing.createdAt)}</Field>
        <Field label="Requests">
          {requests.pending} pending · {requests.activeLoans} active loans ·{" "}
          {requests.finished} finished
        </Field>
        {listing.removedAt ? (
          <Field label="Removed">
            {formatDay(listing.removedAt)}
            {listing.removalReason ? ` · ${listing.removalReason}` : ""}
          </Field>
        ) : null}
      </div>
      {listing.status === "active" ? (
        <p className="mt-3 mb-0 text-[14px]">
          <a
            href={ROUTES.tool(listing.id)}
            target="_blank"
            rel="noreferrer"
            className="font-bold"
          >
            Open the public page
          </a>
        </p>
      ) : null}

      {confirming ? (
        <div className="mt-5">
          <p className="m-0 text-[14.5px] leading-normal text-ink-muted">
            The listing disappears for everyone. {requests.pending} pending
            request{requests.pending === 1 ? "" : "s"} will be cancelled; loan
            history is kept. This is recorded in the audit log.
          </p>
          <label className="mt-3 flex flex-col gap-2 text-[14.5px] font-bold text-forest">
            Reason (required)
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
      {listing.status === "active" && !removable ? (
        <p className="mt-4 mb-0 text-[14px] text-ink-soft">
          {listing.isDemo
            ? "Demo listings are managed by the seed script."
            : "Can’t be removed while a loan is arranged or under way."}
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
        {removable ? (
          confirming ? (
            <Button
              variant="danger"
              onClick={() => void submit()}
              disabled={busy || reason.trim().length < 3}
              className="min-h-[50px] flex-[1_1_160px] text-[15px] font-bold"
            >
              {busy ? "Removing…" : "Yes, remove listing"}
            </Button>
          ) : (
            <Button
              variant="danger"
              onClick={() => setConfirming(true)}
              className="min-h-[50px] flex-[1_1_160px] text-[15px] font-bold"
            >
              Remove listing
            </Button>
          )
        ) : null}
      </div>
    </>
  );
}
