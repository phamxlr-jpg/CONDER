const CACHE_NAME = 'portal-hoc-tap-shell-v11';
const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/css/styles.css?v=20261211g',
  '/js/app.js?v=20261211g',
  '/manifest.json',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Không bao giờ cache các API xác thực/học tập, Socket.io realtime, health check hoặc hồ sơ iOS
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname === '/health' ||
    url.pathname === '/ios-app.mobileconfig'
  ) {
    return;
  }

  const isCoreShellAsset =
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');

  // Network-First (bỏ qua HTTP cache cho HTML/JS/CSS chính để luôn nhận bản vá mới ngay lập tức)
  event.respondWith(
    fetch(isCoreShellAsset ? new Request(request, { cache: 'no-store' }) : request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return networkResponse;
      })
      .catch(() =>
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === 'navigate') {
            return caches.match('/');
          }
          return Response.error();
        })
      )
  );
});

// Nhận Web Push từ server -> hiển thị thông báo nổi trên điện thoại/máy tính ngay cả khi đã đóng app
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Portal Học Tập',
    body: 'Bạn có thông báo mới.',
    tag: 'portal-alert',
    url: '/',
    data: {},
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const options = {
    body: payload.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag || 'portal-alert',
    renotify: true,
    vibrate: [220, 100, 220],
    timestamp: payload.sentAt || Date.now(),
    data: {
      url: payload.url || '/',
      ...(payload.data || {}),
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

// Khi người dùng chạm vào thông báo trên thanh trạng thái -> mở đúng màn hình/tab trong app
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = new URL(data.url || '/', self.location.origin).href;

  event.waitUntil(
    clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (windowClients) => {
        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin)) {
            if ('focus' in client) {
              await client.focus();
            }
            client.postMessage({
              type: 'PUSH_NAVIGATE',
              data,
              url: targetUrl,
            });
            return;
          }
        }
        if (clients.openWindow) {
          return clients.openWindow(targetUrl);
        }
      })
  );
});
