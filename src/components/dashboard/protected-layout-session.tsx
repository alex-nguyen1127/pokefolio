import "server-only";

import type { ReactNode } from "react";
import { requireProtectedSession } from "../../lib/auth/protected";
import { SessionError } from "./session-error";

/** Presentation gate only. Every protected page must also check its own data. */
export async function ProtectedLayoutSession({ children }: { children: ReactNode }) {
  const session = await requireProtectedSession();
  if (session.status === "error") return <SessionError />;
  return children;
}
