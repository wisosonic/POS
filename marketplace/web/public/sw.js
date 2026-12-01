// A service worker with no caching of its own: it only lets the browser offer to install the shop on a phone's home screen.
// Every request goes to the network, so a customer never sees an old price from here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
