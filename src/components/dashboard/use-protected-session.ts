"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { subscribeAuthChanges } from "../../lib/auth/events";
import { useAuth } from "../auth/auth-provider";

/** Refresh an existing protected tab when it becomes active again. No polling. */
export function useProtectedSession() {
  const { refreshSession } = useAuth();
  const router = useRouter();
  useEffect(() => {
    let active = true;
    let checking = false;
    const verify = (force = false) => {
      const pathname = window.location.pathname;
      if (!active || checking || (!force && document.visibilityState !== "visible") ||
          (pathname !== "/dashboard" && !pathname.startsWith("/dashboard/"))) return;
      checking = true;
      void refreshSession().then(() => {
        // 401 is a confirmed anonymous result; the server gate handles redirect.
        // A successful identity change also needs a fresh, keyed server subtree.
        if (active) router.refresh();
      }).catch(() => {
        // Context exposes verification errors and hides private content. Do not
        // interpret outages (or a pending auth mutation) as confirmed logout.
      }).finally(() => { checking = false; });
    };
    const activated = () => verify();
    const restored = (event: PageTransitionEvent) => { if (event.persisted) verify(); };
    const unsubscribe = subscribeAuthChanges(() => verify(true));
    window.addEventListener("focus", activated);
    document.addEventListener("visibilitychange", activated);
    window.addEventListener("pageshow", restored);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("focus", activated);
      document.removeEventListener("visibilitychange", activated);
      window.removeEventListener("pageshow", restored);
    };
  }, [refreshSession, router]);
}
