"use client";

import { useEffect } from "react";
import { SMART_MODE } from "@/lib/config";
import { getQueue } from "@/lib/queueClient";

export function OfflineQueueRunner() {
  useEffect(() => {
    if (!SMART_MODE) {
      return;
    }

    let active = true;
    let detach = () => {};
    void getQueue()
      .then((queue) => {
        if (!active || !queue) {
          return;
        }
        detach = queue.attachTriggers();
        void queue.flush().catch((error: unknown) => {
          console.error("Could not run the initial offline order sync.", error);
        });
      })
      .catch((error: unknown) => {
        console.error("Could not initialize offline order sync.", error);
      });

    return () => {
      active = false;
      detach();
    };
  }, []);

  return null;
}
