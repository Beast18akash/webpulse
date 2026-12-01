"use client";

import { useSyncExternalStore } from "react";
import {
  createNetworkMonitor,
  type NetworkMonitorState,
} from "@/lib/networkMonitor";

const SERVER_SNAPSHOT: NetworkMonitorState = {
  latestMs: null,
  samples: [],
  risk: "LOW",
  reason: "Waiting for network samples.",
  connection: null,
  online: true,
  updatedAt: 0,
  probeIntervalMs: 2000,
};

let sharedMonitor: ReturnType<typeof createNetworkMonitor> | null = null;
let subscriberCount = 0;

function getSharedMonitor() {
  if (!sharedMonitor) {
    sharedMonitor = createNetworkMonitor();
  }
  return sharedMonitor;
}

function subscribe(listener: () => void): () => void {
  const monitor = getSharedMonitor();
  const unsubscribe = monitor.subscribe(listener);
  subscriberCount += 1;
  monitor.start();

  let subscribed = true;
  return () => {
    if (!subscribed) {
      return;
    }

    subscribed = false;
    unsubscribe();
    subscriberCount -= 1;
    if (subscriberCount === 0) {
      monitor.stop();
    }
  };
}

function getSnapshot(): NetworkMonitorState {
  return sharedMonitor?.getState() ?? SERVER_SNAPSHOT;
}

function getServerSnapshot(): NetworkMonitorState {
  return SERVER_SNAPSHOT;
}

export function useNetworkState(): NetworkMonitorState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
