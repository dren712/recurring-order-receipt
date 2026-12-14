// Small fetch wrapper: timeout, spacing between calls to one host, bounded retries on 429/5xx.

const lastCall = new Map();

export async function getJson(url, { headers = {}, method = 'GET', body, timeoutMs = 20000, minIntervalMs = 0, retries = 3, host } = {}) {
  const key = host ?? new URL(url).host;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const wait = (lastCall.get(key) ?? 0) + minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall.set(key, Date.now());
    try {
      const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      if (res.status === 429 || res.status >= 500) {
        lastError = Object.assign(new Error(`HTTP ${res.status} from ${key}`), { status: res.status, json });
        const retryAfter = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * 2 ** attempt, 20000)));
        continue;
      }
      return { status: res.status, json, text };
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
  }
  throw lastError;
}
