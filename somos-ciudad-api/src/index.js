// SOMOS CIUDAD · API (Cloudflare Worker + D1 + R2)
// Público:   GET  /api/reportes?bbox=oeste,sur,este,norte   → reportes aprobados
//            POST /api/reportes                              → nuevo reporte (multipart: reporte JSON + foto)
//            POST /api/reportes/:id/confirmar                → {participante, voto: sigue|resuelto}
//            GET  /api/fotos/:id                             → foto, solo si fue aprobada
//            GET  /api/impacto?participante=ID               → rango, puntos y cifras de «Tu impacto»
//            GET  /api/municipio?lat=&lon=                   → municipio de un punto
//            GET  /api/retos?municipio=ID                    → reto del mes y ranking de municipios
//            GET  /api/municipalidades                       → puntos e insignias de municipalidades (prontitud)
//            GET  /api/codigo?participante=ID                → código para invitar vecinos
//            POST /api/invitado  {participante, codigo}      → registra quién te invitó (una vez)
//            POST /api/celular/enviar {participante, telefono}  → manda código por SMS (Twilio Verify)
//            POST /api/celular/verificar {participante, telefono, codigo} → verifica; si el número ya era de otra cuenta, la recupera
//            POST /api/llave/opciones {participante}        → reto para crear una llave de acceso (Face ID / huella)
//            POST /api/llave/registrar {participante, ...}  → guarda la clave pública; devuelve sesión de 10 min
//            POST /api/llave/reto                           → reto para entrar con la llave
//            POST /api/llave/entrar {...}                   → verifica la firma; devuelve participante y sesión (recupera la cuenta)
//            POST /api/perfil {participante, usuario, correo}  → perfil desde Reportero (correo privado)
//            POST /api/perfil/codigo {participante} · POST /api/perfil/verificar {participante, codigo} → verificación del correo (Resend)
//            POST /api/credencial {participante}             → credencial de rango de 10 min para canjear beneficios
//            GET  /api/credencial/:codigo                    → el comercio verifica la credencial
// Moderación (Authorization: Bearer MOD_KEY):
//            GET  /api/mod/pendientes
//            GET  /api/mod/fotos/:id
//            POST /api/mod/:id   {accion: aprobar | aprobar_sin_foto | rechazar}

import { MUNICIPIOS } from "./municipios.js";

const TIPOS = new Set(["problema", "funciona", "propuesta"]);
const VOTOS = new Set(["sigue", "resuelto"]);
const ID = /^[A-Za-z0-9_-]{6,64}$/;
const SLUG = /^[a-z_]{2,30}$/;
// Guatemala con margen
const BBOX_GT = { sur: 13.4, norte: 18.1, oeste: -92.6, este: -88.0 };
const MAX_FOTO = 4 * 1024 * 1024;

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", ...extra } });
const error = (msg, status = 400) => json({ ok: false, error: msg }, status);

async function hashIp(req) {
  const ip = req.headers.get("cf-connecting-ip") || "0";
  const dia = new Date().toISOString().slice(0, 10); // el hash cambia cada día: no se guarda la IP
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip + "|" + dia + "|somos-ciudad"));
  return [...new Uint8Array(buf)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}

function esModerador(req, env) {
  const h = req.headers.get("authorization") || "";
  return env.MOD_KEY && h === `Bearer ${env.MOD_KEY}`;
}

const SELECT_PUBLICO = `
  SELECT r.id, r.creado, r.lat, r.lon, r.precision_m AS precision, r.ubicacion, r.eje, r.categoria, r.tipo, r.gravedad,
         r.afecta, r.comentario, r.foto_publica, r.participante,
         COALESCE(SUM(c.voto = 'sigue'), 0) AS sigue,
         COALESCE(SUM(c.voto = 'resuelto'), 0) AS resuelto,
         MAX(c.creado) AS ultimaConfirmacion,
         MAX(c.voto = 'resuelto' AND c.participante = r.participante) AS cerrado_por_autor
  FROM reportes r LEFT JOIN confirmaciones c ON c.reporte_id = r.id`;

function aPublico(r) {
  const resuelto = r.cerrado_por_autor === 1 || (r.resuelto >= 2 && r.resuelto > r.sigue);
  return {
    id: r.id, creado: r.creado, lat: r.lat, lon: r.lon, precision: r.precision, ubicacion: r.ubicacion,
    eje: r.eje, categoria: r.categoria, tipo: r.tipo, gravedad: r.gravedad,
    afecta: safeJson(r.afecta, []), comentario: r.comentario || "",
    foto_url: r.foto_publica ? `/api/fotos/${r.id}` : null,
    sigue: r.sigue, resuelto: r.resuelto, ultimaConfirmacion: r.ultimaConfirmacion,
    estado: resuelto ? "resuelto" : "activo",
    // Huella del autor (SHA-256 recortado): el teléfono reconoce sus reportes sin exponer el identificador,
    // que funciona como código de respaldo para recuperar puntos.
    participante: r.huella
  };
}
async function huella(id) {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id || "")));
  return [...b.slice(0, 12)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function conHuellas(rows) {
  const cache = new Map();
  for (const r of rows) { if (!cache.has(r.participante)) cache.set(r.participante, await huella(r.participante)); r.huella = cache.get(r.participante); }
  return rows;
}
function safeJson(s, d) { try { return JSON.parse(s) ?? d; } catch { return d; } }

async function listar(req, env) {
  const u = new URL(req.url);
  let w = BBOX_GT.oeste, s = BBOX_GT.sur, e = BBOX_GT.este, n = BBOX_GT.norte;
  const bbox = u.searchParams.get("bbox");
  if (bbox) {
    const p = bbox.split(",").map(Number);
    if (p.length === 4 && p.every(Number.isFinite)) [w, s, e, n] = p;
  }
  const { results } = await env.DB.prepare(
    `${SELECT_PUBLICO} WHERE r.moderacion = 'aprobado' AND r.lat BETWEEN ?1 AND ?2 AND r.lon BETWEEN ?3 AND ?4
     GROUP BY r.id ORDER BY r.recibido DESC LIMIT 2000`).bind(s, n, w, e).all();
  return json({ ok: true, reportes: (await conHuellas(results)).map(aPublico) }, 200, { "cache-control": "public, max-age=30" });
}

async function crear(req, env) {
  const ct = req.headers.get("content-type") || "";
  if (!ct.includes("multipart/form-data")) return error("Se espera multipart/form-data");
  const fd = await req.formData();
  const r = safeJson(fd.get("reporte"), null);
  if (!r || typeof r !== "object") return error("Falta el reporte");

  const lat = Number(r.lat), lon = Number(r.lon);
  if (!ID.test(r.id || "") || !ID.test(r.participante || "")) return error("Identificador inválido");
  if (!(lat >= BBOX_GT.sur && lat <= BBOX_GT.norte && lon >= BBOX_GT.oeste && lon <= BBOX_GT.este)) return error("Ubicación fuera de Guatemala");
  if (!SLUG.test(r.eje || "") || !SLUG.test(r.categoria || "") || !TIPOS.has(r.tipo)) return error("Categoría inválida");
  const municipio = municipioDe(lat, lon)?.id || null;
  const gravedad = r.tipo === "problema" && [1, 2, 3].includes(r.gravedad) ? r.gravedad : null;
  const afecta = Array.isArray(r.afecta) ? r.afecta.filter(a => SLUG.test(a)).slice(0, 6) : [];
  const comentario = String(r.comentario || "").slice(0, 280);
  const creado = isNaN(Date.parse(r.creado)) ? new Date().toISOString() : new Date(r.creado).toISOString();

  const ip = await hashIp(req);
  const limite = Number(env.LIMITE_POR_HORA || 40);
  const hace1h = new Date(Date.now() - 3600e3).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM reportes WHERE ip_hash = ? AND recibido > ?").bind(ip, hace1h).first();
  if (n >= limite) return error("Demasiados reportes seguidos. Intenta en un rato.", 429);

  const existe = await env.DB.prepare("SELECT id FROM reportes WHERE id = ?").bind(r.id).first();
  if (existe) return json({ ok: true, id: r.id, repetido: true });

  let fotoKey = null;
  const foto = fd.get("foto");
  if (foto && typeof foto === "object" && foto.size) {
    if (foto.size > MAX_FOTO) return error("Foto demasiado grande");
    if (!/^image\/(jpeg|png|webp)$/.test(foto.type)) return error("Formato de foto no admitido");
    fotoKey = `pendientes/${r.id}.jpg`;
    await env.FOTOS.put(fotoKey, foto.stream(), { httpMetadata: { contentType: foto.type } });
  }

  await env.DB.prepare(
    `INSERT INTO reportes (id, creado, recibido, participante, version, lat, lon, precision_m, ubicacion, eje, categoria, tipo,
       gravedad, afecta, comentario, foto_key, ip_hash, municipio) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`)
    .bind(r.id, creado, new Date().toISOString(), r.participante, String(r.version || "").slice(0, 12), lat, lon,
      Number.isFinite(r.precision) ? Math.round(r.precision) : null, r.ubicacion === "manual" ? "manual" : "gps",
      r.eje, r.categoria, r.tipo, gravedad, JSON.stringify(afecta), comentario, fotoKey, ip, municipio).run();
  return json({ ok: true, id: r.id, moderacion: "pendiente" }, 201);
}

// Validaciones: cuentan puntos solo si se hacen cerca del punto y sobre reportes de otras personas.
const RADIO_VALIDAR = 300;          // metros
// Límite diario de validaciones por participante (anti-spam). Subir de rango lo amplía: es un beneficio de uso.
const VALIDACIONES_POR_RANGO = { "Observador": 40, "Reportero": 40, "Guardián": 60, "Transformador": 100 };
function metros(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2));
}
async function confirmar(req, env, id) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "") || !VOTOS.has(b.voto)) return error("Voto inválido");
  const r = await env.DB.prepare("SELECT id, lat, lon, participante FROM reportes WHERE id = ? AND moderacion = 'aprobado'").bind(id).first();
  if (!r) return error("Reporte no encontrado", 404);
  const desde = new Date(Date.now() - 86400000).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM confirmaciones WHERE participante = ? AND creado > ?").bind(b.participante, desde).first();
  const max = n >= 40 ? (VALIDACIONES_POR_RANGO[(await rangoDe(env, b.participante))?.rango] || 40) : 40;
  if (n >= max) return error(`Llegaste al límite de ${max} validaciones de hoy`, 429);
  const lat = Number(b.lat), lon = Number(b.lon);
  const cerca = Number.isFinite(lat) && Number.isFinite(lon) && metros({ lat, lon }, r) <= RADIO_VALIDAR ? 1 : 0;
  await env.DB.prepare(
    `INSERT INTO confirmaciones (reporte_id, participante, voto, creado, cerca) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (reporte_id, participante) DO UPDATE SET voto = excluded.voto, creado = excluded.creado, cerca = MAX(cerca, excluded.cerca)`)
    .bind(id, b.participante, b.voto, new Date().toISOString(), cerca).run();
  const puntos = cerca && r.participante !== b.participante ? PUNTOS.validacion : 0;
  return json({ ok: true, cerca: !!cerca, puntos });
}

// «Tu impacto»: se premia la calidad (reportes aprobados, validaciones en sitio, problemas resueltos), no la cantidad.
const PUNTOS = { aprobado: 10, validacion: 2, resuelto: 5, invitacion: 15 };
const MAX_INVITACIONES = 20;   // invitaciones que suman puntos por persona
const RANGOS = [["Observador", 0], ["Reportero", 50], ["Guardián", 200], ["Transformador", 600]];
async function impacto(req, env) {
  const p = new URL(req.url).searchParams.get("participante") || "";
  if (!ID.test(p)) return error("Participante inválido");
  const mod = { pendiente: 0, aprobado: 0, rechazado: 0 };
  const { results } = await env.DB.prepare("SELECT moderacion, COUNT(*) AS n FROM reportes WHERE participante = ? GROUP BY moderacion").bind(p).all();
  for (const x of results) mod[x.moderacion] = x.n;
  const { resueltos } = await env.DB.prepare(`
    SELECT COUNT(*) AS resueltos FROM (
      SELECT r.id,
             SUM(c.voto = 'resuelto') AS res, SUM(c.voto = 'sigue') AS sig,
             MAX(c.voto = 'resuelto' AND c.participante = r.participante) AS autor
      FROM reportes r JOIN confirmaciones c ON c.reporte_id = r.id
      WHERE r.participante = ?1 AND r.moderacion = 'aprobado' GROUP BY r.id)
    WHERE autor = 1 OR (res >= 2 AND res > sig)`).bind(p).first();
  const { validaciones } = await env.DB.prepare(`
    SELECT COUNT(*) AS validaciones FROM confirmaciones c JOIN reportes r ON r.id = c.reporte_id
    WHERE c.participante = ?1 AND r.participante <> ?1 AND c.cerca = 1`).bind(p).first();
  const { invitados } = await env.DB.prepare(`
    SELECT COUNT(*) AS invitados FROM invitados i
    WHERE i.invitador = ?1 AND EXISTS (SELECT 1 FROM reportes r WHERE r.participante = i.participante AND r.moderacion = 'aprobado')`).bind(p).first();
  const invitacionesValidas = Math.min(invitados, MAX_INVITACIONES);
  const puntos = mod.aprobado * PUNTOS.aprobado + validaciones * PUNTOS.validacion + resueltos * PUNTOS.resuelto + invitacionesValidas * PUNTOS.invitacion;
  let i = 0; while (i + 1 < RANGOS.length && puntos >= RANGOS[i + 1][1]) i++;
  const sig = RANGOS[i + 1];
  const cel = await env.DB.prepare("SELECT 1 FROM celulares WHERE participante = ?").bind(p).first().catch(() => null);
  const llave = await env.DB.prepare("SELECT 1 FROM llaves WHERE participante = ?").bind(p).first().catch(() => null);
  const pf = await env.DB.prepare("SELECT usuario, correo, correo_verificado FROM perfiles WHERE participante = ?").bind(p).first().catch(() => null);
  const perfil = pf ? { usuario: pf.usuario, correo: ocultarCorreo(pf.correo), verificado: !!pf.correo_verificado } : null;
  return json({ ok: true, perfil, perfilRequerido: puntos >= PERFIL_DESDE, correoActivo: !!env.RESEND_API_KEY, llave: !!llave, celular: !!cel, verificacion: smsActivo(env), puntos, rango: RANGOS[i][0], nivel: i + 1, siguiente: sig ? { rango: sig[0], puntos: sig[1] } : null,
    desde: RANGOS[i][1], aprobados: mod.aprobado, en_revision: mod.pendiente, no_publicados: mod.rechazado,
    validaciones, resueltos, invitados: invitacionesValidas, reglas: PUNTOS, rangos: RANGOS.map(([rango, puntos]) => ({ rango, puntos })) });
}

async function foto(env, id, soloPublica) {
  const r = await env.DB.prepare("SELECT foto_key, foto_publica, moderacion FROM reportes WHERE id = ?").bind(id).first();
  if (!r || !r.foto_key || (soloPublica && !(r.foto_publica && r.moderacion === "aprobado"))) return new Response("No encontrada", { status: 404 });
  const obj = await env.FOTOS.get(r.foto_key);
  if (!obj) return new Response("No encontrada", { status: 404 });
  return new Response(obj.body, { headers: {
    "content-type": obj.httpMetadata?.contentType || "image/jpeg",
    "cache-control": soloPublica ? "public, max-age=86400" : "private, no-store",
    "x-robots-tag": "noindex, noimageindex" } });
}

async function pendientes(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, creado, recibido, lat, lon, precision_m AS precision, eje, categoria, tipo, gravedad, afecta, comentario,
            foto_key IS NOT NULL AS tiene_foto, participante
     FROM reportes WHERE moderacion = 'pendiente' ORDER BY recibido ASC LIMIT 200`).all();
  const { total } = await env.DB.prepare("SELECT COUNT(*) AS total FROM reportes WHERE moderacion = 'pendiente'").first();
  return json({ ok: true, total, reportes: results.map(r => ({ ...r, afecta: safeJson(r.afecta, []) })) });
}

async function moderar(req, env, id) {
  const b = await req.json().catch(() => ({}));
  const r = await env.DB.prepare("SELECT foto_key FROM reportes WHERE id = ?").bind(id).first();
  if (!r) return error("No existe", 404);
  const ahora = new Date().toISOString();
  if (b.accion === "aprobar" || b.accion === "aprobar_sin_foto") {
    const conFoto = b.accion === "aprobar" && r.foto_key ? 1 : 0;
    if (r.foto_key && !conFoto) { await env.FOTOS.delete(r.foto_key); }
    await env.DB.prepare("UPDATE reportes SET moderacion='aprobado', foto_publica=?2, foto_key=?3, moderado=?4 WHERE id=?1")
      .bind(id, conFoto, conFoto ? r.foto_key : null, ahora).run();
  } else if (b.accion === "rechazar") {
    if (r.foto_key) await env.FOTOS.delete(r.foto_key);
    await env.DB.prepare("UPDATE reportes SET moderacion='rechazado', foto_publica=0, foto_key=NULL, moderado=?2 WHERE id=?1").bind(id, ahora).run();
  } else return error("Acción inválida");
  return json({ ok: true });
}

/* ---------- Municipios (geoBoundaries ADM2) ---------- */
function dentro(lon, lat, anillo) {
  let c = false;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    const [xi, yi] = anillo[i], [xj, yj] = anillo[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function municipioDe(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  for (const m of MUNICIPIOS) {
    const [w, s, e, n] = m.b;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    if (m.p.some(a => dentro(lon, lat, a))) return m;
  }
  return null;
}
const MUN = Object.fromEntries(MUNICIPIOS.map(m => [m.id, m]));
const nombreMun = id => MUN[id] ? { id, nombre: MUN[id].n, departamento: MUN[id].d } : null;
// Reportes viejos sin municipio: se completan poco a poco
async function completarMunicipios(env) {
  const { results } = await env.DB.prepare("SELECT id, lat, lon FROM reportes WHERE municipio IS NULL LIMIT 300").all();
  if (!results.length) return;
  await env.DB.batch(results.map(r => env.DB.prepare("UPDATE reportes SET municipio = ? WHERE id = ?").bind(municipioDe(r.lat, r.lon)?.id || "fuera", r.id)));
}
function municipio(req) {
  const u = new URL(req.url);
  const m = municipioDe(Number(u.searchParams.get("lat")), Number(u.searchParams.get("lon")));
  return json({ ok: true, municipio: m ? nombreMun(m.id) : null }, 200, { "cache-control": "public, max-age=86400" });
}

/* ---------- Retos del mes por municipio ---------- */
async function retos(req, env) {
  await completarMunicipios(env);
  const id = new URL(req.url).searchParams.get("municipio") || "";
  const hoy = new Date(), desde = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1)).toISOString();
  const meta = Number(env.META_RETO_MES || 100);
  const { results } = await env.DB.prepare(`
    SELECT municipio, COUNT(*) AS n FROM reportes
    WHERE moderacion = 'aprobado' AND recibido >= ?1 AND municipio IS NOT NULL AND municipio <> 'fuera'
    GROUP BY municipio ORDER BY n DESC`).bind(desde).all();
  const ranking = results.slice(0, 10).map((r, i) => ({ puesto: i + 1, ...nombreMun(r.municipio), reportes: r.n }));
  const mio = results.find(r => r.municipio === id);
  const mes = hoy.toLocaleDateString("es-GT", { month: "long", timeZone: "America/Guatemala" });
  return json({ ok: true, mes, meta, reto: MUN[id] ? { ...nombreMun(id), reportes: mio?.n || 0, meta,
    puesto: mio ? results.indexOf(mio) + 1 : null } : null, ranking }, 200, { "cache-control": "public, max-age=60" });
}

/* ---------- Municipalidades: puntos por prontitud de respuesta ---------- */
// Un problema cuenta como atendido cuando la ciudadanía lo valida como resuelto. Se premia la rapidez.
const PUNTOS_MUNI = [[7, 10], [30, 5], [90, 2]];   // [días máximos, puntos]; después de 90 días: 0
const INSIGNIAS_MUNI = [
  { id: "escucha", txt: "Municipalidad que escucha", ic: "👂", regla: "10 problemas atendidos" },
  { id: "rapida", txt: "Respuesta rápida", ic: "⚡", regla: "5 atendidos con mediana de 7 días o menos" },
  { id: "aldia", txt: "Al día", ic: "✅", regla: "70 % de los problemas atendidos (mínimo 10)" }];
async function municipalidades(env) {
  await completarMunicipios(env);
  const { results } = await env.DB.prepare(`
    SELECT r.municipio, r.moderado,
           (SELECT MAX(c.creado) FROM confirmaciones c WHERE c.reporte_id = r.id AND c.voto = 'resuelto') AS resuelto_en,
           (SELECT SUM(c.voto = 'resuelto') FROM confirmaciones c WHERE c.reporte_id = r.id) AS res,
           (SELECT SUM(c.voto = 'sigue') FROM confirmaciones c WHERE c.reporte_id = r.id) AS sig,
           (SELECT MAX(c.voto = 'resuelto' AND c.participante = r.participante) FROM confirmaciones c WHERE c.reporte_id = r.id) AS autor
    FROM reportes r WHERE r.moderacion = 'aprobado' AND r.tipo = 'problema' AND r.municipio IS NOT NULL AND r.municipio <> 'fuera'`).all();
  const por = {};
  for (const r of results) {
    const m = por[r.municipio] ||= { problemas: 0, atendidos: 0, puntos: 0, dias: [] };
    m.problemas++;
    const resuelto = r.autor === 1 || (r.res >= 2 && r.res > (r.sig || 0));
    if (!resuelto || !r.resuelto_en || !r.moderado) continue;
    const dias = Math.max(0, (Date.parse(r.resuelto_en) - Date.parse(r.moderado)) / 86400000);
    m.atendidos++; m.dias.push(dias);
    m.puntos += (PUNTOS_MUNI.find(([max]) => dias <= max) || [0, 0])[1];
  }
  const lista = Object.entries(por).map(([id, m]) => {
    const d = m.dias.sort((a, b) => a - b), mediana = d.length ? d[Math.floor((d.length - 1) / 2)] : null;
    const insignias = [];
    if (m.atendidos >= 10) insignias.push("escucha");
    if (m.atendidos >= 5 && mediana != null && mediana <= 7) insignias.push("rapida");
    if (m.problemas >= 10 && m.atendidos / m.problemas >= 0.7) insignias.push("aldia");
    return { ...nombreMun(id), puntos: m.puntos, problemas: m.problemas, atendidos: m.atendidos,
      pendientes: m.problemas - m.atendidos, dias_mediana: mediana == null ? null : Math.round(mediana * 10) / 10, insignias };
  }).sort((a, b) => b.puntos - a.puntos || b.atendidos - a.atendidos).slice(0, 50);
  return json({ ok: true, reglas: PUNTOS_MUNI.map(([dias, puntos]) => ({ dias, puntos })), insignias: INSIGNIAS_MUNI, municipalidades: lista },
    200, { "cache-control": "public, max-age=120" });
}

/* ---------- Invita a un vecino ---------- */
const ALFABETO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // sin 0/O ni 1/I para dictarlo fácil
const codigoAzar = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => ALFABETO[b % ALFABETO.length]).join("");
async function miCodigo(req, env) {
  const p = new URL(req.url).searchParams.get("participante") || "";
  if (!ID.test(p)) return error("Participante inválido");
  let r = await env.DB.prepare("SELECT codigo FROM codigos WHERE participante = ?").bind(p).first();
  if (!r) {
    for (let i = 0; i < 5 && !r; i++) {
      const codigo = codigoAzar(6);
      const ok = await env.DB.prepare("INSERT OR IGNORE INTO codigos (codigo, participante, creado) VALUES (?, ?, ?)").bind(codigo, p, new Date().toISOString()).run();
      if (ok.meta.changes) r = { codigo };
    }
  }
  return r ? json({ ok: true, codigo: r.codigo }) : error("Intenta de nuevo", 500);
}
async function registrarInvitado(req, env) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "") || !/^[A-Z2-9]{6}$/.test(b.codigo || "")) return error("Datos inválidos");
  const c = await env.DB.prepare("SELECT participante FROM codigos WHERE codigo = ?").bind(b.codigo).first();
  if (!c || c.participante === b.participante) return error("Código inválido", 404);
  // Solo cuenta si quien llega es nuevo (todavía no tiene reportes) y solo una vez
  const ya = await env.DB.prepare("SELECT 1 FROM reportes WHERE participante = ? LIMIT 1").bind(b.participante).first();
  if (ya) return json({ ok: true, registrado: false });
  const r = await env.DB.prepare("INSERT OR IGNORE INTO invitados (participante, invitador, creado) VALUES (?, ?, ?)").bind(b.participante, c.participante, new Date().toISOString()).run();
  return json({ ok: true, registrado: !!r.meta.changes });
}

/* ---------- Verificación de celular (Twilio Verify) ----------
   Reportar sigue siendo anónimo. El celular solo se pide para canjear beneficios con aliados (una persona = una cuenta)
   y sirve para recuperar la cuenta en otro teléfono. Se guarda una huella HMAC del número, nunca el número. */
const smsActivo = env => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SID);
function normalizarTel(t) {
  const d = String(t || "").replace(/[^0-9+]/g, "");
  const m = d.match(/^(?:\+?502)?([2-7][0-9]{7})$/);   // Guatemala: 8 dígitos
  return m ? "+502" + m[1] : null;
}
async function huellaTel(env, tel) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TEL_SALT || env.MOD_KEY || "somos-ciudad"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(tel)));
  return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function twilio(env, ruta, datos) {
  const r = await fetch(`${env.TWILIO_API || "https://verify.twilio.com"}/v2/Services/${env.TWILIO_VERIFY_SID}/${ruta}`, {
    method: "POST", body: new URLSearchParams(datos),
    headers: { authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`), "content-type": "application/x-www-form-urlencoded" } });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
}
async function enviarSms(req, env) {
  if (!smsActivo(env)) return error("La verificación por celular aún no está activa", 503);
  const b = await req.json().catch(() => null);
  const tel = normalizarTel(b?.telefono);
  if (!b || !ID.test(b.participante || "") || !tel) return error("Escribe un celular de Guatemala de 8 dígitos");
  const h = await huellaTel(env, tel), hora = new Date(Date.now() - 3600000).toISOString(), dia = new Date(Date.now() - 86400000).toISOString();
  const a = await env.DB.prepare("SELECT COUNT(*) AS n FROM envios_sms WHERE participante = ? AND creado > ?").bind(b.participante, hora).first();
  const t = await env.DB.prepare("SELECT COUNT(*) AS n FROM envios_sms WHERE tel_huella = ? AND creado > ?").bind(h, dia).first();
  if (a.n >= 3 || t.n >= 5) return error("Demasiados intentos. Prueba más tarde", 429);
  const r = await twilio(env, "Verifications", { To: tel, Channel: "sms", Locale: "es" });
  if (!r.ok) return error("No se pudo enviar el SMS. Revisa el número", 502);
  await env.DB.prepare("INSERT INTO envios_sms (participante, tel_huella, creado) VALUES (?, ?, ?)").bind(b.participante, h, new Date().toISOString()).run();
  return json({ ok: true });
}
async function verificarSms(req, env) {
  if (!smsActivo(env)) return error("La verificación por celular aún no está activa", 503);
  const b = await req.json().catch(() => null);
  const tel = normalizarTel(b?.telefono);
  if (!b || !ID.test(b.participante || "") || !tel || !/^[0-9]{4,10}$/.test(b.codigo || "")) return error("Código inválido");
  const r = await twilio(env, "VerificationCheck", { To: tel, Code: b.codigo });
  if (!r.ok || r.j.status !== "approved") return error("El código no coincide o ya venció", 400);
  const h = await huellaTel(env, tel);
  const dueño = await env.DB.prepare("SELECT participante FROM celulares WHERE tel_huella = ?").bind(h).first();
  if (dueño && dueño.participante !== b.participante) return json({ ok: true, recuperar: dueño.participante });  // ese número ya tenía cuenta: se recupera
  await env.DB.prepare(`INSERT INTO celulares (participante, tel_huella, verificado) VALUES (?, ?, ?)
    ON CONFLICT (participante) DO UPDATE SET tel_huella = excluded.tel_huella, verificado = excluded.verificado`).bind(b.participante, h, new Date().toISOString()).run();
  return json({ ok: true, verificado: true });
}

/* ---------- Llaves de acceso (WebAuthn): Face ID o huella del propio teléfono ----------
   La biometría nunca sale del teléfono: el servidor solo guarda una clave pública y verifica firmas.
   La llave se sincroniza con iCloud / Google, así que en un teléfono nuevo se recupera la cuenta. */
const b64u = {
  de: s => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), c => c.charCodeAt(0)),
  a: b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
};
const sha256 = async b => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const aleatorio = n => b64u.a(crypto.getRandomValues(new Uint8Array(n)));
async function nuevoReto(env, participante) {
  const reto = aleatorio(32), ahora = new Date();
  await env.DB.prepare("DELETE FROM retos_llave WHERE expira < ?").bind(ahora.toISOString()).run();
  await env.DB.prepare("INSERT INTO retos_llave (reto, participante, expira) VALUES (?, ?, ?)").bind(reto, participante, new Date(+ahora + 300000).toISOString()).run();
  return reto;
}
async function usarReto(env, reto) {
  const r = await env.DB.prepare("SELECT participante FROM retos_llave WHERE reto = ? AND expira > ?").bind(reto, new Date().toISOString()).first();
  if (r) await env.DB.prepare("DELETE FROM retos_llave WHERE reto = ?").bind(reto).run();
  return r;
}
async function nuevaSesion(env, participante) {
  const token = aleatorio(24);
  await env.DB.prepare("DELETE FROM sesiones_llave WHERE expira < ?").bind(new Date().toISOString()).run();
  await env.DB.prepare("INSERT INTO sesiones_llave (token, participante, expira) VALUES (?, ?, ?)").bind(token, participante, new Date(Date.now() + 600000).toISOString()).run();
  return token;
}
// Origen de la página (lo pone el navegador). Solo se aceptan el dominio oficial, el propio host y localhost (pruebas).
function origenLlave(req, env) {
  const o = req.headers.get("origin") || new URL(req.url).origin;
  const h = new URL(o).hostname;
  const ok = [env.DOMINIO, new URL(req.url).hostname, "localhost"].filter(Boolean);
  if (!ok.includes(h) || (h !== "localhost" && !o.startsWith("https://"))) throw new Error("origen");
  return { origen: o, rpId: h };
}
function leerCliente(req, env, datosB64, tipo) {
  const c = JSON.parse(new TextDecoder().decode(b64u.de(datosB64)));
  if (c.type !== tipo) throw new Error("tipo");
  if (c.origin !== origenLlave(req, env).origen) throw new Error("origen");
  return c;
}
async function opcionesLlave(req, env) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "")) return error("Participante inválido");
  let host; try { host = origenLlave(req, env).rpId; } catch { return error("Origen no permitido", 403); }
  const reto = await nuevoReto(env, b.participante);
  const etiqueta = "Vecino " + b.participante.replace(/-/g, "").slice(0, 4).toUpperCase();
  return json({ ok: true, reto, rp: { id: host, name: "SOMOS CIUDAD" }, usuario: { id: b64u.a(new TextEncoder().encode(b.participante)), nombre: etiqueta } });
}
async function registrarLlave(req, env) {
  const b = await req.json().catch(() => null);
  try {
    if (!b || !ID.test(b.participante || "") || !b.id || !b.clave || ![-7, -257].includes(b.alg)) throw new Error("datos");
    const c = leerCliente(req, env, b.clientDataJSON, "webauthn.create");
    const r = await usarReto(env, c.challenge);
    if (!r || r.participante !== b.participante) throw new Error("reto");
    await crypto.subtle.importKey("spki", b64u.de(b.clave), b.alg === -7 ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    await env.DB.prepare("INSERT OR REPLACE INTO llaves (id, participante, clave, alg, creado) VALUES (?, ?, ?, ?, ?)")
      .bind(b.id, b.participante, b.clave, b.alg, new Date().toISOString()).run();
    return json({ ok: true, sesion: await nuevaSesion(env, b.participante) });
  } catch (e) { return error("No se pudo guardar la llave", 400); }
}
function derARaw(der) {   // firma ECDSA de WebAuthn (DER) → r||s de 64 bytes para WebCrypto
  let i = 2; if (der[1] & 0x80) i += der[1] & 0x7f;
  const parte = () => { i++; const n = der[i++]; let v = der.slice(i, i + n); i += n; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  const r = parte(), s = parte(), out = new Uint8Array(64); out.set(r); out.set(s, 32); return out;
}
async function retoEntrar(req, env) {
  let rpId; try { rpId = origenLlave(req, env).rpId; } catch { return error("Origen no permitido", 403); }
  return json({ ok: true, reto: await nuevoReto(env, null), rpId });
}
async function entrarLlave(req, env) {
  const b = await req.json().catch(() => null);
  try {
    if (!b?.id || !b.clientDataJSON || !b.authenticatorData || !b.signature) throw new Error("datos");
    const c = leerCliente(req, env, b.clientDataJSON, "webauthn.get");
    if (!(await usarReto(env, c.challenge))) throw new Error("reto");
    const k = await env.DB.prepare("SELECT participante, clave, alg FROM llaves WHERE id = ?").bind(b.id).first();
    if (!k) return error("Esa llave no está registrada en SOMOS CIUDAD", 404);
    const auth = b64u.de(b.authenticatorData);
    const rpHash = await sha256(new TextEncoder().encode(origenLlave(req, env).rpId));
    if (!rpHash.every((x, i) => x === auth[i])) throw new Error("rp");
    if (!(auth[32] & 0x01) || !(auth[32] & 0x04)) throw new Error("uv");   // presencia y verificación del usuario
    const firmado = new Uint8Array([...auth, ...(await sha256(b64u.de(b.clientDataJSON)))]);
    const es = k.alg === -7;
    const pub = await crypto.subtle.importKey("spki", b64u.de(k.clave), es ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const firma = es ? derARaw(b64u.de(b.signature)) : b64u.de(b.signature);
    const ok = await crypto.subtle.verify(es ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" }, pub, firma, firmado);
    if (!ok) throw new Error("firma");
    await env.DB.prepare("UPDATE llaves SET usado = ? WHERE id = ?").bind(new Date().toISOString(), b.id).run();
    return json({ ok: true, participante: k.participante, sesion: await nuevaSesion(env, k.participante) });
  } catch (e) { return error("No se pudo confirmar la llave", 400); }
}

/* ---------- Perfil desde Reportero: nombre de usuario público y correo privado ---------- */
const PERFIL_DESDE = 50;   // puntos del rango Reportero
const USUARIO = /^[A-Za-z0-9_.]{3,20}$/;
const CORREO = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/;
const RESERVADOS = /^(admin|administrador|moderador|moderacion|somosciudad|somos_ciudad|syntropy|soporte|municipalidad|muni|oficial)$/i;
const GROSERIAS = /(puta|puto|mierda|verga|pendej|cerot|culer|hijueputa|maric|chinga|pija|culo)/i;
function ocultarCorreo(c) { const [u, d] = String(c).split("@"); return (u.length <= 2 ? u[0] + "*" : u.slice(0, 2) + "***") + "@" + d; }
async function guardarPerfil(req, env) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "")) return error("Participante inválido");
  const usuario = String(b.usuario || "").trim().replace(/^@/, "");
  let correo = String(b.correo || "").trim().toLowerCase();
  if (!correo && b.conservar) correo = (await env.DB.prepare("SELECT correo FROM perfiles WHERE participante = ?").bind(b.participante).first())?.correo || "";
  if (!USUARIO.test(usuario)) return error("El nombre de usuario lleva de 3 a 20 letras, números, punto o guion bajo");
  if (RESERVADOS.test(usuario) || GROSERIAS.test(usuario)) return error("Ese nombre de usuario no está disponible");
  if (!CORREO.test(correo)) return error("Escribe un correo válido");
  const j = await rangoDe(env, b.participante);
  if (!j || j.puntos < PERFIL_DESDE) return error("El perfil se abre al llegar a Reportero", 403);
  const ocupado = await env.DB.prepare("SELECT participante FROM perfiles WHERE usuario = ?").bind(usuario).first();
  if (ocupado && ocupado.participante !== b.participante) return error("Ese nombre de usuario ya está en uso", 409);
  const antes = await env.DB.prepare("SELECT correo FROM perfiles WHERE participante = ?").bind(b.participante).first();
  const ahora = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO perfiles (participante, usuario, correo, correo_verificado, creado, actualizado) VALUES (?1, ?2, ?3, NULL, ?4, ?4)
    ON CONFLICT (participante) DO UPDATE SET usuario = excluded.usuario, correo = excluded.correo, actualizado = excluded.actualizado,
      correo_verificado = CASE WHEN perfiles.correo = excluded.correo THEN perfiles.correo_verificado ELSE NULL END`)
    .bind(b.participante, usuario, correo, ahora).run();
  return json({ ok: true, perfil: { usuario, correo: ocultarCorreo(correo), verificado: false }, cambioCorreo: !antes || antes.correo !== correo });
}
async function enviarCodigoCorreo(req, env) {
  if (!env.RESEND_API_KEY) return error("La verificación de correo aún no está activa", 503);
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "")) return error("Participante inválido");
  const pf = await env.DB.prepare("SELECT usuario, correo FROM perfiles WHERE participante = ?").bind(b.participante).first();
  if (!pf) return error("Primero completa tu perfil", 404);
  const previo = await env.DB.prepare("SELECT expira FROM codigos_correo WHERE participante = ?").bind(b.participante).first();
  if (previo && Date.parse(previo.expira) - Date.now() > 14 * 60000) return error("Espera un minuto antes de pedir otro código", 429);
  const codigo = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  await env.DB.prepare(`INSERT INTO codigos_correo (participante, codigo, intentos, expira) VALUES (?, ?, 0, ?)
    ON CONFLICT (participante) DO UPDATE SET codigo = excluded.codigo, intentos = 0, expira = excluded.expira`)
    .bind(b.participante, codigo, new Date(Date.now() + 15 * 60000).toISOString()).run();
  const r = await fetch("https://api.resend.com/emails", { method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.CORREO_REMITENTE || "SOMOS CIUDAD <no-responder@somosciudad.app>", to: [pf.correo],
      subject: `Tu código de SOMOS CIUDAD: ${codigo}`,
      text: `Hola @${pf.usuario}:\n\nTu código para verificar tu correo en SOMOS CIUDAD es ${codigo}. Vence en 15 minutos.\n\nSi no lo pediste, ignora este mensaje.\n\nLa Ciudad se Construye entre Todos\nhttps://somosciudad.app` }) });
  if (!r.ok) return error("No se pudo enviar el correo", 502);
  return json({ ok: true });
}
async function verificarCorreo(req, env) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "") || !/^\d{6}$/.test(b.codigo || "")) return error("Código inválido");
  const c = await env.DB.prepare("SELECT codigo, intentos, expira FROM codigos_correo WHERE participante = ?").bind(b.participante).first();
  if (!c || Date.parse(c.expira) < Date.now() || c.intentos >= 5) return error("El código venció. Pide otro", 400);
  if (c.codigo !== b.codigo) { await env.DB.prepare("UPDATE codigos_correo SET intentos = intentos + 1 WHERE participante = ?").bind(b.participante).run(); return error("El código no coincide", 400); }
  await env.DB.prepare("UPDATE perfiles SET correo_verificado = ? WHERE participante = ?").bind(new Date().toISOString(), b.participante).run();
  await env.DB.prepare("DELETE FROM codigos_correo WHERE participante = ?").bind(b.participante).run();
  return json({ ok: true });
}

/* ---------- Credencial de rango para canjear beneficios con aliados ---------- */
async function rangoDe(env, p) {
  const res = await impacto(new Request("https://x/api/impacto?participante=" + encodeURIComponent(p)), env);
  return res.ok ? res.json() : null;
}
async function crearCredencial(req, env) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "")) return error("Participante inválido");
  // Canjear beneficios exige confirmar con la llave de acceso (Face ID / huella) en los últimos 10 minutos.
  const ses = await env.DB.prepare("SELECT 1 FROM sesiones_llave WHERE token = ? AND participante = ? AND expira > ?")
    .bind(String(b.sesion || ""), b.participante, new Date().toISOString()).first();
  if (!ses) return error("Confirma con tu llave de acceso", 401);
  if (smsActivo(env)) {
    const cel = await env.DB.prepare("SELECT 1 FROM celulares WHERE participante = ?").bind(b.participante).first();
    if (!cel) return error("Verifica tu celular para canjear beneficios", 403);
  }
  const j = await rangoDe(env, b.participante);
  if (!j) return error("No se pudo calcular el rango", 500);
  if (j.perfilRequerido && !j.perfil) return error("Completa tu perfil de Reportero", 428);
  const expira = new Date(Date.now() + 10 * 60000).toISOString();
  await env.DB.prepare("DELETE FROM credenciales WHERE expira < ?").bind(new Date().toISOString()).run();
  for (let i = 0; i < 5; i++) {
    const codigo = codigoAzar(6);
    const ok = await env.DB.prepare("INSERT OR IGNORE INTO credenciales (codigo, rango, nivel, expira) VALUES (?, ?, ?, ?)").bind(codigo, j.rango, j.nivel, expira).run();
    if (ok.meta.changes) return json({ ok: true, codigo, rango: j.rango, nivel: j.nivel, expira });
  }
  return error("Intenta de nuevo", 500);
}
async function verCredencial(env, codigo) {
  const c = await env.DB.prepare("SELECT rango, nivel, expira FROM credenciales WHERE codigo = ?").bind(codigo.toUpperCase()).first();
  if (!c || c.expira < new Date().toISOString()) return json({ ok: true, valida: false });
  return json({ ok: true, valida: true, rango: c.rango, nivel: c.nivel, expira: c.expira });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    // www.somosciudad.app y la dirección *.workers.dev llevan al dominio principal.
    // Solo se redirige la navegación (no /api): así una app vieja abierta en workers.dev aún puede subir lo pendiente.
    const dominio = env.DOMINIO;
    if (dominio && url.hostname !== dominio && (url.hostname === "www." + dominio || (env.REDIRIGIR_WORKERS_DEV === "si" && url.hostname.endsWith(".workers.dev")))
        && !p.startsWith("/api/") && (req.method === "GET" || req.method === "HEAD")) {
      return Response.redirect(`https://${dominio}${p}${url.search}`, 301);
    }
    // Verificación de Google Search Console: se sirve tal cual, sin redirección a la ruta sin .html
    if (p === "/googlefa64ab3285bbed6c.html") return new Response("google-site-verification: googlefa64ab3285bbed6c.html", { headers: { "content-type": "text/html; charset=utf-8" } });
    try {
      if (p === "/api/reportes" && req.method === "GET") return listar(req, env);
      if (p === "/api/reportes" && req.method === "POST") return crear(req, env);
      let m;
      if ((m = p.match(/^\/api\/reportes\/([A-Za-z0-9_-]+)\/confirmar$/)) && req.method === "POST") return confirmar(req, env, m[1]);
      if ((m = p.match(/^\/api\/fotos\/([A-Za-z0-9_-]+)$/)) && req.method === "GET") return foto(env, m[1], true);
      if (p === "/api/impacto" && req.method === "GET") return impacto(req, env);
      if (p === "/api/municipio" && req.method === "GET") return municipio(req);
      if (p === "/api/retos" && req.method === "GET") return retos(req, env);
      if (p === "/api/municipalidades" && req.method === "GET") return municipalidades(env);
      if (p === "/api/codigo" && req.method === "GET") return miCodigo(req, env);
      if (p === "/api/invitado" && req.method === "POST") return registrarInvitado(req, env);
      if (p === "/api/credencial" && req.method === "POST") return crearCredencial(req, env);
      if (p === "/api/perfil" && req.method === "POST") return guardarPerfil(req, env);
      if (p === "/api/perfil/codigo" && req.method === "POST") return enviarCodigoCorreo(req, env);
      if (p === "/api/perfil/verificar" && req.method === "POST") return verificarCorreo(req, env);
      if (p === "/api/llave/opciones" && req.method === "POST") return opcionesLlave(req, env);
      if (p === "/api/llave/registrar" && req.method === "POST") return registrarLlave(req, env);
      if (p === "/api/llave/reto" && req.method === "POST") return retoEntrar(req, env);
      if (p === "/api/llave/entrar" && req.method === "POST") return entrarLlave(req, env);
      if (p === "/api/celular/enviar" && req.method === "POST") return enviarSms(req, env);
      if (p === "/api/celular/verificar" && req.method === "POST") return verificarSms(req, env);
      if ((m = p.match(/^\/api\/credencial\/([A-Za-z2-9]{6})$/)) && req.method === "GET") return verCredencial(env, m[1]);
      if (p.startsWith("/api/mod")) {
        if (!esModerador(req, env)) return error("No autorizado", 401);
        if (p === "/api/mod/pendientes") return pendientes(env);
        if ((m = p.match(/^\/api\/mod\/fotos\/([A-Za-z0-9_-]+)$/))) return foto(env, m[1], false);
        if ((m = p.match(/^\/api\/mod\/([A-Za-z0-9_-]+)$/)) && req.method === "POST") return moderar(req, env, m[1]);
      }
      if (p.startsWith("/api/")) return error("Ruta no encontrada", 404);
      return env.ASSETS.fetch(req);
    } catch (e) {
      return error("Error del servidor", 500);
    }
  }
};
