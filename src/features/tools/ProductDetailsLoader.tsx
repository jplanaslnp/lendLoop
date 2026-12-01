"use client";

import { useQuery } from "convex/react";

import { DesktopHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import type { ListingDetail } from "@/features/listings/types";
import { useGoBack } from "@/lib/useGoBack";
import { api } from "@convex/_generated/api";

import { ProductDetailsScreen } from "./ProductDetailsScreen";

/**
 * Live product data. Shows the server's public snapshot until the client
 * subscription answers (with owner details for members), and a not-found
 * state if the listing disappears while the page is open.
 */
export function ProductDetailsLoader({
  routeId,
  initial,
}: {
  routeId: string;
  initial: ListingDetail;
}) {
  const live = useQuery(api.listings.get, { id: routeId });
  if (live === null) return <ListingGone />;
  return <ProductDetailsScreen routeId={routeId} tool={live ?? initial} />;
}

function ListingGone() {
  const goBack = useGoBack();
  return (
    <div className="min-h-screen bg-sage pb-16">
      <DesktopHeader active="explore" />
      <main className="mx-auto max-w-[760px] px-4 pt-16">
        <div role="alert">
          <EmptyState
            title="This tool is no longer available"
            description="It may have been removed by its owner."
            className="rounded-[20px] bg-surface px-6 py-[72px]"
          />
        </div>
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={goBack}
            className="flex h-[38px] items-center gap-2 rounded-full border border-solid border-[rgba(47,70,54,.08)] bg-surface pr-4 pl-3 text-sm font-semibold whitespace-nowrap text-forest hover:bg-white"
          >
            <Icon name="arrowLeft" size={16} strokeWidth={2.2} />
            Back
          </button>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
