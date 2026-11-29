"use client";

import { ConvexError } from "convex/values";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { formatShort } from "@/lib/dates";

/** Shared building blocks for the admin sections (existing styles only). */

export const ADMIN_CARD =
  "rounded-panel border border-solid border-[rgba(47,70,54,.07)] bg-surface shadow-panel-soft";

export const INPUT =
  "box-border h-[50px] w-full rounded-field border border-solid border-[rgba(47,70,54,.18)] bg-white px-4 text-base font-medium text-forest outline-none focus:border-primary focus:shadow-focus";

export const TEXTAREA =
  "box-border w-full resize-none rounded-field border border-solid border-[rgba(47,70,54,.18)] bg-white px-3.5 py-3 font-sans text-[15px] leading-[1.45] font-normal text-forest outline-none focus:border-primary focus:shadow-focus";

/** "Nov 28, 2026 · 10:24" in the admin's local time. */
export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${formatShort(d)}, ${d.getFullYear()} · ${hm}`;
}

/** "Nov 28, 2026" */
export function formatDay(ms: number): string {
  const d = new Date(ms);
  return `${formatShort(d)}, ${d.getFullYear()}`;
}

/** The message of a Convex error, or a fallback. */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ConvexError
    ? ((error.data as { message?: string }).message ?? fallback)
    : fallback;
}

export function SearchField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="relative block w-full md:max-w-[420px]">
      <span className="sr-only">{label}</span>
      <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-ink-soft">
        <Icon name="eye" size={18} />
      </span>
      <input
        type="search"
        value={value}
        maxLength={60}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(INPUT, "pl-11")}
      />
    </label>
  );
}

export function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "lavender" | "danger" | "warning";
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 flex-none items-center rounded-full px-2.5 text-xs font-bold whitespace-nowrap",
        tone === "neutral" && "bg-hover-sage text-forest",
        tone === "lavender" && "bg-lavender text-primary-deep",
        tone === "danger" && "bg-danger-bg text-danger",
        tone === "warning" && "bg-warning-bg text-warning-fg",
      )}
    >
      {children}
    </span>
  );
}

export function SectionStatus({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="m-0 py-10 text-center text-ink-soft">
      {children}
    </p>
  );
}

export function LoadMore({
  status,
  onLoadMore,
}: {
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  onLoadMore: () => void;
}) {
  if (status !== "CanLoadMore" && status !== "LoadingMore") return null;
  return (
    <div className="mt-4 flex justify-center">
      <Button
        variant="neutral"
        onClick={onLoadMore}
        disabled={status === "LoadingMore"}
        className="min-h-[46px] px-6 text-[15px] font-bold"
      >
        {status === "LoadingMore" ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}

export function StatCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: number | undefined;
  icon: IconName;
}) {
  return (
    <div className={cn(ADMIN_CARD, "flex items-center gap-4 p-5")}>
      <span className="flex size-12 flex-none items-center justify-center rounded-full bg-lavender text-primary">
        <Icon name={icon} size={22} />
      </span>
      <div className="min-w-0">
        <div className="text-[28px] leading-none font-extrabold text-forest">
          {value ?? "–"}
        </div>
        <div className="mt-1.5 text-sm font-semibold text-ink-soft">
          {label}
        </div>
      </div>
    </div>
  );
}

/** A detail row in an admin dialog. */
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-solid border-[rgba(47,70,54,.08)] py-2.5 last:border-b-0">
      <span className="text-[13px] font-semibold text-ink-soft">{label}</span>
      <span className="text-[15px] text-forest">{children}</span>
    </div>
  );
}
