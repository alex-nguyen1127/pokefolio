import type { ReactNode } from "react";

// Separate from (protected): that layout cannot see a page's address, so it would
// send signed-out users back to /dashboard. Each portfolio page checks the session
// itself, with its full address, before rendering anything.
export const instant = false;

export default function PortfolioLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-svh flex-1 bg-[#f5f7f4] font-sans text-slate-900 selection:bg-emerald-100">
      {children}
    </div>
  );
}
