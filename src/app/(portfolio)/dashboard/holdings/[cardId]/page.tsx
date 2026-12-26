import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardLoading } from "../../../../../components/dashboard/dashboard-loading";
import { AuthenticatedPortfolio } from "../../../../../components/portfolio/authenticated-portfolio";
import { HoldingView } from "../../../../../components/portfolio/holding-view";
import { isCardId } from "../../../../../lib/cards/search";
import { DASHBOARD_PATH, holdingPath } from "../../../../../lib/portfolio/view";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Holding | PokéFolio" };

type Props = { params: Promise<{ cardId: string }> };

export async function HoldingSession({ params }: Props) {
  const { cardId } = await params;
  return (
    <AuthenticatedPortfolio current="dashboard" returnTo={isCardId(cardId) ? holdingPath(cardId) : DASHBOARD_PATH}>
      <HoldingView key={cardId} cardId={cardId} />
    </AuthenticatedPortfolio>
  );
}

export default function HoldingPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <HoldingSession {...props} />
    </Suspense>
  );
}
