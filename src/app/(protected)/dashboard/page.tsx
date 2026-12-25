import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedDashboard } from "../../../components/dashboard/authenticated-dashboard";
import { DashboardLoading } from "../../../components/dashboard/dashboard-loading";

// Auth redirects/error gates can intentionally withhold child segments.
export const instant = false;

export const metadata: Metadata = { title: "Dashboard | PokéFolio" };

export default function DashboardPage() {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <AuthenticatedDashboard />
    </Suspense>
  );
}
