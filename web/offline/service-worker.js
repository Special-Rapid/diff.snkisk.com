/* BUILD_MANIFEST */
const prefix = "diff-shell-";
// A separate empty cache is the opt-out marker, never a saved shell.
const disabled = "diff-offline-disabled";
const cacheName = prefix + BUILD.version;
const paths = Object.keys(BUILD.assets);
const metadata = new Request(new URL("/.diff-shell-manifest", self.location.origin));
const assetPath = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]+\.(?:css|js|wasm)$/;

let pending = Promise.resolve();
const serialize = (operation) => {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
};

async function savedPaths(name) {
  const entry = await caches.match(metadata, { cacheName: name });
  if (!entry) return null;
  const list = await entry.json();
  if (!Array.isArray(list) || !list.includes("/") ||
      !list.every((path) => typeof path === "string" && (path === "/" || assetPath.test(path)))) {
    return null;
  }
  const entries = await Promise.all(list.map((path) =>
    caches.match(new Request(new URL(path, self.location.origin)), { cacheName: name }),
  ));
  return entries.every(Boolean) ? list : null;
}

async function previousShell(path) {
  const names = (await caches.keys()).reverse();
  for (const name of names) {
    if (!name.startsWith(prefix) || name === cacheName) continue;
    if ((await savedPaths(name))?.includes(path)) {
      return caches.match(new Request(new URL(path, self.location.origin)), { cacheName: name });
    }
  }
  return null;
}

async function prepare() {
  if (await savedPaths(cacheName)) return;
  async function verifiedAsset(path) {
    const request = new Request(new URL(path, self.location.origin), {
      cache: path === "/" ? "no-cache" : "default",
      redirect: "error",
    });
    const response = await fetch(request);
    if (!response.ok) throw new Error("Offline asset fetch failed");
    const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== BUILD.assets[path]) throw new Error("Offline asset does not match this build");
    return [request, response];
  }
  const responses = [];
  for (let offset = 0; offset < paths.length; offset += 3) {
    responses.push(...await Promise.all(paths.slice(offset, offset + 3).map(verifiedAsset)));
  }
  const cache = await caches.open(cacheName);
  try {
    for (const [request, response] of responses) await cache.put(request, response);
    await cache.put(metadata, Response.json(paths));
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
}

self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (!port) return;

  event.waitUntil(serialize(async () => {
    try {
      const { action, version } = event.data;
      const preparing = action === "prepare" || action === "auto";
      if (preparing && version === BUILD.version) {
        const optedOut = (await caches.keys()).includes(disabled);
        if (!optedOut || action === "prepare") {
          await prepare();
          if (optedOut) await caches.delete(disabled);
        }
      }
      if (action === "remove") {
        await caches.open(disabled);
        const names = await caches.keys();
        await Promise.all(names.filter((name) => name.startsWith(prefix)).map((name) => caches.delete(name)));
      }
      const validVersion = typeof version === "string" && /^[a-f0-9]{24}$/.test(version);
      const available = validVersion && Boolean(await savedPaths(prefix + version));
      const retained = (await caches.keys()).some((name) => name.startsWith(prefix));
      port.postMessage({ available, retained, disabled: (await caches.keys()).includes(disabled),
        version: available || !preparing ? version : BUILD.version });
      if (action === "remove" || (preparing && available)) {
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) client.postMessage({ type: "diff-cache-changed" });
      }
    } catch {
      port.postMessage({ error: true });
    }
  }));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.search) return;
  const navigation = request.mode === "navigate" && url.pathname === "/";
  const asset = request.mode !== "navigate" && assetPath.test(url.pathname);
  if (!navigation && !asset) return;

  event.respondWith((async () => {
    // Check the complete set on navigation. Each subresource only needs the
    // commit marker (written last) and its own entry.
    if (paths.includes(url.pathname) && (navigation
      ? await savedPaths(cacheName) : await caches.match(metadata, { cacheName }))) {
      const cached = await caches.match(request, { cacheName });
      if (cached) return cached;
    }
    if (asset) {
      const previous = await previousShell(url.pathname);
      return previous ?? fetch(request);
    }
    try {
      const response = await fetch(request);
      if (response.ok) return response;
      return await previousShell("/") ?? response;
    } catch (error) {
      const previous = await previousShell("/");
      if (previous) return previous;
      throw error;
    }
  })());
});
