import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedCards } from "../../../../components/cards/authenticated-cards";
import { CardSearch } from "../../../../components/cards/card-search";
import { DashboardLoading } from "../../../../components/dashboard/dashboard-loading";
import { parseSearch, searchPath } from "../../../../lib/cards/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Browse cards | PokéFolio" };

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function CardsSession({ searchParams }: { searchParams: Query }) {
  return (
    <AuthenticatedCards returnTo={searchPath(parseSearch(await searchParams))}>
      <CardSearch />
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
