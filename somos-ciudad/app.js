/* SOMOS CIUDAD · prototipo PWA v0.1
   Reporte en tres toques: eje → qué es → tipo (enviar). GPS y hora automáticos, foto opcional.
   Los reportes se guardan primero en el teléfono (IndexedDB) y se envían al servidor (/api) cuando hay señal.
   El mapa muestra los reportes propios y los de otras personas ya aprobados por moderación. */
(() => {
"use strict";
// En GitHub Pages no hay servidor: la app funciona solo en el teléfono. En Cloudflare, la API vive en /api del mismo dominio.
const API = /github\.io$/.test(location.hostname) || location.protocol === "file:" ? null : "/api";
const VELOCIDAD_VEHICULO = 6.9;      // m/s ≈ 25 km/h
const RADIO_CERCA = 120;
const AVISO_VERSION = "6";            // subir al cambiar el aviso legal: se vuelve a mostrar
const PRECISION_MINIMA = 100;         // m; peor que esto, se pide fijar el punto a mano             // m para "¿sigue ahí?"
const C = window.CATALOGO;
const $ = s => document.querySelector(s);
const ejePorId = Object.fromEntries(C.ejes.map(e => [e.id, e]));
const catPorId = {}; C.ejes.forEach(e => e.categorias.forEach(c => catPorId[c.id] = { ...c, eje: e.id }));
const tipoPorId = Object.fromEntries(C.tipos.map(t => [t.id, t]));

const ico = (nombre, extra = "") => `<span class="ic ${extra}"><i style="--svg:url(icons/${nombre}.svg)"></i></span>`;
const esc = s => String(s ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- Participante anónimo ---------- */
let participante = localStorage.getItem("sc_participante");
if (!participante) { participante = uid(); localStorage.setItem("sc_participante", participante); }
/* Huella pública del participante: el servidor no publica el identificador (es el código de respaldo). */
let miHuella = null;
const huellaLista = (async () => { try {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(participante)));
  miHuella = [...b.slice(0, 12)].map(x => x.toString(16).padStart(2, "0")).join("");
} catch { } })();

/* ---------- Base local (IndexedDB) ---------- */
const db = {
  _p: null,
  abrir() {
    return this._p ||= new Promise((ok, mal) => {
      const r = indexedDB.open("somos-ciudad", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("reportes", { keyPath: "id" });
      r.onsuccess = () => {
        const d = r.result;                       // iOS cierra la conexión al ir a la cámara: se reabre
        d.onclose = () => { this._p = null; }; d.onversionchange = () => { d.close(); this._p = null; };
        ok(d);
      };
      r.onerror = () => { this._p = null; mal(r.error); };
    });
  },
  async tx(modo, fn, intento = 0) {
    try {
      const d = await this.abrir();
      return await new Promise((ok, mal) => {
        const t = d.transaction("reportes", modo); const s = t.objectStore("reportes");
        const res = fn(s); t.oncomplete = () => ok(res && res.result);
        t.onerror = () => mal(t.error); t.onabort = () => mal(t.error || new Error("Transacción cancelada"));
      });
    } catch (e) {
      if (intento) throw e;
      try { (await this._p)?.close(); } catch { }
      this._p = null; return this.tx(modo, fn, 1);
    }
  },
  /* La foto se guarda como bytes (ArrayBuffer): Safari en iPhone falla a veces al guardar Blobs */
  async aGuardar(r) {
    if (!(r.foto instanceof Blob)) return r;
    return { ...r, foto: null, fotoBytes: await r.foto.arrayBuffer(), fotoTipo: r.foto.type || "image/jpeg" };
  },
  deGuardado(r) {
    if (!r || !r.fotoBytes) return r;
    const { fotoBytes, fotoTipo, ...x } = r; x.foto = new Blob([fotoBytes], { type: fotoTipo }); return x;
  },
  async todos() { return ((await this.tx("readonly", s => s.getAll())) || []).map(r => this.deGuardado(r)); },
  async guardar(r) { const g = await this.aGuardar(r); return this.tx("readwrite", s => s.put(g)); },
  borrar(id) { return this.tx("readwrite", s => s.delete(id)); },
  vaciar() { return this.tx("readwrite", s => s.clear()); }
};

/* ---------- Mapa ---------- */
const mapa = L.map("mapa", { zoomControl: false, attributionControl: true }).setView([14.6349, -90.5069], 14);
L.control.zoom({ position: "topright", zoomInTitle: "Acercar", zoomOutTitle: "Alejar" }).addTo(mapa);
/* Tema claro / oscuro: "auto" sigue al teléfono; se puede fijar desde el menú */
const OSCURO_MQ = matchMedia("(prefers-color-scheme: dark)");
let tema = localStorage.getItem("sc_tema") || "auto";
const esOscuro = () => tema === "oscuro" || (tema === "auto" && OSCURO_MQ.matches);
// Mapa base: teselas estándar de OpenStreetMap (sin clave). El modo oscuro se logra invirtiendo colores con CSS.
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, crossOrigin: true, referrerPolicy: "strict-origin-when-cross-origin", attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(mapa);
function aplicarTema() {
  document.documentElement.dataset.tema = tema;
  const osc = esOscuro();
  document.documentElement.classList.toggle("oscuro", osc);
  document.querySelector('meta[name="theme-color"]').content = osc ? "#0B1F3B" : "#F4EFE6";
  const b = document.getElementById("btnTema");
  if (b) { b.textContent = osc ? "☀" : "☾"; b.title = osc ? "Cambiar a modo claro" : "Cambiar a modo oscuro"; b.setAttribute("aria-label", b.title); }
}
// Botón de la barra: alterna claro/oscuro. "Automático" (seguir al teléfono) se elige en el menú.
document.getElementById("btnTema").onclick = () => {
  tema = esOscuro() ? "claro" : "oscuro"; localStorage.setItem("sc_tema", tema); aplicarTema();
  toast(tema === "oscuro" ? "Modo oscuro" : "Modo claro", "Automático", () => { tema = "auto"; localStorage.setItem("sc_tema", tema); aplicarTema(); toast("Sigue el modo del teléfono"); }, 3500);
};
OSCURO_MQ.addEventListener?.("change", aplicarTema);
aplicarTema();
const capa = L.layerGroup().addTo(mapa);
/* Capa «Aliados»: pines discretos de comercios aliados, solo con zoom de barrio y apagable desde el menú. */
const capaAliados = L.layerGroup();
let verAliados = localStorage.getItem("sc_ver_aliados") !== "no";
const ZOOM_ALIADOS = 14;
function pintarAliados() {
  capaAliados.clearLayers();
  const on = verAliados && mapa.getZoom() >= ZOOM_ALIADOS;
  if (!on) { capaAliados.remove(); return; }
  (C.aliados || []).filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon)).forEach(a => {
    const r = RANGOS.find(x => x.rango === a.rango);
    capaAliados.addLayer(L.marker([a.lat, a.lon], { icon: L.divIcon({ html: `<div class="mk-aliado" title="Aliado">🎁</div>`,
      className: "", iconSize: [24, 24], iconAnchor: [12, 12] }), zIndexOffset: -500, keyboard: false })
      .bindPopup(`<div class="pop-aliado"><small>ALIADO</small><b>${esc(a.nombre)}</b>${esc(a.beneficio)}
        <span>${r ? `${r.ic} Desde ${r.rango}` : ""}</span><button onclick="document.dispatchEvent(new Event('sc-beneficios'))">Ver beneficios</button></div>`));
  });
  capaAliados.addTo(mapa);
}
mapa.on("zoomend", () => pintarAliados());
/* Límites: municipios del departamento de Guatemala (y zonas de la ciudad cuando existan en limites/).
   Línea fina debajo de los reportes; nombres solo con zoom de ciudad para no ensuciar el mapa. */
mapa.createPane("limites"); mapa.getPane("limites").style.zIndex = 350; mapa.getPane("limites").style.pointerEvents = "none";
const capaLimites = L.layerGroup();
let verLimites = localStorage.getItem("sc_ver_limites") !== "no", limitesCargados = false;
const ARCHIVOS_LIMITES = [["limites/municipios-guatemala.geojson", "municipio"], ["limites/zonas-guatemala.geojson", "zona"]];
async function cargarLimites() {
  limitesCargados = true;
  for (const [url, clase] of ARCHIVOS_LIMITES) {
    try {
      const r = await fetch(url); if (!r.ok) continue;
      const gj = await r.json();
      L.geoJSON(gj, { pane: "limites", interactive: false, attribution: clase === "zona" ? "Zonas: OSM" : "Límites: geoBoundaries",
        style: f => ({ className: `limite limite-${clase}${f.properties.tipo === "lago" ? " limite-lago" : ""}`, weight: clase === "zona" ? 1.2 : 1.8, fill: false }),
        onEachFeature: (f, capa) => { if (f.properties.tipo === "lago") return;
          L.tooltip({ permanent: true, direction: "center", className: `etiqueta-limite etiqueta-${clase}`, pane: "limites" })
            .setLatLng(f.properties.centro ? [f.properties.centro[1], f.properties.centro[0]] : capa.getBounds().getCenter())
            .setContent(esc(f.properties.nombre)).addTo(capaLimites); }
      }).addTo(capaLimites);
    } catch { /* sin conexión: se intenta la próxima vez */ limitesCargados = false; }
  }
  pintarLimites();
}
function pintarLimites() {
  if (!verLimites) { capaLimites.remove(); return; }
  if (!limitesCargados) { cargarLimites(); return; }
  capaLimites.addTo(mapa);
  const z = mapa.getZoom(), el = mapa.getContainer();
  el.classList.toggle("ver-etq-municipio", z >= 10 && z <= 13);
  el.classList.toggle("ver-etq-zona", z >= 13 && z <= 16);
}
mapa.on("zoomend", pintarLimites);
pintarLimites();
document.addEventListener("sc-beneficios", () => { mapa.closePopup(); abrirBeneficios(); });
let reportes = [];
const ejesVisibles = new Set(C.ejes.map(e => e.id));

function marcador(r) {
  const e = ejePorId[r.eje], c = catPorId[r.categoria], t = tipoPorId[r.tipo];
  const cls = ["mk", r.estado === "resuelto" ? "resuelto" : "", !r.remoto && r.sync !== "demo" && API ? "pendiente" : ""].join(" ");
  const html = `<div class="${cls}" style="--c:${e.color};--ci:${e.ci || "#fff"};--t:${t.color}">${ico(c.ic)}<b>${t.marca}</b></div>`;
  return L.marker([r.lat, r.lon], { icon: L.divIcon({ html, className: "", iconSize: [34, 34], iconAnchor: [17, 17] }) })
    .on("click", () => abrirDetalle(r.id));
}
/* Puntos calientes: donde se juntan varios reportes, un solo ícono con pulso naranja que crece con la cantidad.
   Agrupa por celdas de pantalla; con zoom de calle (≥17) siempre se ven los reportes uno por uno. */
const CELDA_GRUPO = 56, ZOOM_SIN_GRUPOS = 17;
function puntoCaliente(lista) {
  const n = lista.length, lat = lista.reduce((a, r) => a + r.lat, 0) / n, lon = lista.reduce((a, r) => a + r.lon, 0) / n;
  const tam = Math.round(Math.min(64, 34 + Math.log2(n) * 7));
  const prob = lista.filter(r => r.tipo === "problema" && r.estado !== "resuelto").length;
  const vel = Math.max(1.1, 2.6 - Math.log2(n) * 0.25).toFixed(2);   // más reportes, pulso más rápido
  const html = `<div class="caliente" style="--tam:${tam}px;--vel:${vel}s" aria-label="${n} reportes"><i></i><i></i><b>${n}</b></div>`;
  return L.marker([lat, lon], { icon: L.divIcon({ html, className: "", iconSize: [tam, tam], iconAnchor: [tam / 2, tam / 2] }),
    title: `${n} reportes${prob ? ` · ${prob} problemas activos` : ""}`, zIndexOffset: 200 })
    .on("click", () => {
      const b = L.latLngBounds(lista.map(r => [r.lat, r.lon]));
      if (b.getNorthEast().equals(b.getSouthWest()) || mapa.getZoom() >= ZOOM_SIN_GRUPOS - 1) mapa.setView(b.getCenter(), ZOOM_SIN_GRUPOS);
      else mapa.fitBounds(b, { padding: [60, 60], maxZoom: ZOOM_SIN_GRUPOS });
    });
}
function pintar() {
  capa.clearLayers();
  const vis = reportes.filter(r => ejesVisibles.has(r.eje));
  if (mapa.getZoom() >= ZOOM_SIN_GRUPOS) vis.forEach(r => capa.addLayer(marcador(r)));
  else {
    const celdas = new Map();
    vis.forEach(r => { const pt = mapa.project([r.lat, r.lon]); const k = `${Math.floor(pt.x / CELDA_GRUPO)}:${Math.floor(pt.y / CELDA_GRUPO)}`;
      (celdas.get(k) || celdas.set(k, []).get(k)).push(r); });
    celdas.forEach(l => capa.addLayer(l.length > 1 ? puntoCaliente(l) : marcador(l[0])));
  }
  revisarCercanos();
}
mapa.on("zoomend", pintar);
/* Reportes de otras personas (aprobados) + votos propios */
let remotos = JSON.parse(localStorage.getItem("sc_remotos") || "[]");
const misVotos = JSON.parse(localStorage.getItem("sc_votos") || "{}");          // id → voto
const colaVotos = JSON.parse(localStorage.getItem("sc_cola_votos") || "[]");    // votos por enviar
const guardarVotos = () => { localStorage.setItem("sc_votos", JSON.stringify(misVotos)); localStorage.setItem("sc_cola_votos", JSON.stringify(colaVotos)); };
async function recargar() {
  const locales = await db.todos();
  const porId = new Map(remotos.map(r => [r.id, { ...r, remoto: true }]));
  for (const l of locales) {
    const r = porId.get(l.id);
    // Si ya está aprobado en el servidor, se usan sus conteos y se conserva la foto local
    porId.set(l.id, r ? { ...r, foto: l.foto, aprobado: true } : l);
  }
  reportes = [...porId.values()].sort((a, b) => a.creado.localeCompare(b.creado));
  pintar();
}
async function traerRemotos() {
  if (!API || !navigator.onLine) return;
  try {
    const res = await fetch(`${API}/reportes`, { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    await huellaLista;
    remotos = (j.reportes || []).map(r => r.participante && r.participante === miHuella ? { ...r, participante } : r);
    localStorage.setItem("sc_remotos", JSON.stringify(remotos));
    recargar();
  } catch { /* sin señal: se usa la copia guardada */ }
}

/* Filtros por eje */
$("#filtros").innerHTML = C.ejes.map(e =>
  `<button class="filtro" data-eje="${e.id}" style="--c:${e.color};--ci:${e.ci || "#fff"}">${ico(e.icono)}${esc(e.nombre.split(" ")[0])}</button>`).join("");
$("#filtros").onclick = ev => {
  const b = ev.target.closest(".filtro"); if (!b) return;
  const id = b.dataset.eje;
  ejesVisibles.has(id) ? ejesVisibles.delete(id) : ejesVisibles.add(id);
  b.classList.toggle("off", !ejesVisibles.has(id)); pintar();
};

/* ---------- GPS ---------- */
let pos = null, yo = null, circulo = null, primeraVez = true;
let posManual = null;   // ubicación fijada a mano (computadora o GPS malo); se usa hasta que el GPS sea preciso
function alPosicion(p) {
  const prec = Math.round(p.coords.accuracy);
  if (posManual && prec > PRECISION_MINIMA) return;   // el GPS sigue impreciso: se mantiene el punto fijado a mano
  posManual = null;
  pos = { lat: p.coords.latitude, lon: p.coords.longitude, precision: prec, velocidad: p.coords.speed, t: Date.now() };
  dibujarYo();
}
function dibujarYo() {
  const ll = [pos.lat, pos.lon];
  if (!yo) {
    yo = L.marker(ll, { icon: L.divIcon({ html: '<div class="yo"></div>', className: "", iconSize: [24, 24] }), interactive: false, zIndexOffset: 800 }).addTo(mapa);
    circulo = L.circle(ll, { radius: pos.precision, color: "#0A58FF", weight: 2, opacity: .6, fillOpacity: .1, interactive: false }).addTo(mapa);
  } else { yo.setLatLng(ll); circulo.setLatLng(ll).setRadius(pos.precision || 0); }
  yo.getElement()?.querySelector(".yo")?.classList.toggle("manual", !!pos.manual);
  if (primeraVez) { mapa.setView(ll, pos.precision > 2000 ? 13 : 17); primeraVez = false; }
  const g = $("#gps");
  if (pos.manual) { g.textContent = "📍 Ubicación fijada · cambiar"; g.className = "gps bien"; }
  else { const t = pos.precision >= 1000 ? Math.round(pos.precision / 1000) + " km" : pos.precision + " m";
         g.textContent = pos.precision > PRECISION_MINIMA ? `📍 Fijar mi ubicación (GPS ±${t})` : `GPS ±${t}`;
         g.className = "gps " + (pos.precision <= 25 ? "bien" : pos.precision > PRECISION_MINIMA ? "mal" : ""); }
  revisarCercanos();
}
function alErrorGps(e) {
  const g = $("#gps"); g.className = "gps mal";
  if (pos?.manual) return;
  g.textContent = e.code === 1 ? "📍 Fijar mi ubicación (sin permiso de GPS)" : "📍 Fijar mi ubicación (sin GPS)";
}
/* Tocar el indicador de GPS permite fijar la ubicación a mano */
$("#gps").onclick = () => {
  const c = pos ? [pos.lat, pos.lon] : [mapa.getCenter().lat, mapa.getCenter().lng];
  modoAjustar("Arrastra el pin o toca el mapa donde estás", c, ll => {
    posManual = true; pos = { lat: ll.lat, lon: ll.lng, precision: null, manual: true, velocidad: null, t: Date.now() };
    dibujarYo(); mapa.setView(ll, Math.max(mapa.getZoom(), 17)); revisarCercanos(); toast("Ubicación fijada. Tus reportes usarán este punto");
  });
};
if ("geolocation" in navigator) navigator.geolocation.watchPosition(alPosicion, alErrorGps, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
else alErrorGps({ code: 0 });
$("#btnCentrar").onclick = () => pos ? mapa.setView([pos.lat, pos.lon], 18) : toast("Todavía no hay señal de GPS");

/* En modo ajustar, tocar el mapa mueve el pin a ese punto */
mapa.on("click", ev => { if (ajustando && pinAjuste) pinAjuste.setLatLng(ev.latlng); });

/* ---------- Red ---------- */
function estadoRed() { $("#estadoRed").hidden = navigator.onLine; if (navigator.onLine) sincronizar(); }
addEventListener("online", estadoRed); addEventListener("offline", estadoRed);

/* ---------- Toast ---------- */
let toastT;
function toast(msg, accion, fn, ms = 4000) {
  const t = $("#toast"); t.innerHTML = `<span>${esc(msg)}</span>` + (accion ? `<button>${esc(accion)}</button>` : "");
  t.hidden = false; if (accion) t.querySelector("button").onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms);
}

/* ---------- Modal ---------- */
function modal(html) { $("#modalCaja").innerHTML = html; $("#modal").hidden = false; return $("#modalCaja"); }
const cerrarModal = () => $("#modal").hidden = true;

function avisoSeguridad(despues) {
  const m = modal(`<div class="grande">🚗✋</div><h2>Nunca reportes manejando</h2>
    <p>Reporta si vas a pie, en bici detenido, de pasajero, o con el vehículo estacionado. Ningún reporte vale un accidente.</p>
    <p><b>Cómo funciona:</b> toca <b>Reportar</b>, elige el tema, el ícono y si es un problema, algo que funciona bien o una propuesta. El GPS y la hora se guardan solos. La foto es opcional, pero ayuda mucho.</p>
    <p style="font-size:13px;color:var(--gris)">No fotografíes caras, placas ni datos de otras personas. Tus reportes son anónimos y se revisan antes de publicarse.</p>
    <p style="font-size:13px;color:var(--gris)">La información la aportan los usuarios, es de dominio público y puede tener errores u omisiones. El uso que hagas de ella es tu responsabilidad. Para retirar información escribe a info@syntropy.earth. Al continuar aceptas el <a href="aviso.html" target="_blank" rel="noopener">aviso legal y términos de uso</a>.</p>
    <div class="acciones"><button class="btn-primario" id="mOk">Acepto y entiendo</button></div>`);
  m.querySelector("#mOk").onclick = () => { localStorage.setItem("sc_aviso", AVISO_VERSION); cerrarModal(); despues && despues(); };
}
function siVaManejando(seguir) {
  const reciente = pos && Date.now() - pos.t < 15000;
  if (!(reciente && pos.velocidad != null && pos.velocidad > VELOCIDAD_VEHICULO)) return seguir();
  const m = modal(`<div class="grande">⚠️</div><h2>Parece que vas en vehículo</h2>
    <p>Vas a unos ${Math.round(pos.velocidad * 3.6)} km/h. Si estás manejando, reporta cuando te detengas.</p>
    <div class="acciones"><button class="btn-primario" id="mPas">Soy pasajero o estoy detenido</button>
    <button class="btn-sec" id="mNo">Lo hago después</button></div>`);
  m.querySelector("#mPas").onclick = () => { cerrarModal(); seguir(); };
  m.querySelector("#mNo").onclick = cerrarModal;
}

/* ---------- Flujo de reporte ---------- */
let borrador = null, paso = 0;
const hoja = $("#hoja"), cuerpo = $("#hojaCuerpo");

function abrirHoja() { $("#toast").hidden = true; $("#velo").hidden = false; hoja.hidden = false; }
function cerrarHoja() { $("#velo").hidden = true; hoja.hidden = true; $("#detalle").hidden = true; $("#menu").hidden = true; }
$("#velo").onclick = () => { cerrarHoja(); borrador = null; };
$("#btnCerrar").onclick = () => { cerrarHoja(); borrador = null; };
$("#btnAtras").onclick = () => { if (paso > 1) mostrarPaso(paso - 1); else { cerrarHoja(); borrador = null; } };

$("#btnReportar").onclick = () => {
  const empezar = () => siVaManejando(() => {
    borrador = { id: uid(), creado: new Date().toISOString(), participante, version: C.version,
      lat: pos?.lat ?? mapa.getCenter().lat, lon: pos?.lon ?? mapa.getCenter().lng,
      precision: pos?.precision ?? null, ubicacion: pos && !pos.manual ? "gps" : "manual",
      eje: null, categoria: null, tipo: null, gravedad: null, afecta: [], comentario: "", foto: null,
      estado: "activo", sigue: 0, resuelto: 0, ultimaConfirmacion: null, misVotos: {}, sync: "pendiente" };
    abrirHoja(); mostrarPaso(1);
    if (!pos) toast("Sin GPS todavía: revisa el punto con «Ajustar»", null, null, 5000);
  });
  localStorage.getItem("sc_aviso") === AVISO_VERSION ? empezar() : avisoSeguridad(empezar);
};

function marcarPasos(n) { document.querySelectorAll(".pasos i").forEach((i, k) => i.classList.toggle("on", k < n)); }

function mostrarPaso(n) {
  paso = n; marcarPasos(n); cuerpo.scrollTop = 0;
  if (n === 1) {
    $("#hojaTitulo").textContent = "¿De qué se trata?";
    cuerpo.innerHTML = `<div class="rejilla ejes">${C.ejes.map(e =>
      `<button class="tile" data-eje="${e.id}" style="--c:${e.color};--ci:${e.ci || "#fff"}">${ico(e.icono)}${esc(e.nombre)}</button>`).join("")}</div>`;
    cuerpo.onclick = ev => { const b = ev.target.closest("[data-eje]"); if (!b) return; borrador.eje = b.dataset.eje; mostrarPaso(2); };
  }
  if (n === 2) {
    const e = ejePorId[borrador.eje];
    $("#hojaTitulo").textContent = e.nombre;
    cuerpo.innerHTML = (e.aviso ? `<p class="aviso-eje">🚗✋ ${esc(e.aviso)}</p>` : "") + `<div class="rejilla">${e.categorias.map(c =>
      `<button class="tile" data-cat="${c.id}" style="--c:${e.color};--ci:${e.ci || "#fff"}">${ico(c.ic)}${esc(c.txt)}</button>`).join("")}</div>`;
    cuerpo.onclick = ev => { const b = ev.target.closest("[data-cat]"); if (!b) return; borrador.categoria = b.dataset.cat; mostrarPaso(3); };
  }
  if (n === 3) {
    // Ubicación imprecisa (computadora, interiores) o sin GPS: se pide fijar el punto a mano antes de enviar
    const impreciso = borrador.ubicacion !== "manual" && (borrador.precision == null || borrador.precision > PRECISION_MINIMA);
    if (impreciso && !borrador.ajustePedido) {
      borrador.ajustePedido = true;
      return modoAjustar(borrador.precision == null ? "Sin GPS: arrastra el pin o toca el punto exacto"
        : `Ubicación aproximada (±${borrador.precision >= 1000 ? Math.round(borrador.precision / 1000) + " km" : borrador.precision + " m"}): arrastra el pin o toca el punto exacto`);
    }
    pasoEnviar();
  }
}

function textoUbicacion() {
  if (borrador.ubicacion === "manual") return "Punto marcado a mano";
  return borrador.precision != null ? `GPS ±${borrador.precision} m` : "Sin GPS";
}

function pasoEnviar() {
  const e = ejePorId[borrador.eje], c = catPorId[borrador.categoria];
  $("#hojaTitulo").textContent = "Enviar";
  cuerpo.innerHTML = `
    <div class="elegido" style="--c:${e.color};--ci:${e.ci || "#fff"}">${ico(c.ic)}<div><b>${esc(c.txt)}</b><small>${esc(textoUbicacion())}</small></div>
      <button class="ajustar" id="bAjustar">Ajustar</button></div>
    ${c.otro ? `<input class="comentario" id="iCom" maxlength="280" placeholder="¿Qué es? Descríbelo en pocas palabras" value="${esc(borrador.comentario)}">` : ""}
    <div class="enviar">${C.tipos.map(t =>
      `<button class="btn-enviar" data-tipo="${t.id}" style="--c:${t.color}"><span class="marca-tipo">${t.marca}</span>${esc(t.txt)}<small>Enviar</small></button>`).join("")}</div>
    <div class="opcional">
      <h3>Opcional, antes de enviar</h3>
      ${borrador.foto ? `<div class="foto-elegida"><img src="${URL.createObjectURL(borrador.foto)}" alt="Foto elegida">
        <div class="foto-acciones"><button class="pill" id="bFoto">📷 Otra foto</button><button class="pill" id="bGaleria">Galería</button>
        <button class="pill quitar" id="bQuitarFoto">✕ Quitar foto</button></div></div>`
      : `<div class="fila-foto"><button class="btn-foto" id="bFoto">📷 Tomar foto</button><button class="btn-foto" id="bGaleria">Galería</button></div>`}
      <p class="nota-foto">Enfoca el elemento urbano. Evita caras, placas y datos de otras personas; si aparecen, la foto no se publica.</p>
      <h3>Si es problema, ¿qué tan grave?</h3>
      <div class="fila" id="fGrav">${C.gravedad.map(g =>
        `<button class="pill g${g.id} ${borrador.gravedad === g.id ? "on" : ""}" data-g="${g.id}">${g.id} · ${esc(g.txt)}</button>`).join("")}</div>
      <h3>¿A quién afecta más?</h3>
      <div class="fila" id="fAfecta">${C.afecta.map(a =>
        `<button class="pill ${borrador.afecta.includes(a.id) ? "on" : ""}" data-a="${a.id}">${esc(a.txt)}</button>`).join("")}</div>
      ${c.otro ? "" : `<h3>Comentario</h3>
      <input class="comentario" id="iCom" maxlength="280" placeholder="Nombre del lugar o detalle corto" value="${esc(borrador.comentario)}">`}
    </div>
    <p class="nota">Se guarda con fecha, hora y ubicación. Anónimo.</p>`;
  cuerpo.onclick = ev => {
    const t = ev.target;
    const bt = t.closest("[data-tipo]"); if (bt) return enviar(bt.dataset.tipo);
    const g = t.closest("[data-g]");
    if (g) { const v = +g.dataset.g; borrador.gravedad = borrador.gravedad === v ? null : v;
      document.querySelectorAll("#fGrav .pill").forEach(p => p.classList.toggle("on", +p.dataset.g === borrador.gravedad)); }
    const a = t.closest("[data-a]");
    if (a) { const id = a.dataset.a, i = borrador.afecta.indexOf(id); i < 0 ? borrador.afecta.push(id) : borrador.afecta.splice(i, 1); a.classList.toggle("on"); }
    if (t.closest("#bFoto")) $("#inputFoto").click();
    if (t.closest("#bGaleria")) $("#inputGaleria").click();
    if (t.closest("#bQuitarFoto")) { borrador.foto = null; pasoEnviar(); }
    if (t.closest("#bAjustar")) modoAjustar();
  };
  $("#iCom").oninput = ev => { if (borrador) borrador.comentario = ev.target.value; ev.target.classList.remove("falta"); };
}

/* Foto: se reduce a 1280 px JPEG y se descartan metadatos (EXIF) al pasar por canvas */
$("#inputFoto").onchange = $("#inputGaleria").onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f || !borrador) return;
  try { borrador.foto = await reducirFoto(f, 1280, .78); } catch { borrador.foto = f; }
  pasoEnviar();
};
async function cargarImagen(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { }
  const url = URL.createObjectURL(file);           // Safari antiguo: se decodifica con <img>
  try { const im = new Image(); im.src = url; await im.decode(); return im; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function reducirFoto(file, max, q) {
  const bmp = await cargarImagen(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  const b = await new Promise(ok => cv.toBlob(ok, "image/jpeg", q));
  if (!b) throw new Error("No se pudo reducir la foto");
  return b;
}

/* Ajustar ubicación: pin que se arrastra, o se toca el mapa para moverlo */
let ajustando = false, pinAjuste = null, alUsarPunto = null;
const ICONO_PIN = L.divIcon({ className: "", html: '<div class="pin-ajuste"></div>', iconSize: [36, 46], iconAnchor: [18, 44] });
function modoAjustar(texto = "Arrastra el pin o toca el mapa en el punto exacto", centro = null, alUsar = null) {
  ajustando = true; $("#ajustarTexto").textContent = texto;
  hoja.hidden = true; $("#velo").hidden = true; $("#toast").hidden = true;
  ["#btnReportar", "#gps", "#btnCentrar", "#filtros", "#chipCerca"].forEach(s => $(s).hidden = true);
  $("#ajustarBarra").hidden = false;
  const c = centro || [borrador.lat, borrador.lon];
  const lejos = (centro ? null : borrador.precision) > 2000;
  mapa.setView(c, lejos ? Math.max(mapa.getZoom(), 13) : Math.max(mapa.getZoom(), 18));
  pinAjuste = L.marker(c, { icon: ICONO_PIN, draggable: true, autoPan: true, zIndexOffset: 1000 }).addTo(mapa);
  alUsarPunto = alUsar || (ll => { borrador.lat = ll.lat; borrador.lon = ll.lng; borrador.ubicacion = "manual"; borrador.precision = null; abrirHoja(); pasoEnviar(); });
}
function salirAjuste() {
  ajustando = false; if (pinAjuste) { mapa.removeLayer(pinAjuste); pinAjuste = null; }
  ["#btnReportar", "#gps", "#btnCentrar", "#filtros"].forEach(s => $(s).hidden = false);
  $("#ajustarBarra").hidden = true;
}
$("#btnUsarPunto").onclick = () => { const ll = pinAjuste.getLatLng(), fn = alUsarPunto; salirAjuste(); fn(ll); };
$("#btnCancelarPunto").onclick = () => { salirAjuste(); if (borrador) { abrirHoja(); pasoEnviar(); } revisarCercanos(); };

let enviando = false;
async function enviar(tipo) {
  if (!borrador || enviando) return;
  const iCom = $("#iCom"); if (iCom) borrador.comentario = iCom.value;     // lo escrito siempre cuenta
  if (catPorId[borrador.categoria]?.otro && !borrador.comentario.trim()) {
    iCom.focus(); iCom.placeholder = "Escribe qué es para poder enviarlo"; iCom.classList.add("falta"); return;
  }
  enviando = true;
  const r = { ...borrador, afecta: [...borrador.afecta], tipo };
  if (tipo !== "problema") r.gravedad = null;
  let guardado = true;
  try { await db.guardar(r); }
  catch { guardado = false; }
  if (!guardado) {                                  // sin almacenamiento local: se manda directo
    const res = await publicar(r).catch(() => null);
    if (!res || !res.ok) {
      enviando = false;
      const motivo = res ? ((await res.json().catch(() => ({}))).error || `Error ${res.status}`) : "sin conexión";
      toast(`No se pudo enviar el reporte (${motivo}). Intenta de nuevo.`, null, null, 8000);
      return;
    }
    enviando = false; borrador = null; cerrarHoja();
    toast(`¡Enviado! Al aprobarse suma +${PUNTOS.aprobado} puntos`, null, null, 6000);
    traerRemotos().then(recargar); traerImpacto();
    return;
  }
  enviando = false; borrador = null;
  cerrarHoja(); await recargar();
  toast(navigator.onLine && API ? `¡Enviado! Al aprobarse suma +${PUNTOS.aprobado} puntos` : "Guardado. Gracias por tu aporte", "Deshacer",
    async () => { await db.borrar(r.id); await recargar(); toast("Reporte borrado"); }, 6000);
  sincronizar();
}

/* ---------- Detalle y validación "sigue ahí / ya se resolvió" ---------- */
const fecha = iso => new Date(iso).toLocaleString("es-GT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function distancia(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2));
}

function abrirDetalle(id) {
  const r = reportes.find(x => x.id === id); if (!r) return;
  const e = ejePorId[r.eje], c = catPorId[r.categoria], t = tipoPorId[r.tipo];
  const d = $("#detalle");
  const yaVoto = misVotos[r.id] || r.misVotos?.[participante];
  const dist = pos ? Math.round(distancia(pos, r)) : null;
  d.innerHTML = `
    <div class="hoja-cabeza"><span style="width:40px"></span><h2>${esc(c.txt)}</h2><button class="btn-cerrar" id="dCerrar">×</button></div>
    ${r.foto ? `<img class="det-foto" src="${URL.createObjectURL(r.foto)}" alt="Foto del reporte">` : r.foto_url ? `<img class="det-foto" src="${esc(r.foto_url)}" alt="Foto del reporte" loading="lazy">` : ""}
    <div class="elegido" style="--c:${e.color};--ci:${e.ci || "#fff"}">${ico(c.ic)}<div><b style="color:${t.color}">${t.marca} ${esc(t.txt)}${r.gravedad ? ` · gravedad ${r.gravedad}` : ""}</b>
      <small>${esc(e.nombre)}${dist != null ? ` · a ${dist} m de ti` : ""}</small></div></div>
    <div class="det-datos">
      ${r.comentario ? `«${esc(r.comentario)}»<br>` : ""}
      ${r.afecta.length ? `Afecta a: ${r.afecta.map(a => esc(C.afecta.find(x => x.id === a)?.txt)).join(", ")}<br>` : ""}
      Reportado: <b>${fecha(r.creado)}</b> · ${r.ubicacion === "manual" ? "punto a mano" : `GPS ±${r.precision ?? "?"} m`}<br>
      Confirmaciones: <b>${r.sigue}</b> sigue ahí · <b>${r.resuelto}</b> ya se resolvió${r.ultimaConfirmacion ? ` · última ${fecha(r.ultimaConfirmacion)}` : ""}<br>
      ${r.estado === "resuelto" ? "<b>Marcado como resuelto</b><br>" : ""}
      ${API && !r.remoto && !r.aprobado && r.sync !== "demo" ? (r.sync === "enviado"
        ? "<b>En revisión.</b> Solo tú lo ves hasta que se apruebe; las fotos se revisan para ocultar caras y placas."
        : "<b>Pendiente de envío.</b> Se manda solo cuando haya señal.") : ""}
    </div>
    ${yaVoto ? `<p class="nota">Ya confirmaste este reporte (${yaVoto === "sigue" ? "sigue ahí" : "ya se resolvió"}).</p>` :
      `<div class="validar"><button class="v-sigue" data-v="sigue">Sigue ahí</button><button class="v-resuelto" data-v="resuelto">Ya se resolvió</button></div>`}
    ${r.remoto ? "" : `<div class="menu-lista" style="margin-top:12px"><button class="peligro" id="dBorrar">Borrar este reporte</button></div>`}`;
  $("#toast").hidden = true; $("#velo").hidden = false; d.hidden = false;
  d.querySelector("#dCerrar").onclick = cerrarHoja;
  d.querySelectorAll("[data-v]").forEach(b => b.onclick = () => validar(r, b.dataset.v));
  if (d.querySelector("#dBorrar")) d.querySelector("#dBorrar").onclick = async () => { await db.borrar(r.id); cerrarHoja(); await recargar(); toast("Reporte borrado"); };
}

async function validar(r, voto) {
  misVotos[r.id] = voto;
  r[voto] = (r[voto] || 0) + 1; r.ultimaConfirmacion = new Date().toISOString();
  if (voto === "sigue") r.estado = "activo";
  else if ((r.resuelto >= 2 && r.resuelto > r.sigue) || r.participante === participante) r.estado = "resuelto";
  const enSitio = pos && distancia(pos, r) <= RADIO_VALIDAR && r.participante !== participante;
  if (r.remoto || r.aprobado) {
    colaVotos.push({ id: r.id, voto, ...(pos ? { lat: pos.lat, lon: pos.lon } : {}) });
    const i = remotos.findIndex(x => x.id === r.id); if (i >= 0) remotos[i] = { ...remotos[i], sigue: r.sigue, resuelto: r.resuelto, estado: r.estado };
    localStorage.setItem("sc_remotos", JSON.stringify(remotos));
  }
  guardarVotos();
  if (!r.remoto) { const { remoto, aprobado, ...loc } = r; await db.guardar(loc); }
  cerrarHoja(); await recargar();
  toast((voto === "sigue" ? "Gracias, confirmado que sigue ahí" : "Gracias, anotado como resuelto")
    + (enSitio && (r.remoto || r.aprobado) ? ` · +${PUNTOS.validacion} puntos` : ""));
  sincronizar();
}

/* Aviso de reportes cercanos para confirmar (estilo Waze) */
function revisarCercanos() {
  const chip = $("#chipCerca");
  if (!pos || !hoja.hidden) { chip.hidden = true; return; }
  const cand = reportes
    .filter(r => r.tipo === "problema" && r.estado === "activo" && !misVotos[r.id] && !r.misVotos?.[participante] && r.participante !== participante)
    .map(r => ({ r, d: distancia(pos, r) })).filter(x => x.d <= RADIO_CERCA).sort((a, b) => a.d - b.d)[0];
  if (!cand) { chip.hidden = true; return; }
  const e = ejePorId[cand.r.eje], c = catPorId[cand.r.categoria];
  chip.innerHTML = `<span class="ic" style="background:${e.color};color:${e.ci || "#fff"}"><i style="--svg:url(icons/${c.ic}.svg)"></i></span>
    <span><b>¿Sigue ahí?</b> ${esc(c.txt)} a ${Math.round(cand.d)} m</span>`;
  chip.hidden = false; chip.onclick = () => abrirDetalle(cand.r.id);
}

/* ---------- Sincronización con el servidor ---------- */
let sincronizando = false;
function publicar(r) {
  const fd = new FormData();
  const { foto, misVotos: _v, ...datos } = r;
  fd.append("reporte", JSON.stringify(datos));
  if (foto) fd.append("foto", foto, r.id + ".jpg");
  return fetch(`${API}/reportes`, { method: "POST", body: fd });
}
async function sincronizar() {
  if (!API || !navigator.onLine || sincronizando) return;
  sincronizando = true;
  try {
    for (const r of (await db.todos()).filter(x => x.sync === "pendiente")) {
      const res = await publicar(r);
      const motivo = res.ok ? "" : ((await res.json().catch(() => ({}))).error || `Error ${res.status}`);
      if (res.status >= 500 || res.status === 429) {         // se reintenta después
        toast(res.status === 429 ? motivo : "El servidor no respondió. Tu reporte quedó guardado y se reenviará solo.", null, null, 6000);
        break;
      }
      r.sync = res.ok ? "enviado" : "rechazado";            // 4xx: datos inválidos, no se reintenta
      if (!res.ok) { r.error = motivo; toast(`No se pudo publicar tu reporte: ${motivo}`, null, null, 8000); }
      await db.guardar(r);
    }
    while (colaVotos.length) {
      const v = colaVotos[0];
      const res = await fetch(`${API}/reportes/${encodeURIComponent(v.id)}/confirmar`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ participante, voto: v.voto, lat: v.lat, lon: v.lon }) });
      if (res.status >= 500) break;
      colaVotos.shift(); guardarVotos();
    }
  } catch { /* sin señal: se reintenta al volver */ }
  sincronizando = false;
  await traerRemotos(); recargar(); traerImpacto(); avisarInvitacion();
}

/* ---------- Invita a un vecino: llegar con ?i=CODIGO ---------- */
(() => {
  const u = new URL(location.href), c = (u.searchParams.get("i") || "").toUpperCase();
  if (/^[A-Z2-9]{6}$/.test(c) && !localStorage.getItem("sc_invitado_ok")) localStorage.setItem("sc_invitado", c);
  if (u.searchParams.has("i")) { u.searchParams.delete("i"); history.replaceState(null, "", u.pathname + (u.search || "") + u.hash); }
})();
async function avisarInvitacion() {
  const c = localStorage.getItem("sc_invitado");
  if (!API || !c || localStorage.getItem("sc_invitado_ok") || !navigator.onLine) return;
  try {
    const r = await fetch(`${API}/invitado`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ participante, codigo: c }) });
    if (r.ok || r.status === 404 || r.status === 400) localStorage.setItem("sc_invitado_ok", "1");
  } catch { }
}
avisarInvitacion();

/* ---------- Tu impacto: rango de vecino (premia calidad, no cantidad) ---------- */
const PUNTOS = { aprobado: 10, validacion: 2, resuelto: 5, invitacion: 15 };
const aliadoDe = rango => (C.aliados || []).filter(a => a.rango === rango);
const RADIO_VALIDAR = 300;
const RANGOS = [
  { rango: "Observador", puntos: 0, ic: "👀", txt: "Empiezas a mirar tu ciudad con otros ojos.",
    usos: ["Reportar y validar hasta 40 reportes al día", "Tu código para invitar vecinos"] },
  { rango: "Reportero", puntos: 50, ic: "📣", txt: "Tus reportes ya ayudan a que otros vean lo mismo.",
    usos: ["Tarjeta para compartir con tu insignia", "Credencial para beneficios de aliados"] },
  { rango: "Guardián", puntos: 200, ic: "🛡️", txt: "Cuidas tu zona: reportas y validas lo que ves.",
    usos: ["Hasta 60 validaciones al día"] },
  { rango: "Transformador", puntos: 600, ic: "🌱", txt: "Tus aportes ya cambiaron cosas en la ciudad.",
    usos: ["Hasta 100 validaciones al día", "Co-moderación de reportes (próximamente)"] }];
let impactoDatos = JSON.parse(localStorage.getItem("sc_impacto") || "null");
pintarAliados();
function rangoDe(puntos) { let i = 0; while (i + 1 < RANGOS.length && puntos >= RANGOS[i + 1].puntos) i++; return i; }
function pintarRango() {
  const i = rangoDe(impactoDatos?.puntos || 0);
  $("#rangoTxt").textContent = RANGOS[i].rango; $("#btnImpacto .rango-ic").textContent = RANGOS[i].ic;
}
async function traerImpacto() {
  if (!API || !navigator.onLine) return;
  try {
    const res = await fetch(`${API}/impacto?participante=${encodeURIComponent(participante)}`, { cache: "no-store" });
    if (!res.ok) return;
    const j = await res.json();
    const antes = rangoDe(impactoDatos?.puntos || 0), ahora = rangoDe(j.puntos);
    impactoDatos = j; localStorage.setItem("sc_impacto", JSON.stringify(j)); pintarRango();
    const resAntes = (JSON.parse(localStorage.getItem("sc_impacto_prev") || "null") || {}).resueltos;
    localStorage.setItem("sc_impacto_prev", JSON.stringify({ resueltos: j.resueltos }));
    if (ahora > antes && localStorage.getItem("sc_aviso")) {
      if (j.perfilRequerido && !j.perfil) toast(`${RANGOS[ahora].ic} ¡Subiste a ${RANGOS[ahora].rango}! Completa tu perfil`, "Completar", () => abrirPerfil(), 10000);
      else toast(`${RANGOS[ahora].ic} ¡Subiste a ${RANGOS[ahora].rango}!`, "Compartir", () => compartirLogro("subida"), 8000);
    }
    else if (resAntes != null && j.resueltos > resAntes) toast("🎉 Se resolvió un problema que reportaste", "Compartir", () => compartirLogro("resuelto"), 8000);
  } catch { /* sin señal */ }
}
function abrirImpacto() {
  const j = impactoDatos || { puntos: 0, aprobados: 0, en_revision: 0, validaciones: 0, resueltos: 0 };
  const i = rangoDe(j.puntos), r = RANGOS[i], sig = RANGOS[i + 1];
  const avance = sig ? Math.min(100, Math.round((j.puntos - r.puntos) / (sig.puntos - r.puntos) * 100)) : 100;
  const m = $("#menu");
  m.innerHTML = `
    <div class="hoja-cabeza"><span style="width:40px"></span><h2>Tu impacto</h2><button class="btn-cerrar" id="iCerrar">×</button></div>
    <div class="rango-tarjeta">
      <div class="rango-grande">${r.ic}</div>
      <div><small>Tu rango de vecino${j.perfil ? ` · <b class="alias">@${esc(j.perfil.usuario)}</b>` : ""}</small><b>${r.rango}</b><span>${r.txt}</span></div>
    </div>
    ${j.perfilRequerido && !j.perfil ? `<button class="aviso-perfil" id="iPerfil"><b>✍️ Completa tu perfil de Reportero</b><small>Elige tu nombre de usuario y deja tu correo para canjear beneficios y no perder tus puntos.</small></button>`
      : j.perfil ? `<button class="perfil-linea" id="iPerfil">@${esc(j.perfil.usuario)} · ${esc(j.perfil.correo)} ${j.perfil.verificado ? "✔" : j.correoActivo ? "· <u>verificar correo</u>" : ""}<span>Editar</span></button>` : ""}
    <div class="rango-barra"><i style="width:${avance}%"></i></div>
    <p class="rango-falta">${sig ? `<b>${j.puntos}</b> puntos · te faltan <b>${sig.puntos - j.puntos}</b> para <b>${sig.ic} ${sig.rango}</b>` : `<b>${j.puntos}</b> puntos · llegaste al rango más alto`}</p>
    <div class="cifras cifras-4">
      <div><b>${j.aprobados}</b>reportes publicados</div>
      <div><b>${j.resueltos}</b>se resolvieron</div>
      <div><b>${j.validaciones}</b>validaciones en sitio</div>
      <div><b>${j.en_revision}</b>en revisión</div>
      ${j.invitados ? `<div><b>${j.invitados}</b>vecinos invitados</div>` : ""}
    </div>
    <h3 class="sub">Cómo se suman puntos</h3>
    <ul class="reglas">
      <li><b>+${PUNTOS.aprobado}</b> por cada reporte que se aprueba y se publica</li>
      <li><b>+${PUNTOS.validacion}</b> por confirmar «sigue ahí» o «ya se resolvió» estando cerca (a menos de ${RADIO_VALIDAR} m) de un reporte de otra persona</li>
      <li><b>+${PUNTOS.resuelto}</b> cuando un problema que reportaste se resuelve</li>
      <li><b>+${PUNTOS.invitacion}</b> por cada vecino que invitas, cuando publica su primer reporte</li>
    </ul>
    <p class="nota">Cuentan los reportes aprobados, no los enviados: lo que vale es la calidad. Todo es anónimo; no pedimos nombre ni correo. Guarda tu código de respaldo para no perder tus puntos si cambias de teléfono. Hay un límite de validaciones por día.</p>
    <button class="btn-primario btn-compartir" id="iCompartir">Compartir mi logro</button>
    <div class="rangos">${RANGOS.map((x, k) => { const a = aliadoDe(x.rango)[0];
      return `<div class="${k === i ? "on" : k < i ? "hecho" : ""}"><span>${x.ic}</span><b>${x.rango}</b><small>${x.puntos} pts</small>${a ? `<em class="apoyo">Con el apoyo de ${esc(a.nombre)}</em>` : ""}</div>`; }).join("")}</div>
    <div class="menu-lista">
      <button id="iRespaldo">🔐 Guarda tus puntos <small>Face ID, huella o código de respaldo para usarlos en otro teléfono</small></button>
      <button id="iInvitar">🤝 Invita a un vecino <small>+${PUNTOS.invitacion} pts cuando publique su primer reporte</small></button>
      <button id="iBeneficios">🎁 Beneficios por rango</button>
      <button id="iComunidad">🏆 Retos del mes y municipalidades</button>
    </div>
    ${API ? "" : `<p class="nota">Esta copia no está conectada al servidor: abre somosciudad.app para sumar puntos.</p>`}`;
  $("#toast").hidden = true; $("#velo").hidden = false; m.hidden = false;
  m.querySelector("#iCerrar").onclick = cerrarHoja;
  m.querySelector("#iCompartir").onclick = () => compartirLogro();
  m.querySelector("#iInvitar").onclick = invitar;
  m.querySelector("#iRespaldo").onclick = respaldo;
  m.querySelector("#iPerfil")?.addEventListener("click", () => abrirPerfil(abrirImpacto));
  m.querySelector("#iBeneficios").onclick = abrirBeneficios;
  m.querySelector("#iComunidad").onclick = abrirComunidad;
  traerImpacto().then(() => { if (!m.hidden && m.querySelector("#iCerrar") && impactoDatos && impactoDatos.puntos !== j.puntos) abrirImpacto(); });
}
/* ---------- Tarjeta para compartir el logro (se dibuja en el teléfono; sin mapa ni ubicación) ---------- */
const cargarImg = src => new Promise((ok, mal) => { const i = new Image(); i.onload = () => ok(i); i.onerror = mal; i.src = src; });
async function dibujarTarjeta(formato, motivo) {
  const j = impactoDatos || { puntos: 0, aprobados: 0, resueltos: 0, validaciones: 0 };
  const r = RANGOS[rangoDe(j.puntos)];
  const W = 1080, H = formato === "historia" ? 1920 : 1350;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  await Promise.all(["700", "500", "400"].map(p => document.fonts.load(`${p} 40px Outfit`).catch(() => {})));
  // Fondo: carbón + foto de la ciudad en blanco y negro + velo, como la arte para compartir
  g.fillStyle = "#0B1F3B"; g.fillRect(0, 0, W, H);
  try {
    const foto = await cargarImg(`fondos/ciudad-${1 + Math.floor(Math.random() * 7)}.jpg`);
    const k = Math.max(W / foto.width, H / foto.height), fw = foto.width * k, fh = foto.height * k;
    g.filter = "grayscale(1)"; g.drawImage(foto, (W - fw) / 2, (H - fh) / 2, fw, fh); g.filter = "none";
  } catch { }
  const v = g.createLinearGradient(0, 0, 0, H);
  v.addColorStop(0, "#0B1F3BF0"); v.addColorStop(.45, "#0B1F3BB8"); v.addColorStop(1, "#0B1F3BF5");
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  const M = 90, centro = W / 2, hist = formato === "historia", k = hist ? 1 : 0.8;   // la publicación es más baja: todo un poco más compacto
  const F = (peso, px) => `${peso} ${Math.round(px * k)}px Outfit, system-ui, sans-serif`;
  let y = hist ? 210 : 80;
  // Logo
  try { const logo = await cargarImg("marca/logo-oscuro.png"); const lw = 560 * k, lh = lw * logo.height / logo.width; g.drawImage(logo, centro - lw / 2, y, lw, lh); y += lh; } catch { }
  y += hist ? 170 : 60;
  g.textAlign = "center"; g.textBaseline = "alphabetic";
  // Insignia del rango
  const rad = 130 * k;
  g.beginPath(); g.arc(centro, y + rad, rad, 0, Math.PI * 2); g.fillStyle = "#FF7A00"; g.fill();
  g.font = F(400, 140); g.fillStyle = "#fff"; g.fillText(r.ic, centro, y + rad + 50 * k);
  y += rad * 2 + 80 * k;
  g.font = F(500, 44); g.fillStyle = "#C9D3E0"; g.fillText("Soy", centro, y);
  y += 104 * k; g.font = F(700, 104); g.fillStyle = "#FF7A00"; g.fillText(r.rango, centro, y);
  y += 60 * k; g.font = F(500, 40); g.fillStyle = "#C9D3E0"; g.fillText(j.perfil ? `@${j.perfil.usuario} en SOMOS CIUDAD™` : "en SOMOS CIUDAD™", centro, y);
  const apoyo = aliadoDe(r.rango)[0];
  if (apoyo) { y += 46 * k; g.font = F(400, 30); g.fillStyle = "#C9D3E0"; g.fillText(`Insignia con el apoyo de ${apoyo.nombre}`, centro, y); }
  // Frase del logro
  y += hist ? 150 : 90;
  const frase = motivo === "resuelto" ? "Se resolvió un problema que reporté en mi ciudad"
    : j.aprobados > 0 ? `Ayudé a mapear ${j.aprobados} ${j.aprobados === 1 ? "problema" : "problemas"} en mi ciudad`
    : "Me uní a mapear mi ciudad";
  g.font = F(700, 62); g.fillStyle = "#F4EFE6";
  for (const linea of partir(g, frase, W - M * 2)) { g.fillText(linea, centro, y); y += 76 * k; }
  // Cifras
  y += 30 * k;
  const cifras = [[j.aprobados, "reportes"], [j.resueltos, "resueltos"], [j.validaciones, "validaciones"]];
  const cw = (W - M * 2) / 3;
  cifras.forEach(([n, t], i) => {
    const x = M + cw * i + cw / 2;
    g.font = F(700, 76); g.fillStyle = "#FFD400"; g.fillText(String(n ?? 0), x, y + 60 * k);
    g.font = F(500, 32); g.fillStyle = "#C9D3E0"; g.fillText(t, x, y + 108 * k);
  });
  y += 108 * k;
  // Cierre: slogan, lema y dirección (pegado abajo, pero nunca encima de las cifras)
  const bh = 96 * k, alto = 66 * k + 44 * k + bh + 50 * k;
  const pie = Math.max(y + (hist ? 120 : 80), H - (hist ? 210 : 70) - alto);
  g.font = F(700, 50); g.fillStyle = "#F4EFE6"; g.fillText("La Ciudad se Construye entre Todos", centro, pie);
  g.font = F(700, 38); g.fillStyle = "#FF7A00"; g.fillText("OBSERVA. REPORTA. TRANSFORMA.", centro, pie + 66 * k);
  const bw = 560 * k, by = pie + 110 * k;
  g.fillStyle = "#FF7A00"; redondo(g, centro - bw / 2, by, bw, bh, bh / 2); g.fill();
  g.font = F(700, 48); g.fillStyle = "#fff"; g.fillText("somosciudad.app", centro, by + 64 * k);
  return new Promise(ok => cv.toBlob(ok, "image/png"));
}
function partir(g, texto, ancho) {
  const out = []; let linea = "";
  for (const p of texto.split(" ")) { const t = linea ? linea + " " + p : p; if (g.measureText(t).width > ancho && linea) { out.push(linea); linea = p; } else linea = t; }
  if (linea) out.push(linea); return out;
}
function redondo(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

async function compartirLogro(motivo) {
  let formato = "historia", blob = null, url = null;
  const m = modal(`<h2>Comparte tu logro</h2>
    <div class="tarjeta-formatos"><button data-f="historia" class="on">Historia / Estado</button><button data-f="post">Publicación</button></div>
    <div class="tarjeta-vista" id="tVista"><span>Creando tu tarjeta…</span></div>
    <p class="nota">La tarjeta muestra tu rango y tus cifras, nunca dónde reportaste.</p>
    <div class="acciones"><button class="btn-primario" id="tCompartir">Compartir</button>
    <button class="btn-sec" id="tBajar">Descargar imagen</button><button class="btn-sec" id="tCerrar">Cerrar</button></div>`);
  const pintar = async () => {
    m.querySelector("#tVista").innerHTML = "<span>Creando tu tarjeta…</span>";
    blob = await dibujarTarjeta(formato, motivo); if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(blob);
    m.querySelector("#tVista").innerHTML = `<img src="${url}" alt="Tarjeta para compartir con tu rango">`;
  };
  m.querySelector(".tarjeta-formatos").onclick = ev => {
    const b = ev.target.closest("[data-f]"); if (!b || b.dataset.f === formato) return;
    formato = b.dataset.f; m.querySelectorAll("[data-f]").forEach(x => x.classList.toggle("on", x === b)); pintar();
  };
  const nombre = () => `somos-ciudad-${formato}.png`;
  const texto = "Estoy ayudando a mejorar mi ciudad con SOMOS CIUDAD. Únete: https://somosciudad.app";
  const bajar = () => { const a = document.createElement("a"); a.href = url; a.download = nombre(); document.body.appendChild(a); a.click(); a.remove(); };
  m.querySelector("#tBajar").onclick = () => blob && bajar();
  m.querySelector("#tCerrar").onclick = () => { cerrarModal(); if (url) URL.revokeObjectURL(url); };
  m.querySelector("#tCompartir").onclick = async () => {
    if (!blob) return;
    const archivo = new File([blob], nombre(), { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
      try { await navigator.share({ files: [archivo], text: texto }); } catch { /* canceló */ }
    } else { bajar(); toast("Imagen descargada: súbela a WhatsApp o Instagram"); }
  };
  pintar();
}

/* ---------- Invitar ---------- */
async function invitar() {
  if (!API) return toast("Abre somosciudad.app para invitar");
  try {
    const j = await (await fetch(`${API}/codigo?participante=${encodeURIComponent(participante)}`)).json();
    const url = `https://somosciudad.app/?i=${j.codigo}`;
    const texto = "Te invito a SOMOS CIUDAD: reporta baches, banquetas, transporte y parques en tres toques. La Ciudad se Construye entre Todos.";
    if (navigator.share) { try { await navigator.share({ title: "SOMOS CIUDAD", text: texto, url }); return; } catch { return; } }
    await navigator.clipboard?.writeText(`${texto} ${url}`).catch(() => {});
    toast(`Enlace copiado: ${url}`, null, null, 7000);
  } catch { toast("Sin conexión: intenta de nuevo con señal"); }
}

/* ---------- Beneficios de aliados y credencial de rango ---------- */
function abrirBeneficios() {
  const i = rangoDe(impactoDatos?.puntos || 0), al = C.aliados || [];
  const m = $("#menu");
  m.innerHTML = `
    <div class="hoja-cabeza"><button class="btn-atras" id="bAtras">‹</button><h2>Beneficios</h2><button class="btn-cerrar" id="bCerrar">×</button></div>
    <p class="nota" style="text-align:left">Cada rango desbloquea beneficios en la app y con comercios aliados que premian a quienes cuidan la ciudad. Para canjearlo, muestra tu credencial de rango en caja: es anónima y dura 10 minutos.</p>
    ${RANGOS.map((x, k) => { const lista = al.filter(a => a.rango === x.rango);
      return `<div class="beneficio ${k <= i ? "abierto" : ""}"><span class="b-ic">${x.ic}</span><div><b>${x.rango}</b> <small>${x.puntos} pts</small>
        <ul class="usos">${x.usos.map(u => `<li>${esc(u)}</li>`).join("")}</ul>
        ${lista.length ? lista.map(a => `<p><b>${esc(a.beneficio)}</b><br><small>Con el apoyo de ${a.web ? `<a href="${esc(a.web)}" target="_blank" rel="noopener">${esc(a.nombre)}</a>` : esc(a.nombre)}${a.zona ? ` · ${esc(a.zona)}` : ""}</small></p>`).join("")
          : `<p class="proximo">Próximamente: buscando aliado para esta insignia</p>`}</div></div>`; }).join("")}
    <div class="acciones" style="display:grid;gap:8px;margin:14px 0">
      <button class="btn-primario" id="bCredencial">Mostrar mi credencial de rango</button>
      <a class="btn-sec" style="text-align:center;text-decoration:none;color:inherit" href="mailto:info@syntropy.earth?subject=Quiero%20ser%20aliado%20de%20SOMOS%20CIUDAD">¿Tienes un comercio? Hazte aliado</a>
    </div>
    <p class="nota">¿Eres comercio aliado? Verifica credenciales en <a href="verificar.html">somosciudad.app/verificar.html</a>.</p>`;
  $("#toast").hidden = true; $("#velo").hidden = false; m.hidden = false;
  m.querySelector("#bCerrar").onclick = cerrarHoja;
  m.querySelector("#bAtras").onclick = abrirImpacto;
  m.querySelector("#bCredencial").onclick = credencial;
}
/* ---------- Perfil desde Reportero: nombre de usuario (público) y correo (privado) ---------- */
function abrirPerfil(despues) {
  const pf = impactoDatos?.perfil;
  const m = modal(`<div class="grande">📣</div><h2>${pf ? "Tu perfil" : "Completa tu perfil de Reportero"}</h2>
    <p>${pf ? "Puedes cambiar tu nombre de usuario o tu correo." : "Desde Reportero tus aportes llevan tu nombre de usuario y te pedimos un correo para canjear beneficios y avisarte de tus reportes."}</p>
    <label class="campo-perfil"><span>Nombre de usuario (público)</span>
      <div class="cel-campo"><span>@</span><input id="pUsuario" maxlength="20" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="vecina_z1" value="${esc(pf?.usuario || "")}"></div></label>
    <label class="campo-perfil"><span>Correo (privado, nunca se publica)</span>
      <input id="pCorreo" type="email" inputmode="email" autocomplete="email" placeholder="${pf ? esc(pf.correo) : "tu@correo.com"}"></label>
    ${pf ? `<small class="nota">Deja el correo vacío para conservar el actual.</small>` : ""}
    <label class="acepto-perfil"><input type="checkbox" id="pAcepto" ${pf ? "checked" : ""}><span>Acepto que SOMOS CIUDAD guarde mi correo para avisarme de mis reportes y beneficios, según el <a href="aviso.html" target="_blank">aviso legal</a>.</span></label>
    <div class="acciones"><button class="btn-primario" id="pGuardar">Guardar perfil</button><button class="btn-sec" id="pLuego">Ahora no</button></div>`);
  m.querySelector("#pLuego").onclick = cerrarModal;
  m.querySelector("#pGuardar").onclick = async ev => {
    const usuario = m.querySelector("#pUsuario").value.trim().replace(/^@/, "");
    let correo = m.querySelector("#pCorreo").value.trim();
    if (!/^[A-Za-z0-9_.]{3,20}$/.test(usuario)) return toast("Usa de 3 a 20 letras, números, punto o guion bajo");
    if (!correo && !pf) return toast("Escribe tu correo");
    if (!m.querySelector("#pAcepto").checked) return toast("Marca la casilla para guardar tu correo");
    ev.target.disabled = true;
    const j = await apiPost("perfil", { participante, usuario, correo: correo || null, conservar: !correo });
    ev.target.disabled = false;
    if (!j.ok) return toast(j.error || "No se pudo guardar");
    impactoDatos = { ...(impactoDatos || {}), perfil: j.perfil }; localStorage.setItem("sc_impacto", JSON.stringify(impactoDatos));
    cerrarModal(); toast(`✔ Perfil guardado: @${j.perfil.usuario}`);
    if (impactoDatos.correoActivo && j.cambioCorreo) return verificarCorreoUI(despues);
    if (despues) despues();
  };
}
function verificarCorreoUI(despues) {
  const m = modal(`<div class="grande">✉️</div><h2>Verifica tu correo</h2>
    <p>Te enviamos un código de 6 dígitos a ${esc(impactoDatos?.perfil?.correo || "tu correo")}.</p>
    <input id="cCodigo" class="cel-codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="Código">
    <div class="acciones"><button class="btn-primario" id="cOk">Verificar</button><button class="btn-link" id="cOtro">Reenviar código</button><button class="btn-sec" id="cLuego">Luego</button></div>`);
  const enviar = async () => { const j = await apiPost("perfil/codigo", { participante }); toast(j.ok ? "Revisa tu correo" : (j.error || "No se pudo enviar")); };
  enviar();
  m.querySelector("#cOtro").onclick = enviar;
  m.querySelector("#cLuego").onclick = () => { cerrarModal(); if (despues) despues(); };
  m.querySelector("#cOk").onclick = async () => {
    const j = await apiPost("perfil/verificar", { participante, codigo: m.querySelector("#cCodigo").value.replace(/\D/g, "") });
    if (!j.ok) return toast(j.error || "El código no coincide");
    if (impactoDatos?.perfil) { impactoDatos.perfil.verificado = true; localStorage.setItem("sc_impacto", JSON.stringify(impactoDatos)); }
    cerrarModal(); toast("✔ Correo verificado"); if (despues) despues();
  };
}

/* ---------- Llave de acceso (passkey): Face ID o huella del propio teléfono ----------
   La biometría nunca sale del teléfono; el servidor solo guarda la clave pública. La llave se sincroniza con
   iCloud / Google, así que en un teléfono nuevo se recupera la cuenta con la misma cara o huella. */
const b64u = {
  de: s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0)),
  a: b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
};
const hayLlaves = () => !!(window.PublicKeyCredential && navigator.credentials?.create);
const apiPost = async (ruta, datos) => { try { return await (await fetch(`${API}/${ruta}`, { method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify(datos) })).json(); } catch { return { ok: false, error: "Sin conexión" }; } };
async function llaveCrear() {
  const o = await apiPost("llave/opciones", { participante });
  if (!o.ok) throw new Error(o.error || "Sin conexión");
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: b64u.de(o.reto), rp: o.rp,
    user: { id: b64u.de(o.usuario.id), name: o.usuario.nombre, displayName: o.usuario.nombre },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none", timeout: 120000 } });
  const r = cred.response;
  if (!r.getPublicKey) throw new Error("Tu navegador no permite llaves de acceso todavía");
  const j = await apiPost("llave/registrar", { participante, id: b64u.a(cred.rawId), clientDataJSON: b64u.a(r.clientDataJSON),
    clave: b64u.a(r.getPublicKey()), alg: r.getPublicKeyAlgorithm() });
  if (!j.ok) throw new Error(j.error || "No se pudo guardar la llave");
  if (impactoDatos) { impactoDatos.llave = true; localStorage.setItem("sc_impacto", JSON.stringify(impactoDatos)); }
  return j.sesion;
}
async function llaveEntrar() {
  const o = await apiPost("llave/reto", {});
  if (!o.ok) throw new Error(o.error || "Sin conexión");
  const cred = await navigator.credentials.get({ publicKey: { challenge: b64u.de(o.reto), rpId: o.rpId, userVerification: "required", timeout: 120000 } });
  const r = cred.response;
  const j = await apiPost("llave/entrar", { id: b64u.a(cred.rawId), clientDataJSON: b64u.a(r.clientDataJSON),
    authenticatorData: b64u.a(r.authenticatorData), signature: b64u.a(r.signature) });
  if (!j.ok) throw new Error(j.error || "No se pudo confirmar");
  return j;
}
function cambiarCuenta(id, aviso) {
  localStorage.setItem("sc_participante_anterior", participante); localStorage.setItem("sc_participante", id);
  ["sc_impacto", "sc_invitado_ok"].forEach(k => localStorage.removeItem(k));
  toast(aviso); setTimeout(() => location.reload(), 1200);
}
const errLlave = e => e?.name === "NotAllowedError" ? "Se canceló la confirmación" : (e?.message || "No se pudo usar la llave");
/* Confirma la identidad con Face ID / huella y devuelve una sesión de 10 minutos (crea la llave la primera vez). */
function confirmarConLlave(texto) {
  return new Promise(ok => {
    if (!hayLlaves()) { toast("Este navegador no permite Face ID ni huella. Actualiza tu teléfono o usa Chrome o Safari"); return ok(null); }
    const nueva = !impactoDatos?.llave;
    const m = modal(`<div class="grande">🔐</div><h2>${nueva ? "Protege tus puntos con Face ID" : "Confirma que eres tú"}</h2>
      <p>${esc(texto)}</p>
      <p class="nota" style="text-align:left">Tu cara o tu huella nunca salen del teléfono: SOMOS CIUDAD solo recibe una firma digital. ${nueva ? "La llave se guarda en tu cuenta de iCloud o Google: si cambias de teléfono, recuperas tus puntos con la misma cara o huella." : ""}</p>
      <div class="acciones"><button class="btn-primario" id="lSi">${nueva ? "Activar Face ID o huella" : "Confirmar con Face ID o huella"}</button>
      <button class="btn-sec" id="lNo">Ahora no</button></div>`);
    m.querySelector("#lNo").onclick = () => { cerrarModal(); ok(null); };
    m.querySelector("#lSi").onclick = async ev => {
      ev.target.disabled = true;
      try {
        if (nueva) { const sesion = await llaveCrear(); cerrarModal(); toast("✔ Face ID / huella activados"); return ok(sesion); }
        const j = await llaveEntrar(); cerrarModal();
        if (j.participante !== participante) { cambiarCuenta(j.participante, "Esa llave es de otra cuenta tuya: cambiando…"); return ok(null); }
        ok(j.sesion);
      } catch (e) { ev.target.disabled = false; toast(errLlave(e)); }
    };
  });
}

/* ---------- Verificación de celular por SMS (solo para canjear beneficios y recuperar la cuenta) ---------- */
function verificarCelular(siguiente, texto) {
  let tel = "";
  const post = async (ruta, datos) => { try { return await (await fetch(`${API}/celular/${ruta}`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ participante, ...datos }) })).json(); } catch { return { ok: false, error: "Sin conexión" }; } };
  const m = modal(`<h2>📱 Verifica tu celular</h2>
    <p>${esc(texto)}</p>
    <div class="cel-paso" id="vPaso1">
      <label class="cel-campo"><span>+502</span><input id="vTel" inputmode="numeric" autocomplete="tel-national" maxlength="9" placeholder="5555 1234"></label>
      <button class="btn-primario" id="vEnviar">Enviarme un código por SMS</button>
    </div>
    <div class="cel-paso" id="vPaso2" hidden>
      <input id="vCodigo" class="cel-codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="Código">
      <button class="btn-primario" id="vVerificar">Verificar</button>
      <button class="btn-link" id="vOtro">Cambiar número o reenviar</button>
    </div>
    <div class="acciones"><button class="btn-sec" id="vCerrar">Cancelar</button></div>`);
  m.querySelector("#vCerrar").onclick = cerrarModal;
  m.querySelector("#vOtro").onclick = () => { m.querySelector("#vPaso2").hidden = true; m.querySelector("#vPaso1").hidden = false; };
  m.querySelector("#vEnviar").onclick = async ev => {
    tel = m.querySelector("#vTel").value.replace(/\D/g, "");
    if (!/^[2-7]\d{7}$/.test(tel)) return toast("Escribe tu celular de 8 dígitos");
    ev.target.disabled = true; const j = await post("enviar", { telefono: tel }); ev.target.disabled = false;
    if (!j.ok) return toast(j.error || "No se pudo enviar el SMS");
    m.querySelector("#vPaso1").hidden = true; m.querySelector("#vPaso2").hidden = false; m.querySelector("#vCodigo").focus();
    toast("Te enviamos un código por SMS");
  };
  m.querySelector("#vVerificar").onclick = async ev => {
    const codigo = m.querySelector("#vCodigo").value.replace(/\D/g, "");
    if (codigo.length < 4) return toast("Escribe el código que te llegó");
    ev.target.disabled = true; const j = await post("verificar", { telefono: tel, codigo }); ev.target.disabled = false;
    if (!j.ok) return toast(j.error || "El código no coincide");
    if (j.recuperar) {   // ese número ya tenía cuenta: este teléfono pasa a usarla
      localStorage.setItem("sc_participante_anterior", participante); localStorage.setItem("sc_participante", j.recuperar);
      ["sc_impacto", "sc_invitado_ok"].forEach(k => localStorage.removeItem(k));
      toast("Ese número ya tenía cuenta: recuperando tus puntos…"); return setTimeout(() => location.reload(), 1200);
    }
    if (impactoDatos) { impactoDatos.celular = true; localStorage.setItem("sc_impacto", JSON.stringify(impactoDatos)); }
    cerrarModal(); toast("✔ Celular verificado"); if (siguiente) siguiente();
  };
}

/* ---------- Código de respaldo: el identificador anónimo, para recuperar puntos en otro teléfono ---------- */
const formatoCodigo = id => "SC-" + id.replace(/-/g, "").toUpperCase().match(/.{1,4}/g).join("-");
const leerCodigo = t => {
  const limpio = String(t || "").trim().replace(/^SC-?/i, "").replace(/[\s-]/g, "").toLowerCase();
  if (/^[0-9a-f]{32}$/.test(limpio)) return limpio.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return /^[0-9a-z]{6,64}$/.test(limpio) ? limpio : null;
};
function respaldo() {
  const codigo = formatoCodigo(participante);
  const m = modal(`<h2>🔑 Tu código de respaldo</h2>
    <p>Con este código recuperas tus puntos y tu rango en otro teléfono o navegador. Guárdalo en tus notas o tómale captura. <b>No lo compartas</b>: quien lo tenga puede usar tus puntos.</p>
    <div class="codigo-respaldo" id="rCodigo">${esc(codigo)}</div>
    <div class="acciones">
      <button class="btn-primario" id="rCopiar">Copiar código</button>
      <details class="recuperar"><summary>Tengo un código de otro teléfono</summary>
        <input id="rEntrada" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="SC-XXXX-XXXX-…">
        <button class="btn-sec" id="rUsar">Recuperar mis puntos</button>
        <small>Este teléfono pasará a usar ese código. Los reportes guardados aquí se quedan aquí.</small>
      </details>
      ${hayLlaves() && !impactoDatos?.llave ? `<button class="btn-primario" id="rProteger">🔐 Proteger con Face ID o huella</button>` : ""}
      ${hayLlaves() ? `<button class="btn-sec" id="rLlave">🔓 Recuperar mis puntos con Face ID o huella</button>` : ""}
      ${impactoDatos?.verificacion ? `<button class="btn-sec" id="rCelular">📱 ${impactoDatos.celular ? "Tu celular ya está verificado" : "Recuperar o asegurar con mi celular"}</button>` : ""}
      <button class="btn-sec" id="rCerrar">Cerrar</button>
    </div>`);
  m.querySelector("#rCerrar").onclick = cerrarModal;
  m.querySelector("#rProteger")?.addEventListener("click", () => { cerrarModal(); confirmarConLlave("Activa tu llave una vez y tus puntos quedan ligados a tu cara o huella."); });
  m.querySelector("#rLlave")?.addEventListener("click", async () => {
    try {
      const j = await llaveEntrar();
      if (j.participante === participante) return toast("Este teléfono ya está usando tu cuenta");
      cambiarCuenta(j.participante, "Listo: recuperando tus puntos…");
    } catch (e) { toast(errLlave(e)); }
  });
  m.querySelector("#rCelular")?.addEventListener("click", () => { if (impactoDatos.celular) return toast("Si cambias de teléfono, verifica el mismo número y recuperas tus puntos");
    verificarCelular(null, "Verifica tu número una vez. Si cambias de teléfono, verificas el mismo número y recuperas tus puntos. Tu número no se publica; guardamos solo una huella cifrada."); });
  m.querySelector("#rCopiar").onclick = async () => {
    try { await navigator.clipboard.writeText(codigo); toast("Código copiado: guárdalo en un lugar seguro"); }
    catch { const r = document.createRange(); r.selectNodeContents(m.querySelector("#rCodigo")); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Selecciona y copia el código"); }
  };
  m.querySelector("#rUsar").onclick = () => {
    const id = leerCodigo(m.querySelector("#rEntrada").value);
    if (!id) return toast("Ese código no es válido. Revísalo e intenta de nuevo");
    if (id === participante) return toast("Ese ya es el código de este teléfono");
    localStorage.setItem("sc_participante_anterior", participante);
    localStorage.setItem("sc_participante", id);
    ["sc_impacto", "sc_invitado_ok"].forEach(k => localStorage.removeItem(k));
    toast("Listo: recuperando tus puntos…"); setTimeout(() => location.reload(), 900);
  };
}
async function credencial() {
  if (!API || !navigator.onLine) return toast("La credencial necesita conexión");
  if (impactoDatos?.perfilRequerido && !impactoDatos.perfil) return abrirPerfil(credencial);
  const sesion = await confirmarConLlave("Para mostrar tu credencial de beneficios confirmamos que eres el dueño de estos puntos.");
  if (!sesion) return;
  if (impactoDatos?.verificacion && !impactoDatos.celular) return verificarCelular(credencial,
    "Para canjear beneficios con aliados verificamos tu celular una sola vez. Así cada beneficio llega a una persona real. Tu número no se publica ni se comparte; guardamos solo una huella cifrada.");
  let j;
  try { j = await (await fetch(`${API}/credencial`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ participante, sesion }) })).json(); }
  catch { return toast("Sin conexión: intenta de nuevo"); }
  if (!j.ok && /perfil/i.test(j.error || "")) return abrirPerfil(credencial);
  if (!j.ok && /celular/i.test(j.error || "")) { if (impactoDatos) impactoDatos.verificacion = true; return verificarCelular(credencial, "Para canjear beneficios con aliados verificamos tu celular una sola vez."); }
  if (!j.ok) return toast("No se pudo crear la credencial");
  const r = RANGOS.find(x => x.rango === j.rango) || RANGOS[0];
  const m = modal(`<div class="credencial">
      <img src="marca/logo-oscuro.png" alt="SOMOS CIUDAD">
      <div class="cred-ic">${r.ic}</div>
      <div class="cred-rango">${esc(j.rango)}</div>
      <div class="cred-codigo">${esc(j.codigo)}</div>
      <div class="cred-reloj" id="cReloj"></div>
      <small>El comercio la verifica en somosciudad.app/verificar.html</small>
    </div>
    <div class="acciones"><button class="btn-sec" id="cCerrar">Cerrar</button></div>`);
  const fin = Date.parse(j.expira);
  const tic = () => { const s = Math.max(0, Math.round((fin - Date.now()) / 1000)); const e = m.querySelector("#cReloj"); if (!e) return clearInterval(t);
    e.textContent = s ? `${new Date().toLocaleTimeString("es-GT")} · vence en ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "Vencida: genera otra"; };
  const t = setInterval(tic, 1000); tic();
  m.querySelector("#cCerrar").onclick = () => { clearInterval(t); cerrarModal(); };
}

/* ---------- Comunidad: reto del mes, ranking de municipios y municipalidades que responden ---------- */
async function abrirComunidad() {
  const m = $("#menu");
  m.innerHTML = `<div class="hoja-cabeza"><button class="btn-atras" id="cAtras">‹</button><h2>Retos y municipalidades</h2><button class="btn-cerrar" id="cCerrar2">×</button></div><p class="nota">Cargando…</p>`;
  $("#toast").hidden = true; $("#velo").hidden = false; m.hidden = false;
  m.querySelector("#cCerrar2").onclick = cerrarHoja; m.querySelector("#cAtras").onclick = abrirImpacto;
  if (!API || !navigator.onLine) { m.querySelector(".nota").textContent = "Necesitas conexión para ver los retos."; return; }
  try {
    const c = pos || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
    const mun = (await (await fetch(`${API}/municipio?lat=${c.lat}&lon=${c.lon}`)).json()).municipio;
    const [ret, mus] = await Promise.all([
      fetch(`${API}/retos?municipio=${encodeURIComponent(mun?.id || "")}`).then(r => r.json()),
      fetch(`${API}/municipalidades`).then(r => r.json())]);
    if (m.hidden) return;
    const r = ret.reto, ins = Object.fromEntries((mus.insignias || []).map(x => [x.id, x]));
    const pct = r ? Math.min(100, Math.round(r.reportes / r.meta * 100)) : 0;
    m.innerHTML = `
      <div class="hoja-cabeza"><button class="btn-atras" id="cAtras">‹</button><h2>Retos y municipalidades</h2><button class="btn-cerrar" id="cCerrar2">×</button></div>
      <h3 class="sub">Reto de ${esc(ret.mes)}${r ? ` · ${esc(r.nombre)}` : ""}</h3>
      ${r ? `<div class="reto"><b>${r.reportes} de ${r.meta}</b> reportes publicados este mes${r.puesto ? ` · puesto ${r.puesto}` : ""}
        <div class="rango-barra"><i style="width:${pct}%"></i></div>
        <small>Meta colectiva: entre todos los vecinos de ${esc(r.nombre)}, ${esc(r.departamento)}.</small></div>`
        : `<p class="nota" style="text-align:left">Activa tu ubicación para ver el reto de tu municipio.</p>`}
      <h3 class="sub">Municipios más activos del mes</h3>
      ${ret.ranking.length ? `<ol class="ranking">${ret.ranking.map(x => `<li class="${x.id === r?.id ? "yo" : ""}"><span>${esc(x.nombre)} <small>${esc(x.departamento)}</small></span><b>${x.reportes}</b></li>`).join("")}</ol>`
        : `<p class="nota" style="text-align:left">Todavía no hay reportes este mes. ¡Sé el primero!</p>`}
      <h3 class="sub">Municipalidades que responden</h3>
      <p class="nota" style="text-align:left">Ganan puntos cuando la ciudadanía valida que un problema se resolvió: ${mus.reglas.map(x => `+${x.puntos} si fue en ${x.dias} días o menos`).join(", ")}. Después, 0.</p>
      ${mus.municipalidades.length ? `<ol class="ranking muni">${mus.municipalidades.slice(0, 15).map(x => `<li>
          <span>${esc(x.nombre)} <small>${esc(x.departamento)} · ${x.atendidos} de ${x.problemas} atendidos${x.dias_mediana != null ? ` · ${x.dias_mediana} días (mediana)` : ""}</small>
          ${x.insignias.length ? `<small class="ins">${x.insignias.map(k => `${ins[k]?.ic} ${esc(ins[k]?.txt)}`).join(" · ")}</small>` : ""}</span><b>${x.puntos}</b></li>`).join("")}</ol>`
        : `<p class="nota" style="text-align:left">Aún no hay problemas resueltos.</p>`}
      <h3 class="sub">Insignias municipales</h3>
      <ul class="reglas">${(mus.insignias || []).map(x => `<li>${x.ic} <b>${esc(x.txt)}</b>: ${esc(x.regla)}</li>`).join("")}</ul>`;
    m.querySelector("#cCerrar2").onclick = cerrarHoja; m.querySelector("#cAtras").onclick = abrirImpacto;
  } catch { if (!m.hidden) m.querySelector(".nota") && (m.querySelector(".nota").textContent = "No se pudo cargar. Intenta de nuevo."); }
}

$("#btnImpacto").onclick = () => { cerrarHoja(); abrirImpacto(); };
pintarRango();

/* ---------- Menú ---------- */
$("#btnMenu").onclick = () => {
  const mios = reportes.filter(r => r.participante === participante).length;
  const prob = reportes.filter(r => r.tipo === "problema" && r.estado === "activo").length;
  const m = $("#menu");
  m.innerHTML = `
    <div class="hoja-cabeza"><span style="width:40px"></span><h2>SOMOS CIUDAD</h2><button class="btn-cerrar" id="mCerrar">×</button></div>
    <div class="temas" id="mTemas">${[["auto","Automático"],["claro","Claro"],["oscuro","Oscuro"]].map(([id, t]) =>
      `<button data-tema="${id}" class="${tema === id ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="cifras"><div><b>${reportes.length}</b>reportes</div><div><b>${mios}</b>tuyos</div><div><b>${prob}</b>problemas activos</div></div>
    <div class="menu-lista">
      <button id="mImpacto">🏅 Tu impacto y tu rango de vecino</button>
      <button id="mComunidad">🏆 Retos del mes y municipalidades</button>
      <button id="mBeneficios">🎁 Beneficios por rango</button>
      <label class="interruptor"><input type="checkbox" id="mVerAliados" ${verAliados ? "checked" : ""}> Mostrar comercios aliados en el mapa</label>
      <label class="interruptor"><input type="checkbox" id="mVerLimites" ${verLimites ? "checked" : ""}> Mostrar municipios y zonas</label>
      <button id="mAviso">Cómo reportar y regla de seguridad</button>
      <a href="aviso.html">Aviso legal y términos de uso</a>
      <details class="mas-opciones"><summary>Más opciones: descargar datos, ejemplos, borrar</summary>
        <div class="menu-lista">
          <button id="mExportar">Descargar reportes (GeoJSON)</button>
          <button id="mExportarFotos">Descargar reportes con fotos (GeoJSON)</button>
          <button id="mDemo">Cargar 13 reportes de ejemplo cerca de mí</button>
          <button class="peligro" id="mBorrar">Borrar todos los reportes de este teléfono</button>
        </div>
      </details>
    </div>
    <p class="nota">SOMOS CIUDAD™ es una marca de Syntropy, S.A. Prototipo v${C.version}. ${API ? "Conectado al servidor. Tus reportes se publican para todos después de revisarse." : "Versión sin servidor: los reportes se guardan solo en este teléfono."}<br>
    Plataforma de uso libre. La información la aportan los usuarios y puede tener errores u omisiones.<br>Íconos: Maki y Temaki (CC0). Mapa © OpenStreetMap.</p>`;
  $("#toast").hidden = true; $("#velo").hidden = false; m.hidden = false;
  m.querySelector("#mCerrar").onclick = cerrarHoja;
  m.querySelector("#mTemas").onclick = ev => {
    const b = ev.target.closest("[data-tema]"); if (!b) return;
    tema = b.dataset.tema; localStorage.setItem("sc_tema", tema); aplicarTema();
    m.querySelectorAll("#mTemas button").forEach(x => x.classList.toggle("on", x === b));
  };
  m.querySelector("#mExportar").onclick = () => exportar(false);
  m.querySelector("#mExportarFotos").onclick = () => exportar(true);
  m.querySelector("#mAviso").onclick = () => { cerrarHoja(); avisoSeguridad(); };
  m.querySelector("#mImpacto").onclick = () => { cerrarHoja(); abrirImpacto(); };
  m.querySelector("#mComunidad").onclick = () => { cerrarHoja(); abrirComunidad(); };
  m.querySelector("#mBeneficios").onclick = () => { cerrarHoja(); abrirBeneficios(); };
  m.querySelector("#mVerLimites").onchange = ev => { verLimites = ev.target.checked; localStorage.setItem("sc_ver_limites", verLimites ? "si" : "no"); pintarLimites(); };
  m.querySelector("#mVerAliados").onchange = ev => { verAliados = ev.target.checked; localStorage.setItem("sc_ver_aliados", verAliados ? "si" : "no"); pintarAliados(); };
  m.querySelector("#mDemo").onclick = async () => { await cargarDemo(); cerrarHoja(); };
  m.querySelector("#mBorrar").onclick = () => {
    const c = modal(`<h2>¿Borrar todo?</h2><p>Se borran los ${reportes.length} reportes guardados en este teléfono. No se puede deshacer.</p>
      <div class="acciones"><button class="btn-primario" style="background:#e03131" id="bSi">Borrar todo</button><button class="btn-sec" id="bNo">Cancelar</button></div>`);
    c.querySelector("#bSi").onclick = async () => { await db.vaciar(); cerrarModal(); cerrarHoja(); await recargar(); toast("Listo, se borró todo"); };
    c.querySelector("#bNo").onclick = cerrarModal;
  };
};

const aBase64 = blob => new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
async function exportar(conFotos) {
  const features = [];
  for (const r of reportes) {
    const { foto, misVotos: _v, remoto, aprobado, lat, lon, ...p } = r;
    const c = catPorId[r.categoria];
    p.categoria_txt = c.txt; p.eje_txt = ejePorId[r.eje].nombre; p.osm = c.osm; p.tiene_foto = !!foto;
    if (conFotos && foto) p.foto = await aBase64(foto);
    p.tiene_foto = !!(foto || r.foto_url);
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: [+lon.toFixed(7), +lat.toFixed(7)] }, properties: p });
  }
  const blob = new Blob([JSON.stringify({ type: "FeatureCollection", features }, null, conFotos ? 0 : 1)], { type: "application/geo+json" });
  const nombre = `somos-ciudad-${new Date().toISOString().slice(0, 10)}${conFotos ? "-con-fotos" : ""}.geojson`;
  const file = new File([blob], nombre, { type: "application/geo+json" });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: nombre }); return; } catch {} }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
}

/* Datos de ejemplo para ver el mapa lleno (marcados como demo) */
async function cargarDemo() {
  const base = pos || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  const combos = [["vehiculo", "bache", "problema", 3], ["caminar", "banqueta", "problema", 2], ["caminar", "cruce", "funciona"],
    ["transporte", "parada_informal", "problema", 2], ["transporte", "parada", "funciona"], ["verde", "arbol", "funciona"],
    ["verde", "lote", "propuesta"], ["servicios", "luminaria", "problema", 2], ["bici", "peligro_bici", "problema", 3],
    ["servicios", "basura", "problema", 1], ["caminar", "obstaculo", "problema", 2], ["bici", "ciclovia", "propuesta"], ["vehiculo", "semaforo", "problema", 2]];
  const otro = "demo-" + uid();
  for (const [eje, cat, tipo, g] of combos) {
    const ang = Math.random() * 2 * Math.PI, d = 30 + Math.random() * 350;
    await db.guardar({ id: uid(), creado: new Date(Date.now() - Math.random() * 6e8).toISOString(), participante: otro, version: C.version,
      lat: base.lat + d * Math.cos(ang) / 111320, lon: base.lon + d * Math.sin(ang) / (111320 * Math.cos(base.lat * Math.PI / 180)),
      precision: 8, ubicacion: "gps", eje, categoria: cat, tipo, gravedad: g || null, afecta: [], comentario: "Ejemplo inventado",
      foto: null, estado: "activo", sigue: Math.floor(Math.random() * 4), resuelto: 0, ultimaConfirmacion: null, misVotos: {}, sync: "demo", demo: true });
  }
  await recargar(); toast("Se cargaron 13 ejemplos (dicen «Ejemplo inventado»)");
}

/* ---------- Arranque ---------- */
estadoRed(); recargar().then(sincronizar);
setInterval(() => navigator.onLine && sincronizar(), 120000);
// El logo de la bienvenida mide lo mismo que la frase del slogan (su línea más ancha).
function logoAlAnchoDelSlogan() {
  const s = document.querySelector(".bv-slogan"); if (!s || !s.offsetParent) return;
  const r = document.createRange(); r.selectNodeContents(s);
  const ancho = Math.max(...[...r.getClientRects()].map(x => x.width), 0);
  if (ancho > 0) document.querySelectorAll(".bv-logo").forEach(i => { i.style.width = Math.round(ancho) + "px"; });
}
// Fondo de la bienvenida: presentación de fotos de la ciudad (se descargan una a una, solo mientras está abierta)
function fondoBienvenida() {
  const caja = $("#bvFondo"); if (!caja) return;
  const fotos = [1, 2, 3, 4, 5, 6, 7].map(n => `fondos/ciudad-${n}.jpg`);
  const ahorro = navigator.connection && (navigator.connection.saveData || /2g/.test(navigator.connection.effectiveType || ""));
  let k = 0, capa = null;
  const mostrar = () => {
    if ($("#bienvenida").hidden) return;
    const url = fotos[k % fotos.length], img = new Image();
    img.onload = () => {
      const nueva = document.createElement("i"); nueva.style.backgroundImage = `url("${url}")`; caja.appendChild(nueva);
      void nueva.offsetWidth; nueva.classList.add("on");
      const vieja = capa; capa = nueva; if (vieja) setTimeout(() => vieja.remove(), 2800);
      k++; if (!ahorro) setTimeout(mostrar, 6000);
    };
    img.src = url;
  };
  mostrar();
}
// Primera vez: la bienvenida queda fija hasta que la persona acepta los términos y toca «Iniciar»; luego ve la regla de seguridad.
// Antes, en la primera visita: el video explicativo (se puede saltar; no vuelve a cargarse después).
const VIDEO_INTRO = "1";                // subir si se cambia el video y se quiere mostrar otra vez
function introVideo(listo) {
  const sec = $("#intro"), v = $("#introVideo"), son = $("#introSonido");
  const ahorro = navigator.connection && (navigator.connection.saveData || /2g/.test(navigator.connection.effectiveType || ""));
  if (localStorage.getItem("sc_video") === VIDEO_INTRO || ahorro || !navigator.onLine) return listo();
  const vertical = innerHeight > innerWidth, f = vertical ? "9x16" : "16x9";
  let fin = false;
  const terminar = () => {
    if (fin) return; fin = true;
    localStorage.setItem("sc_video", VIDEO_INTRO);
    v.pause(); listo();                   // la bienvenida aparece debajo mientras el video se desvanece
    sec.classList.add("sale"); setTimeout(() => { sec.hidden = true; v.removeAttribute("src"); v.load(); }, 500);
  };
  sec.hidden = false;
  v.poster = `video/portada-${f}.jpg`; v.src = `video/explicativo-${f}.mp4`; v.preload = "auto";
  v.onended = terminar; v.onerror = terminar; $("#introSaltar").onclick = terminar;
  // Los navegadores solo dejan arrancar solo en silencio: se ofrece activar la voz (y vuelve al inicio para no perder el relato)
  const conSonido = () => { son.hidden = true; v.muted = false; v.currentTime = 0; v.play().catch(() => {}); };
  son.onclick = conSonido; v.onclick = () => { if (v.muted) conSonido(); };
  v.muted = false;
  v.play().then(() => { son.hidden = true; }).catch(() => { v.muted = true; son.hidden = false; v.play().catch(() => { son.textContent = "▶ Ver video"; }); });
  setTimeout(() => { if (!fin && v.readyState < 2) terminar(); }, 15000);   // sin señal suficiente: no se queda trabado
}
if (localStorage.getItem("sc_aviso") !== AVISO_VERSION) {
  const bv = $("#bienvenida"), chk = $("#bvAcepto"), btn = $("#bvEntrar");
  bv.hidden = false; chk.checked = false;
  introVideo(fondoBienvenida);
  logoAlAnchoDelSlogan(); (document.fonts?.ready || Promise.resolve()).then(logoAlAnchoDelSlogan);
  addEventListener("resize", logoAlAnchoDelSlogan);
  const caja = chk.closest(".bv-acepto");
  chk.onchange = () => caja.classList.remove("falta");
  btn.onclick = () => {
    // Sin aceptar no avanza: se resalta la casilla para que la marquen
    if (!chk.checked) { caja.classList.remove("falta"); void caja.offsetWidth; caja.classList.add("falta"); chk.focus(); return; }
    localStorage.setItem("sc_aviso", AVISO_VERSION); localStorage.setItem("sc_aviso_fecha", new Date().toISOString());
    bv.classList.add("sale"); setTimeout(() => { bv.hidden = true; avisoSeguridad(); }, 500);
  };
}
if ("serviceWorker" in navigator) {
  // El service worker pide primero a la red, así que la página ya abre con la última versión.
  // No se recarga sola al actualizarse (antes reiniciaba la bienvenida y las fotos de fondo a mitad de carga).
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => reg.update()).catch(() => {});
}
})();
