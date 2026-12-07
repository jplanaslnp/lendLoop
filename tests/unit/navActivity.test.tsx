import { render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  NavActivityProvider,
  useNavActivity,
} from "@/features/notifications/NavActivity";

const state = vi.hoisted(() => ({
  authenticated: true,
  pathname: "/explore",
  unread: { borrowing: false, lending: false } as
    { borrowing: boolean; lending: boolean } | undefined,
  queryArgs: [] as unknown[],
}));
const markSeen = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({
    isAuthenticated: state.authenticated,
    isLoading: false,
  }),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    expect(getFunctionName(ref)).toBe("activity:unread");
    state.queryArgs.push(args);
    return args === "skip" ? undefined : state.unread;
  },
  useMutation: () => markSeen,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
}));

function Dots() {
  const { borrowing, lending } = useNavActivity();
  return (
    <p>
      borrowing:{String(borrowing)} lending:{String(lending)}
    </p>
  );
}

const view = () =>
  render(
    <NavActivityProvider>
      <Dots />
    </NavActivityProvider>,
  );

beforeEach(() => {
  state.authenticated = true;
  state.pathname = "/explore";
  state.unread = { borrowing: false, lending: false };
  state.queryArgs = [];
  markSeen.mockClear();
});

describe("NavActivityProvider", () => {
  it("shows no dots without the provider", () => {
    render(<Dots />);
    expect(screen.getByText("borrowing:false lending:false")).toBeTruthy();
  });

  it("shows a dot only for tabs with news", () => {
    state.unread = { borrowing: false, lending: true };
    view();
    expect(screen.getByText("borrowing:false lending:true")).toBeTruthy();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it("skips the query and shows nothing when signed out", () => {
    state.authenticated = false;
    state.unread = { borrowing: true, lending: true };
    view();
    expect(state.queryArgs).toEqual(["skip"]);
    expect(screen.getByText("borrowing:false lending:false")).toBeTruthy();
    expect(markSeen).not.toHaveBeenCalled();
  });

  it("hides the open tab's dot and marks it seen", () => {
    state.pathname = "/lending";
    state.unread = { borrowing: true, lending: true };
    view();
    expect(screen.getByText("borrowing:true lending:false")).toBeTruthy();
    expect(markSeen).toHaveBeenCalledWith({ tab: "lending" });
  });

  it("marks the open tab seen again when news arrives on it", () => {
    state.pathname = "/borrowing";
    const { rerender } = view();
    expect(markSeen).toHaveBeenCalledTimes(1);
    state.unread = { borrowing: true, lending: false };
    rerender(
      <NavActivityProvider>
        <Dots />
      </NavActivityProvider>,
    );
    expect(markSeen).toHaveBeenCalledTimes(2);
  });
});
