import type { Metadata } from "next";

import { AdminListings } from "@/features/admin/AdminListings";

export const metadata: Metadata = {
  title: "Admin · Listings",
};

/**
 * Admin dashboard (Phase 9): gated in proxy.ts (signed in) and checked for
 * the admin role in Convex on every query and mutation.
 */
export const instant = false;

export default function Page() {
  return <AdminListings />;
}
