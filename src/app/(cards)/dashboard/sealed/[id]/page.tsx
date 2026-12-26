import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedCards } from "../../../../../components/cards/authenticated-cards";
import { DashboardLoading } from "../../../../../components/dashboard/dashboard-loading";
import { SealedProductView } from "../../../../../components/sealed/product";
import { isProductId, parseSealedSearch, sealedProductPath, sealedSearchPath } from "../../../../../lib/sealed/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Sealed product | PokéFolio" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function SealedSession({ params, searchParams }: Props) {
  const { id } = await params;
  const search = parseSealedSearch(await searchParams);
  const selfPath = isProductId(id) ? sealedProductPath(id, search) : sealedSearchPath(search);
  return (
    <AuthenticatedCards returnTo={selfPath}>
      <SealedProductView key={id} id={id} backPath={sealedSearchPath(search)} selfPath={selfPath} />
    </AuthenticatedCards>
  );
}

export default function SealedPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading area="card" />}>
      <SealedSession {...props} />
    </Suspense>
  );
}
