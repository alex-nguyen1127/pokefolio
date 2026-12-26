import type { ReactNode } from "react";
import { CardTradeProvider } from "../../../../../components/portfolio/card-trade-provider";

// No private content here: the page below keeps its own session check.
export default function CardLayout({ children }: { children: ReactNode }) {
  return <CardTradeProvider>{children}</CardTradeProvider>;
}
