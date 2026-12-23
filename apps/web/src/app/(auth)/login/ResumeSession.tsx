"use client";

import { useEffect } from "react";
import { sessionClient } from "@/lib/session-client";

/**
 * The access cookie lasts 15 minutes and pages cannot see the refresh cookie,
 * so a returning user lands here first. This renews the session if it can.
 */
export function ResumeSession() {
  useEffect(() => {
    sessionClient()
      .refresh()
      .then((ok) => {
        if (ok) window.location.replace("/dashboard");
      })
      // Offline or server error. The sign-in button is still there.
      .catch(() => undefined);
  }, []);
  return null;
}
