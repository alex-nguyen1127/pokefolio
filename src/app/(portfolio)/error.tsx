"use client";

import { SessionError } from "../../components/dashboard/session-error";

/** Like the dashboard's boundary: ignores the exception and replaces the subtree. */
export default function PortfolioError({ retry }: { retry: () => void }) {
  return <SessionError retry={retry} />;
}
