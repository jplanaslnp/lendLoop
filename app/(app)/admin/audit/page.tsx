import type { Metadata } from "next";

import { AdminAudit } from "@/features/admin/AdminAudit";

export const metadata: Metadata = {
  title: "Admin · Audit Log",
};

/**
 * Admin dashboard (Phase 9): gated in proxy.ts (signed in) and checked for
 * the admin role in Convex on every query and mutation.
 */
export const instant = false;

export default function Page() {
  return <AdminAudit />;
}
