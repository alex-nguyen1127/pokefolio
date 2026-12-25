import { Suspense, type ReactNode } from "react";
import { ProtectedLayoutSession } from "../../components/dashboard/protected-layout-session";
import { DashboardLoading } from "../../components/dashboard/dashboard-loading";

// This session gate may redirect or withhold child segments. It cannot promise
// instant navigation; keep validation and all private output request-time.
export const instant = false;

export default function ProtectedLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-svh flex-1 bg-[#f5f7f4] font-sans text-slate-900 selection:bg-emerald-100">
      <Suspense fallback={<DashboardLoading />}>
        <ProtectedLayoutSession>{children}</ProtectedLayoutSession>
      </Suspense>
    </div>
  );
}
