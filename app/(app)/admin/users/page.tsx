import type { Metadata } from "next";

import { AdminUsers } from "@/features/admin/AdminUsers";

export const metadata: Metadata = {
  title: "Admin · Users",
};

/**
 * Admin dashboard (Phase 9): gated in proxy.ts (signed in) and checked for
 * the admin role in Convex on every query and mutation.
 */
export const instant = false;

export default function Page() {
  return <AdminUsers />;
}
