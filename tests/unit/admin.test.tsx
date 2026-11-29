import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToolCard } from "@/components/listings/ToolCard";
import { AdminAudit } from "@/features/admin/AdminAudit";
import { AdminListings } from "@/features/admin/AdminListings";
import { AdminLoans } from "@/features/admin/AdminLoans";
import { AdminOverview } from "@/features/admin/AdminOverview";
import { AdminUsers } from "@/features/admin/AdminUsers";
import { AuthProvider } from "@/features/auth/AuthProvider";
import type { ListingCard } from "@/features/listings/types";
import type { Id } from "@convex/_generated/dataModel";

/**
 * Admin dashboard UI (Phase 9). Convex and Clerk are mocked; every admin
 * permission is enforced and tested in Convex (tests/convex/admin.test.ts).
 */
const state: {
  queries: Record<string, unknown>;
  pages: Record<string, unknown[]>;
  calls: Record<string, unknown[]>;
} = { queries: {}, pages: {}, calls: {} };

const mutations = {
  "admin:removeListing": vi.fn(async () => null),
  "admin:grantTrustedLender": vi.fn(async () => null),
  "admin:revokeTrustedLender": vi.fn(async () => null),
};

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    (state.calls[name] ??= []).push(args);
    return state.queries[name];
  },
  usePaginatedQuery: (
    ref: Parameters<typeof getFunctionName>[0],
    args: unknown,
  ) => {
    const name = getFunctionName(ref);
    (state.calls[name] ??= []).push(args);
    const page = state.pages[name];
    return page === undefined
      ? { results: [], status: "LoadingFirstPage", loadMore: vi.fn() }
      : { results: page, status: "Exhausted", loadMore: vi.fn() };
  },
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    mutations[getFunctionName(ref) as keyof typeof mutations],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
}));

const mockClerk = vi.hoisted(() => ({
  signOut: vi.fn(),
  loaded: true,
  addListener: () => () => {},
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
  useClerk: () => mockClerk,
  useUser: () => ({ isLoaded: true, user: null }),
  useSignIn: () => ({ signIn: {} }),
  useSignUp: () => ({ signUp: {} }),
}));

const withAuth = (ui: React.ReactNode) =>
  render(<AuthProvider>{ui}</AuthProvider>);

const person = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `u_${name}` as Id<"users">,
  name,
  email: null,
  role: "user" as const,
  isTrustedLender: false,
  isDemo: false,
  disabled: false,
  memberSince: new Date(2026, 0, 5).getTime(),
  ...extra,
});

const listing = {
  id: "l1" as Id<"listings">,
  name: "Hedge Trimmer",
  category: "garden" as const,
  status: "active" as const,
  locationLabel: "Patershol, Gent",
  photo: null,
  isDemo: false,
  createdAt: new Date(2026, 10, 1).getTime(),
  owner: person("Olive Tester"),
  removedAt: null,
  removalReason: null,
};

beforeEach(() => {
  state.queries = { "admin:whoami": { isAdmin: true } };
  state.pages = {};
  state.calls = {};
  Object.values(mutations).forEach((m) => m.mockReset());
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

describe("access", () => {
  it("shows non-admins a refusal and loads no admin data", () => {
    state.queries["admin:whoami"] = { isAdmin: false };
    withAuth(<AdminOverview />);
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Admin sections" }),
    ).toBeNull();
    expect(state.calls["admin:overview"]).toBeUndefined();
  });

  it("shows the sections to admins", () => {
    state.queries["admin:overview"] = {
      activeListings: 4,
      archivedListings: 2,
      removedListings: 1,
      totalRequests: 9,
      pendingRequests: 3,
      activeLoans: 2,
      overdueLoans: 1,
      trustedLenders: 5,
    };
    withAuth(<AdminOverview />);
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["Overview", "Listings", "Loans", "Users", "Audit Log"]);
    const stats = screen.getByRole("region", { name: "Platform statistics" });
    expect(
      within(stats).getByText("Trusted Lenders").previousSibling,
    ).toHaveTextContent("5");
    expect(
      within(stats).getByText("Overdue loans").previousSibling,
    ).toHaveTextContent("1");
  });
});

describe("listings", () => {
  it("removes a listing only after a confirmed reason", async () => {
    state.pages["admin:listings"] = [listing];
    state.queries["admin:listing"] = {
      listing,
      requests: { pending: 2, activeLoans: 0, finished: 1 },
      removable: true,
    };
    withAuth(<AdminListings />);
    fireEvent.click(
      screen.getByRole("button", { name: "Hedge Trimmer details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Listing details" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove listing" }),
    );
    expect(
      within(dialog).getByText(/2 pending requests will be cancelled/),
    ).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", {
      name: "Yes, remove listing",
    });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Prohibited item" },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(
        screen.getByText("Hedge Trimmer was removed."),
      ).toBeInTheDocument(),
    );
    expect(mutations["admin:removeListing"]).toHaveBeenCalledWith({
      id: "l1",
      reason: "Prohibited item",
    });
  });

  it("offers no removal while a loan is active, and shows server refusals", async () => {
    state.pages["admin:listings"] = [listing];
    state.queries["admin:listing"] = {
      listing,
      requests: { pending: 0, activeLoans: 1, finished: 0 },
      removable: false,
    };
    withAuth(<AdminListings />);
    fireEvent.click(
      screen.getByRole("button", { name: "Hedge Trimmer details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Listing details" });
    expect(
      within(dialog).queryByRole("button", { name: "Remove listing" }),
    ).toBeNull();
    expect(
      within(dialog).getByText(
        "Can’t be removed while a loan is arranged or under way.",
      ),
    ).toBeInTheDocument();
  });

  it("passes search and status filters to Convex", () => {
    state.pages["admin:listings"] = [];
    withAuth(<AdminListings />);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search listings" }),
      {
        target: { value: "hedge" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Removed" }));
    expect(state.calls["admin:listings"]?.at(-1)).toEqual({
      status: "removed",
      search: "hedge",
    });
    expect(screen.getByText("No listings found")).toBeInTheDocument();
  });
});

describe("loans (read-only)", () => {
  it("shows participants, period, reasons and history, with no actions", () => {
    state.pages["admin:loans"] = [
      {
        id: "r1",
        status: "declined",
        startDate: "2026-12-01",
        endDate: "2026-12-04",
        createdAt: new Date(2026, 10, 28, 9, 5).getTime(),
        dueAt: null,
        cancelReason: null,
        declineReason: "dates_taken",
        cancelledBy: null,
        listing: { id: "l1", name: "Hedge Trimmer", status: "active" },
        borrower: person("Bruno Tester"),
        owner: person("Olive Tester"),
        history: [
          {
            from: null,
            to: "pending",
            actor: "borrower",
            at: new Date(2026, 10, 28, 9, 5).getTime(),
            reason: null,
          },
          {
            from: "pending",
            to: "declined",
            actor: "system",
            at: new Date(2026, 10, 28, 10, 0).getTime(),
            reason: "dates_taken",
          },
        ],
      },
    ];
    withAuth(<AdminLoans />);
    expect(
      screen.getByText(
        /Bruno Tester borrows from Olive Tester · Dec 1 – Dec 3, 2026/,
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Hedge Trimmer loan details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Loan details" });
    expect(
      within(dialog).getAllByText("Dates given to another request").length,
    ).toBeGreaterThan(0);
    expect(within(dialog).getByText("Declined · System")).toBeInTheDocument();
    expect(within(dialog).getByText("Pending · Borrower")).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Close"]);
  });
});

describe("users and Trusted Lender", () => {
  const detail = (extra: Record<string, unknown> = {}) => ({
    user: person("Olive Tester"),
    activity: {
      listings: { active: 2, archived: 1, removed: 0 },
      lent: { total: 5, returned: 4, active: 1 },
      borrowed: { total: 1, returned: 1, active: 0 },
    },
    audit: [],
    isSelf: false,
    ...extra,
  });

  it("grants after confirmation, with an optional reason", async () => {
    state.pages["admin:users"] = [person("Olive Tester")];
    state.queries["admin:user"] = detail();
    withAuth(<AdminUsers />);
    fireEvent.click(
      screen.getByRole("button", { name: "Olive Tester details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Member details" });
    expect(
      within(dialog).getByText("5 requests · 4 returned · 1 active"),
    ).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Grant Trusted Lender" }),
    );
    expect(
      within(dialog).getByText(/It grants no extra permissions/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, grant" }));
    await waitFor(() =>
      expect(
        screen.getByText("Olive Tester is now a Trusted Lender."),
      ).toBeInTheDocument(),
    );
    expect(mutations["admin:grantTrustedLender"]).toHaveBeenCalledWith({
      userId: "u_Olive Tester",
      reason: undefined,
    });
  });

  it("requires a reason to revoke and shows server errors", async () => {
    mutations["admin:revokeTrustedLender"].mockRejectedValueOnce(
      new ConvexError({
        code: "NO_CHANGE",
        message: "This member isn’t a Trusted Lender.",
      }),
    );
    state.pages["admin:users"] = [
      person("Olive Tester", { isTrustedLender: true }),
    ];
    state.queries["admin:user"] = detail({
      user: person("Olive Tester", { isTrustedLender: true }),
    });
    withAuth(<AdminUsers />);
    fireEvent.click(
      screen.getByRole("button", { name: "Olive Tester details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Member details" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Revoke Trusted Lender" }),
    );
    const confirm = within(dialog).getByRole("button", { name: "Yes, revoke" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Item returned damaged" },
    });
    fireEvent.click(confirm);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "This member isn’t a Trusted Lender.",
    );
  });

  it("never offers admins a change to their own status", () => {
    state.pages["admin:users"] = [person("Dave Tester", { role: "admin" })];
    state.queries["admin:user"] = detail({
      user: person("Dave Tester", { role: "admin" }),
      isSelf: true,
    });
    withAuth(<AdminUsers />);
    fireEvent.click(
      screen.getByRole("button", { name: "Dave Tester details" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Member details" });
    expect(
      within(dialog).queryByRole("button", { name: /Trusted Lender/ }),
    ).toBeNull();
    expect(
      within(dialog).getByText(
        "You can’t change your own Trusted Lender status.",
      ),
    ).toBeInTheDocument();
  });
});

describe("audit log", () => {
  it("lists admin and operator actions with reasons", () => {
    state.pages["admin:auditLog"] = [
      {
        id: "a2",
        action: "listing_removed",
        admin: { id: "u_dave", name: "Dave Tester" },
        targetType: "listing",
        targetId: "l1",
        targetName: "Hedge Trimmer",
        reason: "Prohibited item",
        details: { listingName: "Hedge Trimmer", pendingRequestsCancelled: 2 },
        createdAt: new Date(2026, 10, 28, 11, 0).getTime(),
      },
      {
        id: "a1",
        action: "admin_role_granted",
        admin: null,
        targetType: "user",
        targetId: "u_dave",
        targetName: "Dave Tester",
        reason: null,
        details: { previousRole: "user" },
        createdAt: new Date(2026, 10, 28, 10, 0).getTime(),
      },
    ];
    withAuth(<AdminAudit />);
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toContain(
      "Dave Tester removed listing Hedge Trimmer (2 pending requests cancelled) · “Prohibited item”",
    );
    expect(items[1]).toContain("Operator made admin: Dave Tester");
    expect(
      screen.getByText("Entries can’t be edited or deleted."),
    ).toBeInTheDocument();
  });
});

describe("Trusted Lender badge", () => {
  const card = (trusted: boolean): ListingCard => ({
    id: "l1" as Id<"listings">,
    name: "Hedge Trimmer",
    category: "garden",
    condition: "good",
    description: "Sharp.",
    availability: "available",
    locationLabel: "Patershol, Gent",
    photos: [],
    owner: {
      profileId: "o",
      displayName: "Olive T.",
      imageUrl: null,
      isTrustedLender: trusted,
    },
  });

  it("appears next to trusted owners only", () => {
    const { rerender } = render(<ToolCard tool={card(true)} />);
    expect(screen.getByText("Trusted Lender")).toBeInTheDocument();
    rerender(<ToolCard tool={card(false)} />);
    expect(screen.queryByText("Trusted Lender")).toBeNull();
  });
});
