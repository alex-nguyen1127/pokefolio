import { PublicNavigation } from "../../components/navigation/public-navigation";
import type { ReactNode } from "react";

/** Public presentation only; shared by registration and login. */
// Auth redirects/error gates can intentionally withhold child segments.
export const instant = false;

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-1 flex-col bg-[#f5f7f4] font-sans text-slate-900 selection:bg-emerald-100">
      <PublicNavigation />
      <main className="flex flex-1 items-center justify-center px-5 py-8 sm:py-12">
        <div className="w-full max-w-md rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_12px_48px_-24px_rgba(15,23,42,0.25)] sm:p-9">
          {children}
        </div>
      </main>
      <footer className="px-6 pb-7 text-center text-xs leading-5 text-slate-500">
        A little more perspective on every card.
      </footer>
    </div>
  );
}
