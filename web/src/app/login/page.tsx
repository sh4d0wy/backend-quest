import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoginForm } from "@/components/LoginForm";
import "@/components/quest.css";

export const metadata: Metadata = { title: "Sign in | Backend Course" };

// Reads the provider env per request (not at build time), so enabling Google/GitHub needs no rebuild.
async function Form() {
  await connection();
  const env = process.env;
  return (
    <LoginForm
      providers={{
        google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      }}
    />
  );
}

export default function LoginPage() {
  return (
    <main className="quest-bg grid min-h-full flex-1 place-items-center px-4 py-10 font-sans text-ink-100">
      <Suspense>
        <Form />
      </Suspense>
    </main>
  );
}
