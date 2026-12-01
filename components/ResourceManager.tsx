"use client";

import { useEffect, useRef } from "react";
import { SMART_MODE } from "@/lib/config";
import { applyNetworkState } from "@/lib/resourceManager";
import { useNetworkState } from "@/lib/useNetworkState";

function ActiveResourceManager() {
  const networkState = useNetworkState();
  const latestReason = useRef(networkState.reason);

  useEffect(() => {
    latestReason.current = networkState.reason;
  }, [networkState.reason]);

  useEffect(() => {
    applyNetworkState(
      networkState.risk,
      networkState.online,
      latestReason.current,
    );
  }, [networkState.risk, networkState.online]);

  return null;
}

export function ResourceManager() {
  if (!SMART_MODE) {
    return null;
  }

  return <ActiveResourceManager />;
}
