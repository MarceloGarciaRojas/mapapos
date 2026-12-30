import stores from "./stores.json" with { type: "json" };

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (value, status = 200) => Response.json(value, { status, headers });
const error = (message, status = 400) => json({ message }, status);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const id = v => typeof v === "string" && /^[\w-]{1,80}$/.test(v);
const label = v => typeof v === "string" && v.length <= 200;
const inside = v => Number.isFinite(v) && v >= 0 && v <= 1;
const point = p => p && id(p.id) && inside(p.xPct) && inside(p.yPct);
const unique = items => new Set(items.map(x => x.id)).size === items.length;
function valid(data) {
  const cfg = data?.icons;
  if (!cfg || !["brand","number","tipo","perfil","factura"].includes(cfg.midField) ||
      ![cfg.iconSize, cfg.fontSize].every(s => ["sm","md","lg"].includes(s))) return false;
  const floors = data.floors;
  return Array.isArray(floors) && floors.length > 0 && floors.length <= 100 &&
    floors.every(f => f && id(f.id) && label(f.name) && f.name.trim() &&
      (f.background === null || (typeof f.background?.key === "string" && uuid.test(f.background.key) &&
        Number.isInteger(f.background.parts) && f.background.parts >= 1 && f.background.parts <= 32)) &&
      Array.isArray(f.posList) && f.posList.every(p => point(p) &&
        [p.brand, p.tipo, p.perfil, p.number].every(label) &&
        ["HABILITADO","DESHABILITADO","ESTACIONAL"].includes(p.estado) && typeof p.factura === "boolean") &&
      unique(f.posList) && Array.isArray(f.elementList) && f.elementList.every(e =>
        point(e) && label(e.type) && typeof e.enabled === "boolean") && unique(f.elementList)) && unique(floors);
}

// Los fragmentos son inmutables. Un plano solo se publica cuando está completo.
async function plan(req, db, store, key, part) {
  if (!uuid.test(key) || !/^([0-9]|[12][0-9]|3[01])$/.test(part)) return error("Plano inválido");
  const index = +part;
  if (req.method === "GET") {
    const row = await db.prepare("SELECT content FROM plans WHERE store=? AND image=? AND part=?")
      .bind(store,key,index).first();
    return row ? new Response(row.content, { headers: {...headers,"Content-Type":"text/plain"} }) :
      error("Plano no disponible. Vuelve a cargar la tienda.",404);
  }
  if (req.method !== "PUT") return error("Método inválido",405);
  const content = await req.text();
  const prefix = /^data:image\/(?:png|jpeg|webp|gif|avif|bmp|svg\+xml);base64,/i;
  const bytes = index === 0 ? content.replace(prefix,"") : content;
  if (content.length > 1200000 || !bytes || (index === 0 && !prefix.test(content)) ||
      /[^A-Za-z0-9+/=]/.test(bytes)) return error("Formato de imagen inválido");
  const result = await db.prepare("INSERT OR IGNORE INTO plans(store,image,part,content) VALUES(?,?,?,?)")
    .bind(store,key,index,content).run();
  if (!result.meta.changes) {
    const existing = await db.prepare("SELECT 1 FROM plans WHERE store=? AND image=? AND part=? AND content=?")
      .bind(store,key,index,content).first();
    if (!existing) return error("El plano ya existe",409);
  }
  return json({ok:true});
}

async function save(req, db, store) {
  const body = await req.json().catch(() => null);
  if (!valid(body?.data) || !(body.revision === null ||
      (typeof body.revision === "string" && uuid.test(body.revision)))) return error("Datos de tienda inválidos");
  const doc = JSON.stringify(body.data);
  if (new TextEncoder().encode(doc).length > 1500000) return error("El mapa contiene demasiados elementos",413);
  const next = crypto.randomUUID();
  // La revisión y todos los fragmentos se comprueban en la misma escritura.
  const complete = `NOT EXISTS (
    SELECT 1 FROM json_each(?1,'$.floors') AS f
    WHERE json_extract(f.value,'$.background.key') IS NOT NULL AND
    (SELECT COUNT(*) FROM plans WHERE store=?2 AND image=json_extract(f.value,'$.background.key')
     AND part < json_extract(f.value,'$.background.parts')) <> json_extract(f.value,'$.background.parts'))`;
  const write = body.revision === null
    ? db.prepare(`INSERT OR IGNORE INTO maps(document,store,revision) SELECT ?1,?2,?3 WHERE ${complete}`)
        .bind(doc,store,next)
    : db.prepare(`UPDATE maps SET document=?1,revision=?3,updated=unixepoch()
        WHERE store=?2 AND revision=?4 AND ${complete}`).bind(doc,store,next,body.revision);
  // Respetar cargas paralelas. Retirar archivos sin uso tras un día de margen.
  const cleanup = db.prepare(`DELETE FROM plans WHERE store=?1 AND created<unixepoch()-86400
    AND EXISTS(SELECT 1 FROM maps WHERE store=?1 AND revision=?2)
    AND image NOT IN (SELECT json_extract(f.value,'$.background.key') FROM maps m, json_each(m.document,'$.floors') f
      WHERE m.store=?1 AND json_extract(f.value,'$.background.key') IS NOT NULL)`).bind(store,next);
  const [result] = await db.batch([write,cleanup]);
  if (!result.meta.changes) return error("Hay otra versión o falta parte de un plano. Revisa antes de recargar.",409);
  return json({revision:next});
}

async function api(req, env, url) {
  const token = req.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9_-]{16,80})$/)?.[1];
  if (!token) return error("Ingresa la clave de acceso.",401);
  const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  const digest = Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  if (!await env.DB.prepare("SELECT 1 FROM access_keys WHERE digest=?").bind(digest).first()) {
    return error("Clave incorrecta.",401);
  }
  if (url.pathname === "/api/stores" && req.method === "GET") return json(stores);
  const match = /^\/api\/stores\/(\d+)(?:\/plans\/([^/]+)\/(\d+))?$/.exec(url.pathname);
  if (!match || !Object.hasOwn(stores,match[1])) return error("Tienda inválida",404);
  const [,store,key,part] = match;
  if (req.method === "PUT" && (req.headers.get("Origin") !== url.origin ||
      req.headers.get("X-Mapa") !== "1")) return error("Origen inválido",403);
  if (+req.headers.get("Content-Length") > 1600000) return error("Carga demasiado grande",413);

  const db = env.DB;
  if (key) return plan(req, db, store, key, part);
  if (req.method === "PUT") return save(req,db,store);
  if (req.method !== "GET") return error("Método inválido",405);
  const revOnly = url.searchParams.has("revision");
  const row = await db.prepare(revOnly ? "SELECT revision FROM maps WHERE store=?" :
    "SELECT revision,document FROM maps WHERE store=?").bind(store).first();
  return json({revision:row?.revision ?? null, data:row?.document ? JSON.parse(row.document) : null});
}

export default {
  async fetch(req,env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    try { return await api(req,env,url); }
    catch (err) {
      console.error("Mapa POS", err.name);
      return error("No se pudo conectar con la base de datos.",503);
    }
  }
};
