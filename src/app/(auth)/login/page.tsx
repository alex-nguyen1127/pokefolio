import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginSession, type LoginSearchParams } from "../../../components/auth/login-session";

// This session gate may redirect or withhold child segments. It cannot promise
// instant navigation; keep validation and all private output request-time.
export const instant = false;

export const metadata: Metadata = {
  title: "Sign in | PokéFolio",
  description: "Sign in to your PokéFolio card portfolio.",
};

export default function LoginPage({ searchParams }: { searchParams: LoginSearchParams }) {
  return (
    <Suspense fallback={<p role="status" className="py-8 text-center text-sm text-slate-600">Checking your session…</p>}>
      <LoginSession searchParams={searchParams} />
    </Suspense>
  );
}
