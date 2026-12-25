import "server-only";

import { getServerSession } from "../../lib/auth/server";
import { PublicNavigation } from "./public-navigation";
import { SessionNotice } from "./session-notice";

export async function LandingSession() {
  const session = await getServerSession();
  return <>
    <PublicNavigation status={session.status} />
    {session.status === "error" && <SessionNotice />}
  </>;
}
