"use client";

import type { ReactNode } from "react";
import { CardActionsContext } from "../cards/use-card-request";
import { TradeControls } from "./trade-form";

const controls = (card: { cardId: string; cardName: string; returnTo: string }) => <TradeControls {...card} />;

/** Gives the card page its Buy and Sell controls. Renders nothing of its own. */
export function CardTradeProvider({ children }: { children: ReactNode }) {
  return <CardActionsContext value={controls}>{children}</CardActionsContext>;
}
