"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { useAuth } from "./auth-provider";
import { safeReturnPath } from "../../lib/auth/redirect";
import { ApiError } from "../../lib/api/errors";

type Field = "email" | "password";
type Errors = Partial<Record<Field, string>>;
const inputClass = "mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-3 text-base text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15 disabled:bg-slate-50 aria-invalid:border-red-600";

function failureMessage(error: ApiError): string {
  if (error.status === 401) return "Invalid email or password.";
  if (error.status === 422) return "We couldn't accept those details. Review the highlighted fields and try again.";
  if (error.status === 403) return "Your request could not be verified. Refresh the page and try again.";
  if (error.status === 429) return "Too many attempts. Please wait before trying again.";
  if (error.kind === "timeout") return "Sign-in timed out. Please try again.";
  if (error.kind === "network") return "We couldn't confirm sign-in. Check your connection and try again.";
  return "We couldn't confirm sign-in. Please try again later.";
}

const noSubscription = () => () => {};

export function LoginForm({ returnTo = "/dashboard", accountCreated = false }: { returnTo?: string; accountCreated?: boolean }) {
  const { login } = useAuth();
  const router = useRouter();
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const coolingDown = secondsRemaining > 0;
  const cooldownUntil = useRef(0);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  // False in server HTML and until hydration: a click then would submit natively
  // and lose what was typed. The inputs stay usable, and keep their text.
  const ready = useSyncExternalStore(noSubscription, () => true, () => false);

  // Next keeps a left page. After a success, unlock it for the next visit.
  useLayoutEffect(() => () => {
    if (!done.current) return;
    done.current = false;
    submitting.current = false;
    setPending(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (message) alert.current?.focus();
  }, [message]);

  useEffect(() => {
    if (!coolingDown) return;
    const timer = setInterval(() => {
      setSecondsRemaining(Math.max(0, Math.ceil((cooldownUntil.current - Date.now()) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [coolingDown]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || Date.now() < cooldownUntil.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    const next: Errors = {};
    if (!email) next.email = "Enter your email address.";
    else if ([...email].length > 255) next.email = "Use an email address with no more than 255 characters.";
    // Basic format feedback only. FastAPI EmailStr remains authoritative.
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) next.email = "Enter a valid email address.";
    if (!password) next.password = "Enter a password.";
    else if ([...password].length < 12 || [...password].length > 128) next.password = "Use between 12 and 128 characters.";
    setErrors(next);
    setMessage("");
    const firstField = (Object.keys(next) as Field[])[0];
    if (firstField) {
      (form.elements.namedItem(firstField) as HTMLInputElement)?.focus();
      return;
    }

    submitting.current = true;
    setPending(true);
    let succeeded = false;
    try {
      // Context publishes the validated user; the browser manages the cookie.
      await login({ email, password });
      succeeded = true;
      form.reset();
      if (mounted.current) {
        done.current = true;
        router.replace(safeReturnPath(returnTo));
        router.refresh();
      }
    } catch (cause) {
      if (!mounted.current) return;
      const error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to confirm sign-in");
      const fields: Errors = {};
      if (error.status === 422) {
        if (error.fieldErrors.email?.length) fields.email = error.fieldErrors.email.join(". ");
        if (error.fieldErrors.password?.length) fields.password = error.fieldErrors.password.join(". ");
      }
      if (error.status === 429) {
        // A bounded UI cooldown is advisory; backend rate limiting is authoritative.
        const seconds = Math.min(300, Math.max(1, error.retryAfterSeconds ?? 60));
        cooldownUntil.current = Date.now() + seconds * 1000;
        setSecondsRemaining(seconds);
      }
      setErrors(fields);
      setMessage(failureMessage(error));
    } finally {
      // Keep the form locked after success while the router completes navigation.
      // A page left while waiting will not navigate, so unlock it too.
      if (!succeeded || !mounted.current) {
        submitting.current = false;
        setPending(false);
      }
    }
  }

  return (
    <>
      {accountCreated && <p role="status" className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm leading-6 text-emerald-900">Account created. Sign in to continue.</p>}
      <form method="post" noValidate onSubmit={handleSubmit} aria-busy={pending} className="space-y-5">
        <div>
          <label htmlFor="login-email" className="text-sm font-medium">Email address</label>
          <input id="login-email" name="email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required disabled={pending}
            aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "login-email-error" : undefined} className={inputClass} placeholder="you@example.com" />
          <p id="login-email-error" aria-live="polite" className={errors.email ? "mt-2 text-sm text-red-700" : "sr-only"}>{errors.email}</p>
        </div>
        <div>
          <label htmlFor="login-password" className="text-sm font-medium">Password</label>
          <input id="login-password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" required disabled={pending}
            aria-invalid={Boolean(errors.password)} aria-describedby={`login-password-hint${errors.password ? " login-password-error" : ""}`} className={inputClass} />
          <p id="login-password-hint" className="mt-2 text-xs leading-5 text-slate-500">Enter your PokéFolio password (12–128 characters).</p>
          <p id="login-password-error" aria-live="polite" className={errors.password ? "mt-2 text-sm text-red-700" : "sr-only"}>{errors.password}</p>
        </div>
        <button type="button" aria-pressed={showPassword} aria-controls="login-password" onClick={() => setShowPassword(value => !value)}
          className="rounded text-sm font-medium text-slate-600 underline decoration-slate-300 underline-offset-4 hover:text-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
          {showPassword ? "Hide password" : "Show password"}
        </button>
        {message && <div ref={alert} tabIndex={-1} role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm leading-6 text-red-800 outline-none focus-visible:ring-2 focus-visible:ring-red-700">{message}</div>}
        <div>
          <button type="submit" disabled={!ready || pending || coolingDown} className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-900 px-4 py-3.5 text-sm font-semibold text-white transition hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-60">
            {pending && <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white motion-reduce:animate-none" />}
            {pending ? "Signing in…" : coolingDown ? `Try again in ${secondsRemaining}s` : "Sign in"}
          </button>
          <p role="status" aria-live="polite" className="mt-2 min-h-5 text-center text-xs text-slate-600">
            {pending ? "Signing you in. Please wait." : coolingDown ? `Please wait ${secondsRemaining} seconds before trying again.` : ""}
          </p>
        </div>
        <p className="border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
          New to PokéFolio?{" "}
          <Link href="/register" prefetch={false} className="rounded font-semibold text-emerald-800 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Create an account</Link>
        </p>
      </form>
    </>
  );
}
