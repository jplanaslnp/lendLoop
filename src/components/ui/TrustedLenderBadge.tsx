import { cn } from "@/lib/cn";

import { Icon } from "./Icon";

/**
 * Admin-granted "Trusted Lender" designation (Phase 9), shown next to an
 * owner's name to signed-in members only. A trust signal, not a guarantee,
 * and it grants no permissions. `compact` is the icon-only form for tight
 * card rows (still announced to screen readers).
 */
export function TrustedLenderBadge({
  compact,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      title="Trusted Lender"
      className={cn(
        "inline-flex flex-none items-center rounded-full bg-lavender font-bold text-primary-deep",
        compact
          ? "size-[18px] justify-center"
          : "h-6 gap-1 px-2 text-[11.5px] tracking-[.02em]",
        className,
      )}
    >
      <Icon name="check" size={compact ? 12 : 13} strokeWidth={2.6} />
      {compact ? (
        <span className="sr-only">Trusted Lender</span>
      ) : (
        "Trusted Lender"
      )}
    </span>
  );
}
