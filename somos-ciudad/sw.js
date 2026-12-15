// SOMOS CIUDAD · service worker: app disponible sin señal y mosaicos del mapa ya vistos en caché.
const VERSION = "sc-v0.10.0";
const APP = ["./", "index.html", "aviso.html", "estilos.css", "app.js", "datos.js", "manifest.webmanifest",
  "vendor/leaflet.js", "vendor/leaflet.css", "app-icon-192.png", "app-icon-512.png", "apple-touch-icon.png", "favicon-64.png", "marca/logo-claro.png", "marca/logo-oscuro.png", "fonts/outfit-latin-400-normal.woff2", "fonts/outfit-latin-500-normal.woff2", "fonts/outfit-latin-700-normal.woff2", "icons/m-barrier.svg","icons/m-bicycle-share.svg","icons/m-bicycle.svg","icons/m-bridge.svg","icons/m-bus.svg","icons/m-car.svg","icons/m-caution.svg","icons/m-danger.svg","icons/m-drinking-water.svg","icons/m-entrance.svg","icons/m-information.svg","icons/m-landuse.svg","icons/m-marker.svg","icons/m-natural.svg","icons/m-park-alt1.svg","icons/m-park.svg","icons/m-parking-garage.svg","icons/m-parking.svg","icons/m-playground.svg","icons/m-racetrack-cycling.svg","icons/m-rail-light.svg","icons/m-road-accident.svg","icons/m-roadblock.svg","icons/m-school.svg","icons/m-shelter.svg","icons/m-toilet.svg","icons/m-town-hall.svg","icons/m-waste-basket.svg","icons/m-water.svg","icons/marker.svg","icons/t-bench.svg","icons/t-bicycle_structure.svg","icons/t-bulb.svg","icons/t-bulb3.svg","icons/t-kerb-lowered.svg","icons/t-pedestrian.svg","icons/t-pedestrian_crosswalk.svg","icons/t-sign_and_pedestrian.svg","icons/t-stop.svg","icons/t-taxi_stand.svg","icons/t-traffic_signals.svg","icons/t-transit.svg","icons/t-transit_shelter.svg","icons/t-utility_pole.svg","icons/t-waste.svg","icons/t-wheelchair.svg"];
const MOSAICOS = "sc-mosaicos-v2", MAX_MOSAICOS = 1500;

self.addEventListener("install", e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(APP)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== MOSAICOS).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (url.hostname === "tile.openstreetmap.org") {
    e.respondWith(caches.open(MOSAICOS).then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      try {
        const r = await fetch(e.request);
        if (r.ok) { c.put(e.request, r.clone()); recortar(c); } // nunca guardar errores (403, 429…)
        return r;
      } catch { return new Response("", { status: 504 }); }
    }));
    return;
  }
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) return; // la API siempre va a la red
  if (url.origin === location.origin && url.pathname.startsWith("/video/")) return; // video directo (rangos 206), sin caché
  if (url.origin === location.origin) {
    // Red primero para tener siempre la última versión; caché si no hay señal.
    e.respondWith(fetch(e.request).then(r => { const k = r.clone(); caches.open(VERSION).then(c => c.put(e.request, k)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("index.html"))));
  }
});
let recortando = false;
async function recortar(c) {
  if (recortando) return; recortando = true;
  const ks = await c.keys(); for (let i = 0; i < ks.length - MAX_MOSAICOS; i++) await c.delete(ks[i]);
  recortando = false;
}
