"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { subscribeAuthChanges } from "../../lib/auth/events";
import { useAuth } from "../auth/auth-provider";
import type { User } from "../../lib/auth/types.js";

// Which page instance first showed each server validation. Next can rebuild a
// page from a payload it kept, long after the server checked the session.
const shownSnapshots = new WeakMap<object, object>();

// Set on the DOM itself, so it applies before React has rendered anything.
function cover(element: HTMLElement | null) {
  if (!element) return;
  element.style.visibility = "hidden";
  element.setAttribute("inert", "");
  element.setAttribute("data-session-covered", "");
}
function uncover(element: HTMLElement | null) {
  element?.style.removeProperty("visibility");
  element?.removeAttribute("inert");
  element?.removeAttribute("data-session-covered");
}

/**
 * The gate for every protected page. A server validation shows its page once.
 * Whenever that page can be seen again (a kept route shown again, a page rebuilt
 * from a kept payload, a tab or document brought back), it is hidden before it
 * is painted, until a new check succeeds for the same user. No polling.
 */
export function useProtectedSession(root: RefObject<HTMLElement | null>) {
  const { refreshSession, suspend, snapshot, status, user } = useAuth();
  const router = useRouter();
  // The identity the server rendered this page for, and the one it currently shows.
  const [rendered] = useState(user);
  const shown = useRef<User | null>(user);
  const [instance] = useState(() => ({}));
  const mounted = useRef(false);
  const removing = useRef(false);
  const covered = useRef(false);
  const due = useRef(false);

  useLayoutEffect(() => {
    const element = root.current;
    // Strict Mode removes and re-adds effects at once; a real hide lasts longer.
    const replayed = removing.current;
    const owner = snapshot && shownSnapshots.get(snapshot);
    const again = !replayed && (mounted.current || (owner !== undefined && owner !== instance));
    const background = document.visibilityState === "hidden";
    mounted.current = true;
    if (snapshot) shownSnapshots.set(snapshot, instance);
    if (again || (!replayed && background)) {
      covered.current = true;
      due.current = !background;
      cover(element);
      suspend();
    } else if (!covered.current) {
      uncover(element);
    }
    return () => {
      cover(element);
      removing.current = true;
      queueMicrotask(() => { removing.current = false; });
    };
  }, [root, snapshot, instance, suspend]);

  // Once React itself hides or removes the content, the DOM cover is not needed.
  useLayoutEffect(() => {
    if (status === "authenticated") return;
    covered.current = false;
    uncover(root.current);
  });

  useEffect(() => {
    if (status !== "loading") shown.current = status === "authenticated" ? user : null;
  }, [status, user]);

  useEffect(() => {
    let active = true;
    let checking = false;
    let announced = false;
    let generation = 0;
    const hide = () => {
      // Whatever a check in flight says is older than this moment.
      generation++;
      checking = false;
      announced = false;
      covered.current = true;
      cover(root.current);
      suspend();
    };
    const check = () => {
      checking = true;
      announced = false;
      const current = generation;
      const before = shown.current;
      const isRendered = (other: User | null) =>
        rendered !== null && other?.id === rendered.id && other.email === rendered.email;
      void refreshSession().then(verified => {
        if (current !== generation) return;
        checking = false;
        // The same user, still on screen, keeps the page and what was typed into it.
        // Otherwise the server gate redirects (401 is a confirmed anonymous result)
        // or sends a fresh, keyed subtree (new identity, or signing in again).
        if (active && !(isRendered(before) && isRendered(verified))) router.refresh();
        // An answer received in the background is stale by the time it is seen.
        if (verified && document.visibilityState === "hidden") hide();
        // Started at once, so a page about to be shown again stays hidden.
        else if (announced && verified) verify(true);
      }, () => {
        // Context exposes verification errors and hides private content. Do not
        // interpret outages (or a pending auth mutation) as confirmed logout.
        if (current === generation) checking = false;
      });
    };
    const verify = (force = false) => {
      const pathname = window.location.pathname;
      if (!active || (!force && document.visibilityState !== "visible") ||
          (pathname !== "/dashboard" && !pathname.startsWith("/dashboard/"))) return;
      if (checking) {
        // Another tab's change may be newer than the answer already on its way.
        if (force) announced = true;
        return;
      }
      check();
    };
    const activated = () => verify();
    const visibility = () => {
      if (document.visibilityState === "hidden") hide();
      else verify();
    };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) verify(); };
    const unsubscribe = subscribeAuthChanges(() => verify(true));
    window.addEventListener("focus", activated);
    document.addEventListener("visibilitychange", visibility);
    // A document kept for Back is painted before any event: hide it on the way out.
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restored);
    // Shown again. Deferred until the provider's own effects are back.
    queueMicrotask(() => {
      if (!active || !due.current) return;
      due.current = false;
      check();
    });
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("focus", activated);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restored);
    };
  }, [root, refreshSession, suspend, rendered, router]);
}
