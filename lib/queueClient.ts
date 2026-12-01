import { SMART_MODE } from "@/lib/config";
import type { OfflineQueue } from "@/lib/offlineQueue";

let queuePromise: Promise<OfflineQueue> | undefined;

export function getQueue(): Promise<OfflineQueue | null> {
  if (!SMART_MODE || typeof window === "undefined") {
    return Promise.resolve(null);
  }

  queuePromise ??= import("@/lib/offlineQueue").then(({ createOfflineQueue }) =>
    createOfflineQueue(),
  );
  return queuePromise;
}
