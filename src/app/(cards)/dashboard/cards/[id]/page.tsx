import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedCards } from "../../../../../components/cards/authenticated-cards";
import { CardDetailView } from "../../../../../components/cards/card-detail";
import { DashboardLoading } from "../../../../../components/dashboard/dashboard-loading";
import { CARDS_PATH, cardPath, isCardId, parseSearch, searchPath } from "../../../../../lib/cards/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Card details | PokéFolio" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function CardSession({ params, searchParams }: Props) {
  const { id } = await params;
  const search = parseSearch(await searchParams);
  const selfPath = isCardId(id) ? cardPath(id, search) : CARDS_PATH;
  return (
    <AuthenticatedCards returnTo={selfPath}>
      <CardDetailView key={id} id={id} backPath={searchPath(search)} selfPath={selfPath} />
    </AuthenticatedCards>
  );
}

export default function CardPage(props: Props) {
  return (
    <Suspense fallback={<DashboardLoading area="card" />}>
      <CardSession {...props} />
    </Suspense>
  );
}
