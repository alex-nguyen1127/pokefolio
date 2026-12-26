import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedCards } from "../../../../components/cards/authenticated-cards";
import { DashboardLoading } from "../../../../components/dashboard/dashboard-loading";
import { Catalog } from "../../../../components/sealed/catalog";
import { parseSearch, searchPath } from "../../../../lib/cards/search";
import { parseSealedSearch, sealedSearchPath } from "../../../../lib/sealed/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Browse cards | PokéFolio" };

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function CardsSession({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  const returnTo = query.kind === "sealed" ? sealedSearchPath(parseSealedSearch(query)) : searchPath(parseSearch(query));
  return (
    <AuthenticatedCards returnTo={returnTo}>
      <Catalog />
    </AuthenticatedCards>
  );
}

export default function CardsPage({ searchParams }: { searchParams: Query }) {
  return (
    <Suspense fallback={<DashboardLoading area="cards" />}>
      <CardsSession searchParams={searchParams} />
    </Suspense>
  );
}
