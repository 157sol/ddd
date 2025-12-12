const CACHE_NAME = "word-party-v1";
const ASSETS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/socket.io/socket.io.js"
  // 필요하면 "/icons/icon-192.png", "/icons/icon-512.png" 도 넣어줘도 됨
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;

  // 실시간 socket.io 통신은 캐시 X
  if (req.url.includes("/socket.io/")) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      return (
        cached ||
        fetch(req).catch(() => {
          return cached;
        })
      );
    })
  );
});
