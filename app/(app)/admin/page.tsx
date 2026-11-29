import type { Metadata } from "next";

import { AdminOverview } from "@/features/admin/AdminOverview";

export const metadata: Metadata = {
  title: "Admin",
};

/**
 * Admin dashboard (Phase 9): gated in proxy.ts (signed in) and checked for
 * the admin role in Convex on every query and mutation.
 */
export const instant = false;

export default function Page() {
  return <AdminOverview />;
}
