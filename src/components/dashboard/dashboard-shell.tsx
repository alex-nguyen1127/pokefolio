"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useProtectedSession } from "./use-protected-session";
import { useAuth } from "../auth/auth-provider";
import { AuthenticatedNavigation } from "../navigation/authenticated-navigation";
import { DashboardLoading } from "./dashboard-loading";

/** Context drives display only; server checks and FastAPI enforce access. */
export function DashboardShell({ children, current }: { children: ReactNode; current?: "dashboard" | "cards" | "history" | "analytics" }) {
  const auth = useAuth();
  const [initialIdentity] = useState(auth.user?.id);
  const root = useRef<HTMLDivElement>(null);
  useProtectedSession(root);
  const verified = auth.status === "authenticated" && auth.user.id === initialIdentity;
  // Whether the page was on screen when the current recheck started.
  const [wasVerified, setWasVerified] = useState(verified);
  if (auth.status !== "loading" && wasVerified !== verified) setWasVerified(verified);
  // While rechecking, the page stays mounted (so nothing typed is lost) but hidden:
  // "invisible" keeps its height and the scroll position, and removes it from
  // assistive technology. Any other outcome removes it.
  const rechecking = auth.status === "loading" && wasVerified;
  const content = useRef<HTMLDivElement>(null);
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (rechecking) {
      // Hiding the page drops focus, so remember where it was.
      const active = document.activeElement;
      focused.current = content.current?.contains(active) ? active : null;
      return;
    }
    const element = focused.current;
    focused.current = null;
    if (element instanceof window.HTMLElement && element.isConnected && document.activeElement === document.body) {
      element.focus({ preventScroll: true });
    }
  }, [rechecking]);
  const area = current === "cards" ? "Card" : "Dashboard";
  useEffect(() => {
    const element = root.current;
    element?.setAttribute("data-session-ready", "true");
    return () => element?.removeAttribute("data-session-ready");
  }, []);
  return (
    <div ref={root} className="mx-auto w-full max-w-6xl px-6 sm:px-10">
      <AuthenticatedNavigation current={current} />
      <main className="py-10 sm:py-14">
        {!verified && ((auth.status === "loading" || auth.status === "authenticated") ?
          // A zero-height holder, so showing this does not move the hidden page.
          <div className={rechecking ? "h-0" : undefined}><DashboardLoading area={current} /></div> :
          <p role="status" className="text-sm leading-6 text-slate-600">{auth.status === "error" ? `Your session is unverified. ${area} content is hidden. You can retry signing out above or reload the page to verify your session.` : `You are signed out. ${area} content is hidden.`}</p>)}
        {(verified || rechecking) &&
          <div ref={content} className={rechecking ? "invisible" : undefined} inert={rechecking} data-session-covered={rechecking || undefined} aria-hidden={rechecking || undefined}>{children}</div>}
      </main>
    </div>
  );
}
