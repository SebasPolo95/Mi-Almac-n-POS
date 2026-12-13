const CACHE_NAME = 'gaevo-pos-v6';

const ESSENTIAL_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
];

const OPTIONAL_ASSETS = [
  './favicon.svg',
  './favicon-32x32.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './icon-192.svg',
  './icon-512.svg',
  './icon-monochrome.svg',
  './brand/gaevo-icono-app.png',
];

async function extractViteBundleAssets(cache) {
  const htmlRes = await cache.match('./index.html');
  if (!htmlRes) return [];
  const html = await htmlRes.text();
  const matches = new Set();
  const assetRegex = /(?:src|href)=["'](\.?\/assets\/[^"']+\.(?:js|css))["']/gi;
  let match;
  while ((match = assetRegex.exec(html)) !== null) {
    const raw = match[1];
    matches.add(raw.startsWith('./') ? raw : `./${raw.replace(/^\/+/, '')}`);
  }
  return Array.from(matches);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // 1. Recursos esenciales obligatorios: si fallan, se aborta la instalación y no se borra la caché previa
      await cache.addAll(ESSENTIAL_SHELL);

      // 2. Bundles JS y CSS generados por Vite en dist/assets/: precarga obligatoria si están declarados en index.html
      const bundleAssets = await extractViteBundleAssets(cache);
      if (bundleAssets.length > 0) {
        await cache.addAll(bundleAssets);
      }

      // 3. Recursos gráficos opcionales: tolerantes a fallos
      await Promise.allSettled(
        OPTIONAL_ASSETS.map((url) =>
          cache.add(url).catch(() => {
            // No bloquear la instalación offline si falla un ícono secundario
          })
        )
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  // Solo se ejecuta cuando install finalizó con éxito; recién aquí se eliminan cachés anteriores
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (
    url.hostname.includes('supabase.co') ||
    url.pathname.startsWith('/rest/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/realtime') ||
    url.pathname === '/health'
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    );
  }
});
