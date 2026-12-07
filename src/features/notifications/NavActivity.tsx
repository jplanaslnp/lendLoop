"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { usePathname } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

import { ROUTES } from "@/config/navigation";

import { api } from "@convex/_generated/api";

/** Whether the Borrowing / Lending tabs show their dot. */
export type NavActivity = { borrowing: boolean; lending: boolean };

const NONE: NavActivity = { borrowing: false, lending: false };

// Without the provider (signed out, tests) no dot is shown.
const NavActivityContext = createContext<NavActivity>(NONE);

export function useNavActivity(): NavActivity {
  return useContext(NavActivityContext);
}

function tabFor(pathname: string | null): keyof NavActivity | null {
  if (pathname === ROUTES.borrowing) return "borrowing";
  if (pathname === ROUTES.lending) return "lending";
  return null;
}

/**
 * Reads the caller's news from Convex (`activity.unread`) and, while
 * Borrowing or Lending is open, marks that tab as seen: when it opens and
 * again whenever news arrives on it. The open tab never shows its own dot.
 */
export function NavActivityProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useConvexAuth();
  const news = useQuery(api.activity.unread, isAuthenticated ? {} : "skip");
  const markSeen = useMutation(api.activity.markSeen);
  const tab = tabFor(usePathname());
  const openedTab = useRef<keyof NavActivity | null>(null);
  const hasNewsHere = tab !== null && news?.[tab] === true;

  useEffect(() => {
    const entered = tab !== openedTab.current;
    openedTab.current = tab;
    if (!isAuthenticated || tab === null || !(entered || hasNewsHere)) return;
    markSeen({ tab }).catch(() => {
      // The dot simply stays until the next visit.
    });
  }, [isAuthenticated, tab, hasNewsHere, markSeen]);

  const value = useMemo<NavActivity>(
    () => ({
      borrowing: news?.borrowing === true && tab !== "borrowing",
      lending: news?.lending === true && tab !== "lending",
    }),
    [news, tab],
  );

  return (
    <NavActivityContext.Provider value={value}>
      {children}
    </NavActivityContext.Provider>
  );
}
