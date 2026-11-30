import { apiFetch } from "@/lib/api";

let pollPaused = false;

export function setPollPaused(paused: boolean): void {
  pollPaused = paused;
}

export async function pollRecommendations(): Promise<void> {
  if (pollPaused) {
    return;
  }

  try {
    await apiFetch("/api/products");
  } catch {
    // Background polling is intentionally silent.
  }
}
