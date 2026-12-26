import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardLoading } from "../../../../components/dashboard/dashboard-loading";
import { AuthenticatedPortfolio } from "../../../../components/portfolio/authenticated-portfolio";
import { HistoryView } from "../../../../components/portfolio/history-view";
import { historyPath, parseHistory } from "../../../../lib/portfolio/view";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "History | PokéFolio" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function HistorySession({ searchParams }: Props) {
  return (
    <AuthenticatedPortfolio current="history" returnTo={historyPath(parseHistory(await searchParams))}>
      <HistoryView />
    </AuthenticatedPortfolio>
  );
}

export default function HistoryPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading area="history" />}>
      <HistorySession {...props} />
    </Suspense>
  );
}
