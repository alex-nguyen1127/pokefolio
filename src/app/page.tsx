import { Suspense } from "react";
import { LandingSession } from "../components/navigation/landing-session";
import { PublicNavigation } from "../components/navigation/public-navigation";

export default function Home() {
  return (
    <div className="flex min-h-svh flex-1 flex-col bg-[#f5f7f4] font-sans text-slate-900 selection:bg-emerald-100">
      <Suspense fallback={<PublicNavigation status="loading" />}>
        <LandingSession />
      </Suspense>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 py-20 sm:px-10 sm:py-28">
        <p className="text-xs font-semibold tracking-[0.16em] text-emerald-700">YOUR COLLECTION. A CLEARER VIEW.</p>
        <h1 className="mt-5 max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">A little more perspective on every card.</h1>
        <p className="mt-6 max-w-xl text-base leading-8 text-slate-600">PokéFolio is a Pokémon card portfolio tracking application in the making. Create your account and explore your dashboard as we build a home for your collection.</p>
        <p className="mt-4 max-w-xl text-sm leading-6 text-slate-500">Portfolio tracking features are coming next.</p>
      </main>
      <footer className="px-6 pb-7 text-center text-xs text-slate-500">PokéFolio · Collect with perspective</footer>
    </div>
  );
}
