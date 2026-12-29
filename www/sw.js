/* 臻慧徒步 service worker —— 应用外壳离线缓存 */
const CACHE='ecohealth-v28';
const SHELL=[
  './','index.html','css/style.css','js/app.js','manifest.webmanifest',
  'vendor/leaflet/leaflet.js','vendor/leaflet/leaflet.css',
  'vendor/leaflet/images/marker-icon.png','vendor/leaflet/images/marker-icon-2x.png','vendor/leaflet/images/marker-shadow.png',
  'icons/logo.jpg','icons/icon-192.png','icons/icon-512.png','icons/icon-maskable-512.png'
];
self.addEventListener('install',e=>{ e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())); });
self.addEventListener('activate',e=>{ e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())); });
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET') return;                 // api.php 写请求直接走网络
  if(url.pathname.includes('api.php')) return;          // 线路库始终联网
  if(url.hostname.includes('tile')){                    // 地图瓦片：缓存优先，减小流量
    e.respondWith(caches.open(CACHE).then(async c=>{ const hit=await c.match(e.request); if(hit) return hit;
      try{ const res=await fetch(e.request); c.put(e.request,res.clone()); return res; }catch(err){ return new Response('',{status:503}); } }));
    return;
  }
  // 应用外壳：网络优先，失败回退缓存（离线可用）
  e.respondWith(fetch(e.request).then(res=>{ const cp=res.clone(); caches.open(CACHE).then(c=>c.put(e.request,cp)); return res; }).catch(()=>caches.match(e.request)));
});
