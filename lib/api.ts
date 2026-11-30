const RETRY_DELAY_MS = 500;

function waitBeforeRetry() {
  return new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
}

export async function apiFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  try {
    const response = await fetch(input, init);
    if (response.status < 500) {
      return response;
    }
  } catch {
    await waitBeforeRetry();
    return fetch(input, init);
  }

  await waitBeforeRetry();
  return fetch(input, init);
}
