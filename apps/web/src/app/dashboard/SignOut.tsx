"use client";

import { useState } from "react";
import { sessionClient } from "@/lib/session-client";

export function SignOut() {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");

  async function signOut() {
    setState("busy");
    const ok = await sessionClient()
      .logout()
      .catch(() => false);
    if (ok) window.location.replace("/login");
    else setState("failed");
  }

  return (
    <div className="flex items-center gap-3">
      {state === "failed" && (
        <p role="alert" className="text-sm text-red-300">
          Could not sign out. Try again.
        </p>
      )}
      <button
        type="button"
        onClick={signOut}
        disabled={state === "busy"}
        className="rounded-lg border border-neutral-700 px-4 py-2 text-sm hover:bg-neutral-900 disabled:opacity-60"
      >
        Sign out
      </button>
    </div>
  );
}
