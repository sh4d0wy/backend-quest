"use client";

import { authClient } from "./auth-client";

export function UserMenu() {
  const { data } = authClient.useSession();
  const user = data?.user;

  async function signOut() {
    await authClient.signOut();
    window.location.replace("/login"); // full load drops the SWR and router caches of this user (D37)
  }

  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      {user && (
        <span className="hidden max-w-40 truncate text-ink-400 md:block" title={user.email}>
          {user.name || user.email}
        </span>
      )}
      <button
        type="button"
        onClick={signOut}
        className="shrink-0 rounded-md px-1.5 py-1 sm:px-2.5 text-ink-400 transition-colors hover:bg-ink-850 hover:text-ink-100"
      >
        Sign out
      </button>
    </div>
  );
}
