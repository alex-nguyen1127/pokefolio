import "server-only";

import { redirect } from "next/navigation";
import { getServerSession } from "../../lib/auth/server";
import { safeReturnPath } from "../../lib/auth/redirect";
import { AuthProvider } from "./auth-provider";
import { LoginForm } from "./login-form";
import { LoginServiceError } from "./login-service-error";

export type LoginSearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Called under the page's Suspense boundary; never cache session or query data. */
export async function LoginSession({ searchParams }: { searchParams: LoginSearchParams }) {
  const params = await searchParams;
  const returnTo = safeReturnPath(params.next);
  const session = await getServerSession();
  if (session.status === "authenticated") redirect(returnTo);
  if (session.status === "error") return <LoginServiceError />;

  return (
    <AuthProvider initialState={session}>
      <section aria-labelledby="login-heading">
        <p className="mb-3 text-xs font-semibold tracking-[0.16em] text-emerald-700">YOUR COLLECTION. A CLEARER VIEW.</p>
        <h1 id="login-heading" className="text-3xl font-semibold tracking-tight">Welcome back</h1>
        <p className="mt-3 mb-7 text-sm leading-6 text-slate-600">Sign in to see your collection with a little more perspective.</p>
        <LoginForm returnTo={returnTo} accountCreated={params.registered === "1"} />
      </section>
    </AuthProvider>
  );
}
