import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardLoading } from "../../../../../../components/dashboard/dashboard-loading";
import { AuthenticatedPortfolio } from "../../../../../../components/portfolio/authenticated-portfolio";
import { SealedHoldingView } from "../../../../../../components/sealed/holding";
import { DASHBOARD_PATH, sealedHoldingPath } from "../../../../../../lib/portfolio/view";
import { isProductId } from "../../../../../../lib/sealed/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Sealed holding | PokéFolio" };

type Props = { params: Promise<{ id: string }> };

export async function SealedHoldingSession({ params }: Props) {
  const { id } = await params;
  return (
    <AuthenticatedPortfolio current="dashboard" returnTo={isProductId(id) ? sealedHoldingPath(id) : DASHBOARD_PATH}>
      <SealedHoldingView key={id} sealedId={id} />
    </AuthenticatedPortfolio>
  );
}

export default function SealedHoldingPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading />}>
      <SealedHoldingSession {...props} />
    </Suspense>
  );
}
