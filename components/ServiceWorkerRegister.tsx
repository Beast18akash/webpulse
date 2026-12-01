"use client";

import { useEffect } from "react";
import { SMART_MODE } from "@/lib/config";

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (
      !SMART_MODE ||
      process.env.NODE_ENV !== "production" ||
      !("serviceWorker" in navigator) ||
      window.self !== window.top
    ) {
      return;
    }

    void (async () => {
      try {
        await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });
      } catch (error) {
        console.error("Could not register the PulseCart service worker.", error);
      }
    })();
  }, []);

  return null;
}
