import Link from "next/link";

export function Brand() {
  return (
    <Link href="/" className="inline-flex shrink-0 items-center gap-2.5 rounded-md text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">
      <span aria-hidden="true" className="relative inline-flex size-7 items-center justify-center overflow-hidden rounded-full border-2 border-emerald-900 bg-white">
        <span className="absolute inset-x-0 top-0 h-1/2 border-b-2 border-emerald-900 bg-emerald-200" />
        <span className="relative size-2 rounded-full border-2 border-emerald-900 bg-white" />
      </span>
      PokéFolio<span className="sr-only"> home</span>
    </Link>
  );
}
