const CACHE_NAME = "qr-receiver-v2";
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./protocol.js?v=2",
  "./app.js?v=2",
  "./manifest.webmanifest",
  "./icon.svg",
  "./vendor/zxing_reader.js",
  "./vendor/zxing_reader.wasm"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(PRECACHE_URLS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // WASM 与 vendor 静态资产走缓存优先（秒开、完全离线可用）
  if (url.pathname.indexOf("/vendor/") >= 0) {
    event.respondWith(
      caches.match(event.request).then(function (cached) {
        return cached || fetch(event.request).then(function (resp) {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then(function (c) { c.put(event.request, copy); });
          }
          return resp;
        });
      })
    );
    return;
  }

  // 页面与脚本走网络优先、离线自动回落缓存
  event.respondWith(
    fetch(event.request).then(function (resp) {
      if (resp && resp.ok) {
        const copy = resp.clone();
        caches.open(CACHE_NAME).then(function (c) { c.put(event.request, copy); });
      }
      return resp;
    }).catch(function () {
      return caches.match(event.request).then(function (cached) {
        return cached || caches.match("./index.html");
      });
    })
  );
});
