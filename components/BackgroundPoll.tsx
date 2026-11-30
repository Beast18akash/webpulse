"use client";

import { useEffect } from "react";
import { pollRecommendations } from "@/lib/backgroundPoll";

const POLL_INTERVAL_MS = 5000;

export function BackgroundPoll() {
  useEffect(() => {
    void pollRecommendations();
    const intervalId = window.setInterval(() => {
      void pollRecommendations();
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(intervalId);
  }, []);

  return null;
}
