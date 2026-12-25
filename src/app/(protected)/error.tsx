"use client";

import { SessionError } from "../../components/dashboard/session-error";

/** Intentionally ignores exception content and replaces the entire subtree. */
export default function ProtectedError({ retry }: { retry: () => void }) {
  return <SessionError retry={retry} />;
}
