"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useProtectedSession } from "./use-protected-session";
import { useAuth } from "../auth/auth-provider";
import { AuthenticatedNavigation } from "../navigation/authenticated-navigation";
import { DashboardLoading } from "./dashboard-loading";

/** Context drives display only; server checks and FastAPI enforce access. */
export function DashboardShell({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [initialIdentity] = useState(auth.user?.id);
  useProtectedSession();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = root.current;
    element?.setAttribute("data-session-ready", "true");
    return () => element?.removeAttribute("data-session-ready");
  }, []);
  return (
    <div ref={root} className="mx-auto w-full max-w-6xl px-6 sm:px-10">
      <AuthenticatedNavigation />
      <main className="py-10 sm:py-14">
        {auth.status === "authenticated" && auth.user.id === initialIdentity ? children : (auth.status === "loading" || auth.status === "authenticated") ? <DashboardLoading /> :
          <p role="status" className="text-sm leading-6 text-slate-600">{auth.status === "error" ? "Your session is unverified. Dashboard content is hidden. You can retry signing out above or reload the page to verify your session." : "You are signed out. Dashboard content is hidden."}</p>}
      </main>
    </div>
  );
}
