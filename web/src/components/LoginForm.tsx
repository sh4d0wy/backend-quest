"use client";

import { useState } from "react";
import { authClient } from "./auth-client";

type Mode = "signin" | "signup";

const field =
  "w-full rounded-md border border-ink-700 bg-void px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500";
const label = "mb-1 block font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase";

export function LoginForm({ providers }: { providers: { google: boolean; github: boolean } }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(form: FormData) {
    setBusy(true);
    setError(undefined);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    const { error } =
      mode === "signup"
        ? await authClient.signUp.email({ name: String(form.get("name")).trim(), email, password })
        : await authClient.signIn.email({ email, password });
    if (error) {
      setError(error.message ?? error.statusText ?? "Something went wrong. Try again.");
      setBusy(false);
      return;
    }
    window.location.replace("/dashboard"); // full load, see D37
  }

  async function social(provider: "google" | "github") {
    setBusy(true);
    setError(undefined);
    const { error } = await authClient.signIn.social({ provider, callbackURL: "/dashboard" });
    if (error) {
      setError(error.message ?? "Could not reach the provider. Try again.");
      setBusy(false);
    }
  }

  const tab = (m: Mode, text: string) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => {
        setMode(m);
        setError(undefined);
      }}
      className={`flex-1 rounded-md px-3 py-1.5 font-display text-sm font-semibold transition-colors ${
        mode === m ? "bg-signal/15 text-signal" : "text-ink-400 hover:text-ink-100"
      }`}
    >
      {text}
    </button>
  );

  return (
    <div className="panel panel-ticks rise w-full max-w-sm rounded-lg p-6">
      <div className="flex items-center gap-2 font-display text-lg font-bold tracking-wide">
        <span className="grid h-8 w-8 place-items-center rounded-md border border-signal/50 bg-signal/10 text-signal">{"{}"}</span>
        <span>
          backend<span className="text-signal">.quest</span>
        </span>
      </div>
      <h1 className="mt-5 font-display text-2xl font-bold">{mode === "signin" ? "Welcome back" : "Start your quest"}</h1>
      <p className="mt-1 text-sm text-ink-400">
        {mode === "signin" ? "Sign in to pick up where you left off." : "Create an account to track XP, streaks and progress."}
      </p>

      <div className="mt-5 flex gap-1 rounded-lg border border-ink-700 bg-void/60 p-1">
        {tab("signin", "Sign in")}
        {tab("signup", "Sign up")}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(new FormData(e.currentTarget));
        }}
        className="mt-5 space-y-4"
      >
        {mode === "signup" && (
          <div>
            <label htmlFor="name" className={label}>
              Name
            </label>
            <input id="name" name="name" required maxLength={100} autoComplete="name" className={field} />
          </div>
        )}
        <div>
          <label htmlFor="email" className={label}>
            Email
          </label>
          <input id="email" name="email" type="email" required autoComplete="email" className={field} />
        </div>
        <div>
          <label htmlFor="password" className={label}>
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            aria-describedby={mode === "signup" ? "password-hint" : undefined}
            className={field}
          />
          {mode === "signup" && (
            <p id="password-hint" className="mt-1 text-xs text-ink-500">
              At least 8 characters.
            </p>
          )}
        </div>
        <div role="alert" className="text-sm text-warn empty:hidden">
          {error}
        </div>
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-signal px-3 py-2 font-display text-sm font-bold text-void transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
        </button>
      </form>

      {(providers.google || providers.github) && (
        <div className="mt-5 space-y-2 border-t border-ink-800 pt-5">
          {providers.google && (
            <button type="button" disabled={busy} onClick={() => social("google")} className={socialBtn}>
              Continue with Google
            </button>
          )}
          {providers.github && (
            <button type="button" disabled={busy} onClick={() => social("github")} className={socialBtn}>
              Continue with GitHub
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const socialBtn =
  "w-full rounded-md border border-ink-700 px-3 py-2 font-display text-sm font-semibold text-ink-100 transition-colors hover:border-signal/40 hover:bg-signal/10 disabled:opacity-50";
