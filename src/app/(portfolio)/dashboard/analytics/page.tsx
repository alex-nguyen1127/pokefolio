import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardLoading } from "../../../../components/dashboard/dashboard-loading";
import { AnalyticsView } from "../../../../components/portfolio/analytics-view";
import { AuthenticatedPortfolio } from "../../../../components/portfolio/authenticated-portfolio";
import { analyticsPath, parseAnalytics } from "../../../../lib/analytics/view";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Analytics | PokéFolio" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function AnalyticsSession({ searchParams }: Props) {
  return (
    <AuthenticatedPortfolio current="analytics" returnTo={analyticsPath(parseAnalytics(await searchParams))}>
      <AnalyticsView />
    </AuthenticatedPortfolio>
  );
}

export default function AnalyticsPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading area="analytics" />}>
      <AnalyticsSession {...props} />
    </Suspense>
  );
}
