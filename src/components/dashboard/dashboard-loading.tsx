/** Public fallback shared by layout and page Suspense boundaries. */
export function DashboardLoading() {
  return <div role="status" className="px-6 py-20 text-center text-sm text-slate-600">Loading your dashboard…</div>;
}
