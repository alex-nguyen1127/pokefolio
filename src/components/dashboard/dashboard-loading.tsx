/** Public fallback shared by layout and page Suspense boundaries. */
const MESSAGES = { dashboard: "Loading your dashboard…", cards: "Loading cards…", card: "Loading card…", history: "Loading your history…", analytics: "Loading your analytics…" };

export function DashboardLoading({ area = "dashboard" }: { area?: keyof typeof MESSAGES }) {
  return <div role="status" className="px-6 py-20 text-center text-sm text-slate-600">{MESSAGES[area]}</div>;
}
