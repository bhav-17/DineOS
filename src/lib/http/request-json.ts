/**
 * fetch for operational screens: rejects when no complete answer arrives in
 * time, because on a dead Wi-Fi link a plain fetch can hang for minutes.
 * `body` is undefined when the answer is not JSON, such as a proxy error page.
 */
export async function requestJson(
  url: string,
  { signal, ...init }: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
