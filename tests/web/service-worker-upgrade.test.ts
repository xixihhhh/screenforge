import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const scope = "https://xixihhhh.github.io/screenforge/";
const demo = "./redaction-playground.html";

function worker() {
  const listeners: Record<string, (event: object) => void> = {};
  const entries = new Map<string, string>();
  const previous = "screenforge-pwa-v0.4.0-sw3-d3596800";
  const names = new Set([previous, "sibling-pwa-v1", "other-" + previous]);
  const skipWaiting = vi.fn();
  const cache = {
    put: async (key: string, response: Response) => { entries.set(key, await response.text()); },
    match: async (key: string) => entries.has(key) ? new Response(entries.get(key)) : undefined,
  };
  const fetch = vi.fn(async (request: Request, init?: RequestInit) => {
    // The previous max-age=600 response is still fresh in the HTTP cache.
    const fresh = request.mode === "navigate" ? init?.cache === "reload" : request.cache === "no-store";
    const response = new Response(fresh ? request.url : "", { headers: { "Content-Type": "text/html" } });
    Object.defineProperty(response, "url", { value: request.url });
    return response;
  });
  runInNewContext(readFileSync("docs/sw.js", "utf8"), {
    URL, Request, Response, fetch,
    self: {
      registration: { scope }, location: new URL(scope), skipWaiting, clients: { claim: vi.fn() },
      addEventListener: (name: string, listener: (event: object) => void) => { listeners[name] = listener; },
    },
    caches: {
      open: async (name: string) => { names.add(name); return cache; },
      keys: async () => [...names],
      delete: async (name: string) => names.delete(name),
    },
  });
  function lifecycle(name: string) {
    let pending!: Promise<void>;
    listeners[name]!({ waitUntil: (job: Promise<void>) => { pending = job; } });
    return pending;
  }
  return { lifecycle, entries, names, previous, listeners, fetch, skipWaiting };
}

it("reloads all HTML on upgrade and keeps the navigation handler from restoring stale HTML", async () => {
  const { lifecycle, entries, names, previous, listeners } = worker();
  await lifecycle("install");
  await lifecycle("activate");
  expect([...names]).toEqual(["sibling-pwa-v1", "other-" + previous, expect.stringMatching(/^screenforge-pwa-v0\.5\.1-sw4-/)]);
  expect(names.has(previous)).toBe(false);
  for (const path of ["./", "./index.html", demo]) {
    expect(entries.get(path)).toBe(new URL(path, scope).href);
  }

  for (const key of ["./index.html", demo]) {
    const url = new URL(key + "?lang=zh", scope).href;
    let reply!: Promise<Response>;
    const background: Promise<unknown>[] = [];
    listeners.fetch!({
      request: { url, mode: "navigate", method: "GET" },
      respondWith: (job: Promise<Response>) => { reply = job; },
      waitUntil: (job: Promise<unknown>) => background.push(job),
    });
    expect(await (await reply).text()).toBe(url);
    await Promise.all(background);
    expect(entries.get(key)).toBe(url);
  }
  expect(entries.get("./index.html")).toBe(scope + "index.html?lang=zh");
});

it("does not promote a failed page fetch during installation", async () => {
  const { lifecycle, entries, fetch, skipWaiting } = worker();
  fetch.mockResolvedValueOnce(new Response("Unavailable", { status: 503 }));
  await expect(lifecycle("install")).rejects.toThrow("Cannot precache ./");
  expect(entries.size).toBe(0);
  expect(skipWaiting).not.toHaveBeenCalled();
});
