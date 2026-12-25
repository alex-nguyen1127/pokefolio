import type { Metadata } from "next";
import { RegisterForm } from "../../../components/auth/register-form";

export const metadata: Metadata = {
  title: "Create an account | PokéFolio",
  description: "Create your PokéFolio account to start tracking your Pokémon card portfolio.",
};

export default function RegisterPage() {
  return (
    <section aria-labelledby="register-heading">
      <p className="mb-3 text-xs font-semibold tracking-[0.16em] text-emerald-700">YOUR COLLECTION. A CLEARER VIEW.</p>
      <h1 id="register-heading" className="text-3xl font-semibold tracking-tight">Create your account</h1>
      <p className="mt-3 mb-7 text-sm leading-6 text-slate-600">Bring your collection into focus. Track the cards you collect, all in one place.</p>
      <RegisterForm />
    </section>
  );
}
