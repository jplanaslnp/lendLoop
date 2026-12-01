import type { Metadata } from "next";

import {
  MemberProfileScreen,
  UserProfileScreen,
} from "@/features/profiles/UserProfileScreen";
import { isPersonId, PEOPLE } from "@/mocks/people";

/**
 * Demo neighbours (mock ids) are prerendered. Any other id is a real
 * member's link ("k7m2p9xq-marc-soler", found by its code only). Convex returns
 * that profile only to signed-in members, so it loads in the browser and
 * the page title never includes the name.
 */
export const instant = false;

export function generateStaticParams() {
  return Object.keys(PEOPLE).map((id) => ({ id }));
}

export async function generateMetadata({
  params,
}: PageProps<"/users/[id]">): Promise<Metadata> {
  const { id } = await params;
  return { title: isPersonId(id) ? PEOPLE[id].fullName : "Member profile" };
}

export default async function UserProfilePage({
  params,
}: PageProps<"/users/[id]">) {
  const { id } = await params;
  return isPersonId(id) ? (
    <UserProfileScreen personId={id} />
  ) : (
    <MemberProfileScreen userId={id} />
  );
}
