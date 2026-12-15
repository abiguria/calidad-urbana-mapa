// SOMOS CIUDAD · API (Cloudflare Worker + D1 + R2)
// Público:   GET  /api/reportes?bbox=oeste,sur,este,norte   → reportes aprobados
//            POST /api/reportes                              → nuevo reporte (multipart: reporte JSON + foto)
//            POST /api/reportes/:id/confirmar                → {participante, voto: sigue|resuelto}
//            GET  /api/fotos/:id                             → foto, solo si fue aprobada
// Moderación (Authorization: Bearer MOD_KEY):
//            GET  /api/mod/pendientes
//            GET  /api/mod/fotos/:id
//            POST /api/mod/:id   {accion: aprobar | aprobar_sin_foto | rechazar}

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
    participante: r.participante  // anónimo; permite saber cuáles son míos
  };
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
  return json({ ok: true, reportes: results.map(aPublico) }, 200, { "cache-control": "public, max-age=30" });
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
       gravedad, afecta, comentario, foto_key, ip_hash) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)`)
    .bind(r.id, creado, new Date().toISOString(), r.participante, String(r.version || "").slice(0, 12), lat, lon,
      Number.isFinite(r.precision) ? Math.round(r.precision) : null, r.ubicacion === "manual" ? "manual" : "gps",
      r.eje, r.categoria, r.tipo, gravedad, JSON.stringify(afecta), comentario, fotoKey, ip).run();
  return json({ ok: true, id: r.id, moderacion: "pendiente" }, 201);
}

async function confirmar(req, env, id) {
  const b = await req.json().catch(() => null);
  if (!b || !ID.test(b.participante || "") || !VOTOS.has(b.voto)) return error("Voto inválido");
  const r = await env.DB.prepare("SELECT id FROM reportes WHERE id = ? AND moderacion = 'aprobado'").bind(id).first();
  if (!r) return error("Reporte no encontrado", 404);
  await env.DB.prepare(
    `INSERT INTO confirmaciones (reporte_id, participante, voto, creado) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (reporte_id, participante) DO UPDATE SET voto = excluded.voto, creado = excluded.creado`)
    .bind(id, b.participante, b.voto, new Date().toISOString()).run();
  return json({ ok: true });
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
