"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "./auth-provider";
import { ApiError } from "../../lib/api/errors";

function logoutMessage(error: ApiError): string {
  if (error.status === 403) return "Sign-out could not be verified. Refresh the page or try again.";
  if (error.status === 429) return "Too many requests. Wait before trying to sign out again.";
  if (error.kind === "timeout") return "Sign-out timed out. We couldn’t confirm it completed. Please try again.";
  if (error.kind === "network") return "We couldn’t confirm sign-out. Check your connection and try again.";
  return "We couldn’t confirm sign-out. Please try again.";
}

export function LogoutButton() {
  const { logout } = useAuth();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [seconds, setSeconds] = useState(0);
  const coolingDown = seconds > 0;
  const deadline = useRef(0);
  const locked = useRef(false);
  const mounted = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const done = useRef(false);
  // Next keeps a left page. After a confirmed sign-out, unlock it for the next visit.
  useLayoutEffect(() => () => {
    if (!done.current) return;
    done.current = false;
    locked.current = false;
    setPending(false);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { if (message) alert.current?.focus(); }, [message]);
  useEffect(() => {
    if (!coolingDown) return;
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [coolingDown]);

  async function signOut() {
    if (locked.current || Date.now() < deadline.current) return;
    locked.current = true;
    setPending(true);
    setMessage("");
    let confirmed = false;
    try {
      // The provider accepts 204 or 401. Do not abort a server-side mutation.
      await logout();
      confirmed = true;
      if (mounted.current) {
        done.current = true;
        router.replace("/login");
        router.refresh();
      }
    } catch (cause) {
      if (!mounted.current) return;
      const error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to confirm sign-out");
      if (error.status === 429) {
        const delay = Math.min(300, Math.max(1, error.retryAfterSeconds ?? 60));
        deadline.current = Date.now() + delay * 1000;
        setSeconds(delay);
      }
      setMessage(logoutMessage(error));
    } finally {
      // A page left while waiting will not navigate, so unlock it too.
      if (!confirmed || !mounted.current) {
        locked.current = false;
        setPending(false);
      }
    }
  }

  return (
    <div className="w-full sm:w-auto sm:max-w-sm">
      <button type="button" disabled={pending || coolingDown} onClick={() => void signOut()}
        className="rounded-lg border border-emerald-900 px-4 py-2.5 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-60">
        {pending ? "Signing out…" : coolingDown ? `Try again in ${seconds}s` : message ? "Try signing out again" : "Sign out"}
      </button>
      <p role="status" aria-live="polite" className="mt-1 text-xs text-slate-600">{pending ? "Signing out. Please wait." : coolingDown ? `Wait ${seconds} seconds before retrying.` : ""}</p>
      {message && <p ref={alert} role="alert" tabIndex={-1} className="mt-2 rounded bg-red-50 p-3 text-sm leading-6 text-red-800 focus-visible:outline-2 focus-visible:outline-red-700">{message}</p>}
    </div>
  );
}
