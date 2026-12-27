import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthenticatedCards } from "../../../../../components/cards/authenticated-cards";
import { DashboardLoading } from "../../../../../components/dashboard/dashboard-loading";
import { SealedProductView } from "../../../../../components/sealed/product";
import { parseSearch, searchPath } from "../../../../../lib/cards/search";
import { isProductId, listProductPath, parseSealedSearch, sealedProductPath, sealedSearchPath } from "../../../../../lib/sealed/search";

// The session gate may redirect, so this page cannot promise instant navigation.
export const instant = false;

export const metadata: Metadata = { title: "Sealed product | PokéFolio" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function SealedSession({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const search = parseSealedSearch(query);
  // Opened from All, the way back is that list: its text, set, page and sort.
  const list = query.from === "all" ? parseSearch({ q: query.q, set: query.set, page: query.page, sort: query.sort }) : null;
  const backPath = list ? searchPath(list) : sealedSearchPath(search);
  const selfPath = !isProductId(id) ? backPath : list ? listProductPath(id, list) : sealedProductPath(id, search);
  return (
    <AuthenticatedCards returnTo={selfPath}>
      <SealedProductView key={id} id={id} backPath={backPath} selfPath={selfPath} />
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
