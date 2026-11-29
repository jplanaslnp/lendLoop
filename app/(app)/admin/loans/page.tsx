import type { Metadata } from "next";

import { AdminLoans } from "@/features/admin/AdminLoans";

export const metadata: Metadata = {
  title: "Admin · Loans",
};

/**
 * Admin dashboard (Phase 9): gated in proxy.ts (signed in) and checked for
 * the admin role in Convex on every query and mutation.
 */
export const instant = false;

export default function Page() {
  return <AdminLoans />;
}
