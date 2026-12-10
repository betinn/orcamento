// Deixa o app abrir sem internet depois da primeira visita.
// Com rede, busca sempre a versão nova; sem rede (ou rede lenta), usa a cópia guardada.

const CACHE = 'orcamento-v1';
const ARQUIVOS = [
  './', 'index.html', 'privacidade.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/documento.js', 'js/evento.js', 'js/extenso.js', 'js/formato.js',
  'js/pdf.js', 'js/pix.js', 'js/plano.js', 'js/qr.js',
  'icones/icone.svg', 'icones/icone-180.png', 'icones/icone-192.png', 'icones/icone-512.png',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys()
    .then((nomes) => Promise.all(nomes.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/evento') || url.pathname.endsWith('/VERSAO')) return;
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const guardado = await cache.match(ev.request, { ignoreSearch: true });
    const daRede = fetch(ev.request).then((resposta) => {
      if (resposta.ok) cache.put(ev.request, resposta.clone());
      return resposta;
    });
    if (!guardado) return daRede;
    daRede.catch(() => {});
    const demora = new Promise((ok) => setTimeout(() => ok(guardado), 2500));
    return Promise.race([daRede.catch(() => guardado), demora]);
  })());
});
