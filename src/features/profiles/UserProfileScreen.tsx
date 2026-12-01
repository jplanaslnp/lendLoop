"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import type { ReactNode } from "react";

import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import {
  DesktopHeader,
  MobileBrandHeader,
} from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { PersonAvatar } from "@/components/ui/PersonAvatar";
import { TrustedLenderBadge } from "@/components/ui/TrustedLenderBadge";
import { getCategory } from "@/config/categories";
import { ROUTES } from "@/config/navigation";
import { RequireAuth } from "@/features/auth/RequireAuth";
import { useConvexProfile } from "@/features/auth/useConvexProfile";
import { cn } from "@/lib/cn";
import { useGoBack } from "@/lib/useGoBack";
import { avatarSrc, firstName, PEOPLE, type PersonId } from "@/mocks/people";
import { PUBLIC_PROFILES, toolImage } from "@/mocks/profiles";
import { api } from "@convex/_generated/api";

import {
  HistoryList,
  type HistoryListRow,
  ItemRowContent,
  ItemTile,
  PROFILE_CARD,
  ProfileMeta,
  SectionHeading,
} from "./ProfileParts";

type ProfileView = {
  name: string;
  first: string;
  imageUrl: string | null;
  isTrustedLender: boolean;
  area: string | null;
  /** Demo profiles only. */
  memberSince?: string;
  items: readonly {
    id: string;
    name: string;
    categoryLabel: string;
    image: string;
    available: boolean;
  }[];
  /** Demo profiles only: real members' loans stay private. */
  activity: readonly HistoryListRow[];
};

/** A real member's profile (Convex), for signed-in members only. */
export function MemberProfileScreen({ userId }: { userId: string }) {
  // Wait for the viewer's own profile: before that, Convex answers null.
  const viewer = useConvexProfile();
  const profile = useQuery(api.profiles.get, viewer ? { id: userId } : "skip");

  if (!profile) {
    return (
      <ProfileShell>
        {profile === undefined ? (
          <p role="status" className="m-0 py-10 text-center text-ink-soft">
            Loading profile…
          </p>
        ) : (
          <div role="alert">
            <EmptyState
              title="This profile isn't available"
              description="The member may have left LendLoop."
              className="rounded-[20px] bg-surface px-6 py-[72px]"
            />
          </div>
        )}
      </ProfileShell>
    );
  }

  return (
    <ProfileShell>
      <ProfileContent
        profile={{
          name: profile.displayName,
          first: profile.displayName.split(" ")[0] ?? profile.displayName,
          imageUrl: profile.imageUrl,
          isTrustedLender: profile.isTrustedLender,
          area: profile.area,
          items: profile.items.map((item) => ({
            id: item.id,
            name: item.name,
            categoryLabel: getCategory(item.category).label,
            image: item.mainPhoto ?? "",
            available: item.availability === "available",
          })),
          activity: [],
        }}
      />
    </ProfileShell>
  );
}

/** A fictional demo neighbour's profile (mock data from the design). */
export function UserProfileScreen({ personId }: { personId: PersonId }) {
  const person = PEOPLE[personId];
  const profile = PUBLIC_PROFILES[personId];

  return (
    <ProfileShell>
      <ProfileContent
        profile={{
          name: person.fullName,
          first: firstName(person),
          imageUrl: avatarSrc(personId),
          isTrustedLender: false,
          area: `${person.building} · Gent`,
          memberSince: person.memberSince,
          items: profile.items.map((item) => ({
            ...item,
            id: item.toolId,
            image: toolImage(item.image),
          })),
          activity: profile.activity.map((a, i) => ({
            key: `${a.name}-${i}`,
            name: a.name,
            image: toolImage(a.image),
            meta: `Lent to a neighbor · ${a.when}`,
            status: a.status,
            statusLabel: a.status === "borrowed" ? "On loan" : undefined,
          })),
        }}
      />
    </ProfileShell>
  );
}

/** Page frame with the Back button. */
function ProfileShell({ children }: { children: ReactNode }) {
  const goBack = useGoBack();
  return (
    <div className="min-h-screen bg-sage pb-[calc(96px+env(safe-area-inset-bottom))] md:pb-[72px]">
      <DesktopHeader />
      <MobileBrandHeader showAccount={false} />

      <RequireAuth>
        <main className="mx-auto box-border flex max-w-[1120px] flex-col gap-4 px-3.5 pt-[18px] md:gap-6 md:px-8 md:pt-8 xl:px-14">
          <div>
            <button
              type="button"
              onClick={goBack}
              className="flex h-[38px] items-center gap-2 rounded-full border border-solid border-[rgba(47,70,54,.08)] bg-surface pr-4 pl-3 text-sm font-semibold whitespace-nowrap text-forest hover:bg-white"
            >
              <Icon name="arrowLeft" size={16} strokeWidth={2.2} />
              Back
            </button>
          </div>

          {children}
        </main>
      </RequireAuth>

      <SiteFooter />
      <MobileBottomNav />
    </div>
  );
}

/** Read-only profile content, as in the approved User Profile design. */
function ProfileContent({ profile }: { profile: ProfileView }) {
  const { name, first } = profile;

  return (
    <>
      <section
        aria-label="Public profile"
        className={cn(PROFILE_CARD, "flex items-center gap-4 md:gap-7")}
      >
        <span className="box-content size-[72px] flex-none overflow-hidden rounded-full border-4 border-solid border-white shadow-[0_4px_18px_-6px_rgba(47,70,54,.3)] md:size-[88px]">
          <PersonAvatar
            name={name}
            imageUrl={profile.imageUrl}
            alt={name}
            size={88}
            fluid
          />
        </span>
        <div className="flex min-w-0 flex-col gap-1.5 md:gap-2">
          <h1 className="mt-0 mb-1 text-[22px] leading-[1.1] font-extrabold tracking-tighter text-forest md:text-[32px]">
            {name}
          </h1>
          {profile.isTrustedLender ? (
            <TrustedLenderBadge className="self-start" />
          ) : null}
          {profile.area ? (
            <ProfileMeta icon="building">{profile.area}</ProfileMeta>
          ) : null}
          {profile.memberSince ? (
            <ProfileMeta icon="calendar">
              Member since {profile.memberSince}
            </ProfileMeta>
          ) : null}
        </div>
      </section>

      <section aria-label="Shared items" className={PROFILE_CARD}>
        <SectionHeading
          title={`Items shared by ${first}`}
          subtitle={`Objects ${first} is sharing with neighbors.`}
        />
        {profile.items.length === 0 ? (
          <EmptyState
            title={`${first} isn't sharing anything right now`}
            description="Items they share will appear here."
            className="rounded-2xl px-5 py-10"
            titleClassName="text-base"
            descriptionClassName="mt-1.5 text-sm"
          />
        ) : null}
        <div className="hidden grid-cols-2 gap-[22px] md:grid bp980:grid-cols-3">
          {profile.items.map((item) => (
            <Link
              key={item.id}
              href={ROUTES.tool(item.id)}
              className="flex min-w-0 flex-col overflow-hidden rounded-card border border-solid border-[rgba(47,70,54,.08)] bg-surface text-forest shadow-card transition-[transform,box-shadow] duration-[250ms] ease-in-out hover:-translate-y-[3px] hover:text-forest hover:shadow-card-hover"
            >
              <ItemTile
                image={item.image}
                name={item.name}
                categoryLabel={item.categoryLabel}
                available={item.available}
              />
            </Link>
          ))}
        </div>
        <div className="flex flex-col md:hidden">
          {profile.items.map((item, i) => (
            <Link
              key={item.id}
              href={ROUTES.tool(item.id)}
              className={cn(
                "grid grid-cols-[72px_minmax(0,1fr)_auto_18px] items-center gap-3 py-2.5 text-forest hover:text-forest",
                i > 0 && "border-t border-solid border-[rgba(47,70,54,.08)]",
              )}
            >
              <ItemRowContent
                image={item.image}
                name={item.name}
                categoryLabel={item.categoryLabel}
                available={item.available}
              />
              <Icon name="chevronRight" size={18} />
            </Link>
          ))}
        </div>
      </section>

      {profile.activity.length > 0 ? (
        <section aria-label="Sharing activity" className={PROFILE_CARD}>
          <SectionHeading
            title="Sharing activity"
            subtitle={`Recent loans of ${first}'s items. Borrower details stay private.`}
            icon="lend"
          />
          <HistoryList rows={profile.activity} />
        </section>
      ) : null}
    </>
  );
}
