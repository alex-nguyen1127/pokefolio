import { NextResponse, type NextRequest } from "next/server";
import { RETURN_PATH_HEADER } from "./lib/auth/redirect";
import { dashboardPath, parseDashboard } from "./lib/portfolio/view";

// Only tells the dashboard's session gate which view was asked for. It checks
// nothing itself; the address is rebuilt from known fields.
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(RETURN_PATH_HEADER, dashboardPath(parseDashboard(request.nextUrl.searchParams)));
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/dashboard" };
