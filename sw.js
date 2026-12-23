/* サービスワーカー：オフラインでも開けるようにし、新しい版は利用者が「更新」を押したときだけ切り替える
 * - install で skipWaiting しない（入力中に勝手に切り替わらない）
 * - キャッシュの削除は 'senjo-' で始まるものだけ（同じオリジンの別アプリを消さない）
 * - 正常応答(res.ok)だけをキャッシュし、HTMLの代替は画面遷移（navigate）のときだけ返す
 * - アプリのファイルは毎回サーバーに確認して取る（ブラウザの一時キャッシュで新旧が混ざらないように）
 */
const VERSION = 'v2.0.3';
const PREFIX = 'senjo-';
const CACHE = PREFIX + VERSION;
const SHELL = [
  './', './index.html', './style.css', './core.js', './app.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// アプリ本体はネット優先（更新を素早く反映）、取れなければキャッシュ。Dropbox等の外部APIは素通し。
// 電波が弱くて返事が来ないときも、保存してある分があれば待ち時間を区切ってそれで開く（保存が無いものは待つ）
const PAGE_WAIT = 4000, FILE_WAIT = 10000;
const fromCacheClients = new Set();      // 保存してある画面で開いたページ。残りのファイルも保存してある分でそろえる（新旧を混ぜない）
async function fetchWithin(url, ms) {
  const ac = new AbortController(); const timer = ms ? setTimeout(() => ac.abort(), ms) : 0;
  try {
    const res = await fetch(url, { cache: 'no-cache', signal: ac.signal });
    await res.clone().arrayBuffer();     // 途中で止まることもあるので、中身が全部届いたことまで確かめる
    return res;
  } finally { clearTimeout(timer); }
}
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || req.method !== 'GET') return;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;                 // このアプリの公開資産だけを扱う
  event.respondWith((async () => {
    const page = req.mode === 'navigate';
    const cached = await caches.match(req, { ignoreSearch: true }) || (page ? await caches.match('./index.html') : undefined);
    if (cached && !page && fromCacheClients.has(event.clientId)) return cached;
    const useCached = () => { if (page && event.resultingClientId) { if (fromCacheClients.size > 50) fromCacheClients.clear(); fromCacheClients.add(event.resultingClientId); } return cached; };
    try {
      // 毎回サーバーに確認して取る（変わっていなければ 304 で軽い）。「更新」直後に古いファイルが読まれるのを防ぐ
      const res = await fetchWithin(url.origin + url.pathname + url.search, cached ? (page ? PAGE_WAIT : FILE_WAIT) : 0);
      if (res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      } else if (res.status >= 500 && cached) return useCached();      // サーバーの一時的な不具合
      return res;
    } catch (e) {
      if (cached) return useCached();
      throw e;
    }
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
