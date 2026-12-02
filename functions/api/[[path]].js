// All /api/* routes (Cloudflare Pages Function).
import C from "../../src/config.js";
import { json, err, cookies, randomHex, hashPassword, verifyPassword, encrypt, decrypt, mask, clientIp } from "../../src/util.js";
import * as L from "../../src/limits.js";
import * as ai from "../../src/ai.js";
import * as pay from "../../src/payments.js";
import * as sharing from "../../src/sharing.js";
import { difficultyScore } from "../../src/difficulty.js";
import { LANGS } from "../../src/i18n.js";
import { SCHEMA } from "../../src/schema.js";

// Creates the database tables automatically the first time (nothing to run by hand).
let schemaReady = null;
function ensureSchema(env) {
  if (!env.DB) throw new Error("Database not connected: add the D1 binding named DB (see README).");
  if (!schemaReady) schemaReady = env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q))).catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

const routes = [];
const on = (method, pattern, ...handlers) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
  routes.push({ method, re, keys, handlers });
};

export async function onRequest(context) {
  const { request } = context;
  try { await ensureSchema(context.env); }
  catch (e) { console.error(e); return json({ code: "SERVER_ERROR", error: e.message }, 500); }
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = path.match(r.re);
    if (!m) continue;
    const ctx = { ...context, url, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])), setCookies: [] };
    try {
      let res;
      for (const h of r.handlers) { res = await h(ctx); if (res) break; }
      if (ctx.setCookies.length) {
        res = new Response(res.body, res);
        ctx.setCookies.forEach((c) => res.headers.append("Set-Cookie", c));
      }
      return res;
    } catch (e) {
      console.error(path, e.stack || e);
      return err("SERVER_ERROR", 500);
    }
  }
  return err("NOT_FOUND", 404);
}

// ---------------- Session helpers ----------------
const secure = (ctx) => (ctx.url.protocol === "https:" ? "; Secure" : "");
const baseUrl = (ctx) => ctx.url.origin;
async function loadUser(ctx) {
  if (ctx.userLoaded) return ctx.user;
  ctx.userLoaded = true;
  const ck = cookies(ctx.request);
  ctx.deviceId = /^[a-f0-9]{32}$/.test(ck.did || "") ? ck.did : null;
  if (!ctx.deviceId) {
    ctx.deviceId = randomHex(16);
    ctx.setCookies.push(`did=${ctx.deviceId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 730}${secure(ctx)}`);
  }
  if (ck.sid) {
    ctx.user = await ctx.env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?").bind(ck.sid).first();
    ctx.sid = ck.sid;
  }
  return ctx.user;
}
async function auth(ctx) {
  const u = await loadUser(ctx);
  if (!u) return err("LOGIN_REQUIRED", 401);
  if (u.banned) return err("SUSPENDED", 403);
}
const isAdmin = (env, u) => u && env.ADMIN_EMAIL && u.email === env.ADMIN_EMAIL.toLowerCase();
async function admin(ctx) {
  const r = await auth(ctx);
  if (r) return r;
  if (!isAdmin(ctx.env, ctx.user)) return err("FORBIDDEN", 403);
}
async function startSession(ctx, userId) {
  const token = randomHex(32);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId), // one active login per account
    ctx.env.DB.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)").bind(token, userId, Date.now()),
  ]);
  ctx.setCookies.push(`sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure(ctx)}`);
}
// Counts attempts per IP; returns true if over the limit.
async function tooMany(ctx, action, max, windowMs) {
  const k = `${action}:${clientIp(ctx.request)}`, t = Date.now(), DB = ctx.env.DB;
  const n = (await DB.prepare("SELECT COUNT(*) n FROM auth_attempts WHERE k = ? AND created_at > ?").bind(k, t - windowMs).first()).n;
  await DB.prepare("INSERT INTO auth_attempts (k, created_at) VALUES (?,?)").bind(k, t).run();
  if (Math.random() < 0.02) await DB.prepare("DELETE FROM auth_attempts WHERE created_at < ?").bind(t - 86400e3).run();
  return n >= max;
}
const body = async (ctx) => { try { return await ctx.request.json(); } catch { return {}; } };

// ---------------- Auth ----------------
on("POST", "/signup", async (ctx) => {
  await loadUser(ctx);
  if (await tooMany(ctx, "signup", 10, 3600e3)) return err("TOO_MANY_ATTEMPTS", 429);
  const b = await body(ctx);
  const email = String(b.email || "").trim().toLowerCase(), password = String(b.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err("INVALID_EMAIL");
  if (password.length < 8) return err("SHORT_PASSWORD");
  if (await ctx.env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) return err("EMAIL_EXISTS");
  const lang = LANGS.includes(b.lang) ? b.lang : null;
  const r = await ctx.env.DB.prepare("INSERT INTO users (email, password_hash, lang, created_at) VALUES (?,?,?,?)")
    .bind(email, await hashPassword(password), lang, Date.now()).run();
  const user = { id: r.meta.last_row_id };
  await startSession(ctx, user.id);
  await sharing.track(ctx.env, ctx.request, user, ctx.deviceId);
  return json({ ok: true });
});
on("POST", "/login", async (ctx) => {
  await loadUser(ctx);
  if (await tooMany(ctx, "login", 20, 900e3)) return err("TOO_MANY_ATTEMPTS", 429);
  const b = await body(ctx);
  const u = await ctx.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(String(b.email || "").trim().toLowerCase()).first();
  if (!u || !(await verifyPassword(String(b.password || ""), u.password_hash))) return err("WRONG_LOGIN");
  if (u.banned) return err("SUSPENDED", 403);
  await startSession(ctx, u.id);
  await sharing.track(ctx.env, ctx.request, u, ctx.deviceId);
  await sharing.autoWarn(ctx.env, u);
  return json({ ok: true });
});
on("POST", "/logout", async (ctx) => {
  await loadUser(ctx);
  if (ctx.sid) await ctx.env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(ctx.sid).run();
  ctx.setCookies.push("sid=; Path=/; Max-Age=0");
  return json({ ok: true });
});

// ---------------- Public ----------------
on("GET", "/public", async (ctx) => json({
  brandName: C.brandName, supportEmail: C.supportEmail, whatsappNumber: C.whatsappNumber,
  companyName: C.companyName, companyAddress: C.companyAddress,
  plans: C.plans, products: C.products, paymentsReady: pay.paymentsReady(ctx.env),
}));

on("GET", "/me", auth, async (ctx) => {
  const { env, user: u } = ctx;
  await sharing.track(env, ctx.request, u, ctx.deviceId);
  await sharing.autoWarn(env, u);
  const warning = await env.DB.prepare("SELECT id, level, message, created_at FROM warnings WHERE user_id = ? AND acknowledged = 0 ORDER BY id DESC LIMIT 1").bind(u.id).first();
  const ready = (await env.DB.prepare("SELECT COUNT(*) n FROM api_endpoints WHERE enabled = 1").first()).n > 0;
  return json({
    email: u.email, isAdmin: isAdmin(env, u), plan: L.currentPlan(u), planExpiresAt: u.plan_expires_at,
    usage: await L.usageSummary(env, u), warning: warning || null, aiReady: ready,
  });
});
on("POST", "/warnings/:id/ack", auth, async (ctx) => {
  await ctx.env.DB.prepare("UPDATE warnings SET acknowledged = 1 WHERE id = ? AND user_id = ?").bind(ctx.params.id, ctx.user.id).run();
  return json({ ok: true });
});
on("POST", "/lang", auth, async (ctx) => {
  const b = await body(ctx);
  if (LANGS.includes(b.lang)) await ctx.env.DB.prepare("UPDATE users SET lang = ? WHERE id = ?").bind(b.lang, ctx.user.id).run();
  return json({ ok: true });
});

// ---------------- Conversations ----------------
on("GET", "/conversations", auth, async (ctx) => json((await ctx.env.DB.prepare(
  "SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100").bind(ctx.user.id).all()).results));
on("GET", "/conversations/:id", auth, async (ctx) => {
  const c = await ctx.env.DB.prepare("SELECT * FROM conversations WHERE id = ? AND user_id = ?").bind(ctx.params.id, ctx.user.id).first();
  if (!c) return err("NOT_FOUND", 404);
  const msgs = (await ctx.env.DB.prepare("SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id").bind(c.id).all()).results;
  return json({ id: c.id, title: c.title, messages: msgs });
});
on("DELETE", "/conversations/:id", auth, async (ctx) => {
  const c = await ctx.env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND user_id = ?").bind(ctx.params.id, ctx.user.id).first();
  if (c) await ctx.env.DB.batch([
    ctx.env.DB.prepare("DELETE FROM messages WHERE conversation_id = ?").bind(c.id),
    ctx.env.DB.prepare("DELETE FROM conversations WHERE id = ?").bind(c.id),
  ]);
  return json({ ok: true });
});

// ---------------- Chat (streams with Server-Sent Events) ----------------
on("POST", "/chat", auth, async (ctx) => {
  const { env, user: u } = ctx;
  const b = await body(ctx);
  const text = String(b.message || "").trim();
  if (!text) return err("EMPTY");
  if (text.length > C.maxInputChars) return err("TOO_LONG", 400, { max: C.maxInputChars });
  const t = Date.now();
  const recent = (await env.DB.prepare("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND role = 'user' AND created_at > ?").bind(u.id, t - 60e3).first()).n;
  if (recent >= C.maxMessagesPerMinute) return err("TOO_FAST", 429);
  const allow = await L.allowance(env, u);
  if (!allow.ok) return err(allow.code, 402, { upgrade: true });

  let conv = b.conversationId
    ? await env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND user_id = ?").bind(b.conversationId, u.id).first() : null;
  if (!conv) {
    const r = await env.DB.prepare("INSERT INTO conversations (user_id, title, created_at, updated_at) VALUES (?,?,?,?)").bind(u.id, text.slice(0, 60), t, t).run();
    conv = { id: r.meta.last_row_id };
  }
  const history = (await env.DB.prepare("SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?")
    .bind(conv.id, C.historyMessages).all()).results.reverse();
  await env.DB.prepare("INSERT INTO messages (conversation_id, user_id, role, content, created_at) VALUES (?,?,?,?,?)").bind(conv.id, u.id, "user", text, t).run();
  const hard = difficultyScore(text, history.length) >= C.hardQuestionScore;

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter(), enc = new TextEncoder();
  const send = (o) => writer.write(enc.encode(`data: ${JSON.stringify(o)}\n\n`)).catch(() => {});

  ctx.waitUntil((async () => {
    let answer = "";
    const save = (epId) => env.DB.batch([
      env.DB.prepare("INSERT INTO messages (conversation_id, user_id, role, content, endpoint_id, created_at) VALUES (?,?,?,?,?,?)").bind(conv.id, u.id, "assistant", answer, epId, Date.now()),
      env.DB.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").bind(Date.now(), conv.id),
    ]);
    try {
      await send({ conversationId: conv.id });
      const r = await ai.route(env, {
        userId: u.id, tiers: allow.tiers, hard,
        messages: [...history, { role: "user", content: text }],
        onDelta: (d) => { answer += d; return send({ delta: d }); },
      });
      await L.recordUsage(env, u, r.endpoint, hard, r.cost);
      await save(r.endpoint.id);
      await send({ done: true, usage: await L.usageSummary(env, u) });
    } catch (e) {
      if (e.partial && answer) { await L.recordUsage(env, u, e.endpoint, hard, 0); await save(e.endpoint.id); }
      console.error("chat failed:", e.code || e.message);
      await send({ code: e.code === "NO_AI" ? "NO_AI" : "BUSY" });
    } finally { await writer.close().catch(() => {}); }
  })());

  return new Response(readable, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
});

// ---------------- Payments ----------------
on("POST", "/pay/create", auth, async (ctx) => {
  const b = await body(ctx);
  const product = C.products.find((p) => p.id === b.productId);
  if (!product) return err("UNKNOWN_PRODUCT");
  if (!pay.paymentsReady(ctx.env)) return err("PAY_FAILED", 503);
  try { return json(await pay.createPayment(ctx.env, ctx.user, product, baseUrl(ctx), `${C.plans[product.plan].name} ${product.days}d`)); }
  catch (e) { console.error("payment:", e.message); return err("PAY_FAILED", 502); }
});
on("GET", "/pay/status/:orderId", auth, async (ctx) => {
  const p = await ctx.env.DB.prepare("SELECT order_id, status, product_id, user_id FROM payments WHERE order_id = ?").bind(ctx.params.orderId).first();
  if (!p || p.user_id !== ctx.user.id) return err("NOT_FOUND", 404);
  return json({ order_id: p.order_id, status: p.status, product_id: p.product_id });
});
on("POST", "/pay/webhook", async (ctx) => {
  try { await pay.handleWebhook(ctx.env, await ctx.request.text(), ctx.request.headers.get("x-nowpayments-sig")); return json({ ok: true }); }
  catch (e) { console.error("webhook:", e.message); return json({ error: e.message }, 400); }
});

// ================= ADMIN (English only) =================
const toolName = (id) => (C.tools.find((t) => t.id === id) || {}).name || id;

on("GET", "/admin/overview", admin, async (ctx) => {
  const DB = ctx.env.DB, ms = L.monthStart();
  const one = (sql, ...a) => DB.prepare(sql).bind(...a).first();
  const revenueMonth = (await one("SELECT COALESCE(SUM(amount_usd),0) s FROM payments WHERE status='paid' AND paid_at >= ?", ms)).s;
  const aiCostMonth = (await one("SELECT COALESCE(SUM(cost_usd),0) s FROM api_calls WHERE created_at >= ?", ms)).s;
  const split = await one("SELECT COUNT(*) n, COALESCE(SUM(hard),0) hard FROM usage_log WHERE created_at >= ?", ms);
  return json({
    users: (await one("SELECT COUNT(*) n FROM users")).n,
    activePaid: (await one("SELECT COUNT(*) n FROM users WHERE plan_expires_at > ?", Date.now())).n,
    revenueMonth, aiCostMonth, profitMonth: revenueMonth - aiCostMonth,
    revenueTotal: (await one("SELECT COALESCE(SUM(amount_usd),0) s FROM payments WHERE status='paid'")).s,
    messagesToday: (await one("SELECT COUNT(*) n FROM usage_log WHERE created_at >= ?", L.dayStart())).n,
    messagesMonth: split.n, hardMonth: split.hard,
    suspects: (await sharing.suspects(ctx.env, ctx.env.ADMIN_EMAIL)).length,
    byTool: (await DB.prepare(`SELECT tool, tier, COUNT(*) n, COALESCE(SUM(cost_usd),0) cost FROM usage_log WHERE created_at >= ? GROUP BY tool, tier ORDER BY n DESC`).bind(ms).all()).results
      .map((r) => ({ ...r, toolName: toolName(r.tool) })),
  });
});

const cleanEndpoint = (b) => ({
  name: String(b.name || "").trim().slice(0, 80), tool: String(b.tool || ""), base_url: String(b.base_url || "").trim(),
  model: String(b.model || "").trim(), tier: ["standard", "advanced", "pro"].includes(b.tier) ? b.tier : "standard",
  is_free: b.is_free ? 1 : 0, price_in: Math.max(0, Number(b.price_in) || 0), price_out: Math.max(0, Number(b.price_out) || 0),
  priority: Math.round(Number(b.priority) || 0), enabled: b.enabled === false || b.enabled === 0 ? 0 : 1,
});
// Key prefixes that tell us which company a key belongs to.
const KEY_HOSTS = [
  { prefix: "sk-or-", host: "openrouter.ai", name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { prefix: "sk-ant-", host: "api.anthropic.com", name: "Anthropic (Claude)", url: "https://api.anthropic.com/v1" },
  { prefix: "gsk_", host: "api.groq.com", name: "Groq", url: "https://api.groq.com/openai/v1" },
  { prefix: "xai-", host: "api.x.ai", name: "xAI (Grok)", url: "https://api.x.ai/v1" },
  { prefix: "AIza", host: "generativelanguage.googleapis.com", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
];
function keyMismatch(key, baseUrl) {
  if (!key) return null;
  const k = KEY_HOSTS.find((x) => key.startsWith(x.prefix));
  if (k && !baseUrl.includes(k.host)) return `This looks like ${/^[AEIOU]/.test(k.name) ? "an" : "a"} ${k.name} key. Set the Base URL to ${k.url}`;
  if (!k && key.startsWith("sk-") && !baseUrl.includes("api.openai.com") && !baseUrl.includes("localhost"))
    return "This looks like an OpenAI key. Set the Base URL to https://api.openai.com/v1";
  return null;
}
const validEndpoint = (e, key) => (!e.name || !e.model) ? "Name and model are required."
  : /[@\s]/.test(e.model) ? `"${e.model}" is not a model ID (your browser may have filled in your email). Example: gpt-5-mini, llama-3.3-70b-versatile, openrouter/free`
  : !C.tools.some((t) => t.id === e.tool) ? "Pick an AI tool."
  : !/^https?:\/\//.test(e.base_url) ? "Base URL must start with https://"
  : keyMismatch(key, e.base_url);

on("GET", "/admin/apis", admin, async (ctx) => {
  const DB = ctx.env.DB, ms = L.monthStart(), day = Date.now() - 86400e3;
  const eps = (await DB.prepare("SELECT * FROM api_endpoints ORDER BY tool, priority, id").all()).results;
  const stats = (await DB.prepare(`SELECT endpoint_id,
      SUM(created_at >= ?1) calls24, SUM(ok = 1 AND created_at >= ?1) ok24,
      SUM(created_at >= ?2) callsMonth, SUM(hard = 1 AND ok = 1 AND created_at >= ?2) hardMonth,
      COALESCE(SUM(CASE WHEN created_at >= ?2 THEN cost_usd END),0) costMonth,
      COALESCE(SUM(CASE WHEN created_at >= ?2 THEN COALESCE(input_tokens,0) + COALESCE(output_tokens,0) END),0) tokensMonth
    FROM api_calls WHERE created_at >= ?3 GROUP BY endpoint_id`).bind(day, ms, Math.min(day, ms)).all()).results;
  const lastErrs = (await DB.prepare(`SELECT endpoint_id, error, MAX(created_at) created_at FROM api_calls WHERE ok = 0 GROUP BY endpoint_id`).all()).results;
  const t = Date.now();
  const apis = [];
  for (const e of eps) {
    let key = "••••"; try { key = mask(await decrypt(ctx.env, e.api_key_enc)); } catch {}
    const { api_key_enc, ...rest } = e;
    apis.push({ ...rest, key, toolName: toolName(e.tool),
      health: e.cooldown_until > t ? { state: "cooldown", until: e.cooldown_until } : { state: e.fail_count ? "unstable" : "ok", fails: e.fail_count },
      stats: { ...(stats.find((s) => s.endpoint_id === e.id) || {}), lastError: lastErrs.find((x) => x.endpoint_id === e.id) || null } });
  }
  return json({ apis, tools: C.tools });
});
on("POST", "/admin/apis", admin, async (ctx) => {
  const b = await body(ctx), e = cleanEndpoint(b);
  const bad = (!b.api_key ? "API key is required." : null) || validEndpoint(e, String(b.api_key).trim());
  if (bad) return json({ error: bad }, 400);
  const r = await ctx.env.DB.prepare(`INSERT INTO api_endpoints (name, tool, base_url, api_key_enc, model, tier, is_free, price_in, price_out, priority, enabled, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(e.name, e.tool, e.base_url, await encrypt(ctx.env, String(b.api_key).trim()), e.model, e.tier,
    e.is_free, e.price_in, e.price_out, e.priority, e.enabled, Date.now()).run();
  return json({ ok: true, id: r.meta.last_row_id });
});
on("PUT", "/admin/apis/:id", admin, async (ctx) => {
  const cur = await ctx.env.DB.prepare("SELECT * FROM api_endpoints WHERE id = ?").bind(ctx.params.id).first();
  if (!cur) return json({ error: "Not found" }, 404);
  const b = await body(ctx), e = cleanEndpoint({ ...cur, ...b });
  const bad = validEndpoint(e, b.api_key ? String(b.api_key).trim() : null);
  if (bad) return json({ error: bad }, 400);
  const key = b.api_key ? await encrypt(ctx.env, String(b.api_key).trim()) : cur.api_key_enc;
  await ctx.env.DB.prepare(`UPDATE api_endpoints SET name=?, tool=?, base_url=?, api_key_enc=?, model=?, tier=?, is_free=?, price_in=?, price_out=?, priority=?, enabled=?, fail_count=0, cooldown_until=0 WHERE id=?`)
    .bind(e.name, e.tool, e.base_url, key, e.model, e.tier, e.is_free, e.price_in, e.price_out, e.priority, e.enabled, cur.id).run();
  return json({ ok: true });
});
on("DELETE", "/admin/apis/:id", admin, async (ctx) => {
  await ctx.env.DB.prepare("DELETE FROM api_endpoints WHERE id = ?").bind(ctx.params.id).run();
  return json({ ok: true });
});
on("POST", "/admin/apis/:id/test", admin, async (ctx) => {
  const ep = await ctx.env.DB.prepare("SELECT * FROM api_endpoints WHERE id = ?").bind(ctx.params.id).first();
  if (!ep) return json({ error: "Not found" }, 404);
  try { return json(await ai.testEndpoint(ctx.env, ep)); }
  catch (e) { return json({ ok: false, error: String(e.message).slice(0, 300) }); }
});

on("GET", "/admin/users", admin, async (ctx) => {
  const ms = L.monthStart(), win = Date.now() - C.sharing.windowHours * 3600e3;
  const q = `%${String(ctx.url.searchParams.get("q") || "").toLowerCase()}%`;
  return json((await ctx.env.DB.prepare(`SELECT u.id, u.email, u.plan, u.plan_expires_at, u.banned, u.lang, u.created_at,
      (SELECT COUNT(*) FROM usage_log l WHERE l.user_id = u.id AND l.created_at >= ?1) msgs,
      (SELECT COALESCE(SUM(cost_usd),0) FROM usage_log l WHERE l.user_id = u.id AND l.created_at >= ?1) cost,
      (SELECT COUNT(DISTINCT ip) FROM user_access a WHERE a.user_id = u.id AND a.last_seen >= ?2) ips,
      (SELECT COUNT(DISTINCT device_id) FROM user_access a WHERE a.user_id = u.id AND a.last_seen >= ?2) devices,
      (SELECT COUNT(*) FROM warnings w WHERE w.user_id = u.id AND w.level = 'yellow') yellow_cards
    FROM users u WHERE lower(u.email) LIKE ?3 ORDER BY cost DESC, u.id DESC LIMIT 200`).bind(ms, win, q).all()).results);
});
on("GET", "/admin/sharing", admin, async (ctx) => json({ rules: C.sharing, suspects: await sharing.suspects(ctx.env, ctx.env.ADMIN_EMAIL) }));
on("GET", "/admin/users/:id/access", admin, async (ctx) => json({
  access: await sharing.accessLog(ctx.env, ctx.params.id),
  warnings: (await ctx.env.DB.prepare("SELECT level, message, auto, acknowledged, created_at FROM warnings WHERE user_id = ? ORDER BY id DESC").bind(ctx.params.id).all()).results,
}));
on("POST", "/admin/users/:id/card", admin, async (ctx) => {
  const DB = ctx.env.DB, id = ctx.params.id;
  if (!(await DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first())) return json({ error: "Not found" }, 404);
  const b = await body(ctx);
  const level = b.level === "red" ? "red" : "yellow";
  const msg = String(b.message || "").trim() || (level === "yellow" ? "@yellow_card" : "@red_card");
  const stmts = [DB.prepare("INSERT INTO warnings (user_id, level, message, created_at) VALUES (?,?,?,?)").bind(id, level, msg, Date.now()),
    DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id)];
  if (level === "red") stmts.push(DB.prepare("UPDATE users SET banned = 1 WHERE id = ?").bind(id));
  await DB.batch(stmts);
  return json({ ok: true });
});
on("POST", "/admin/users/:id", admin, async (ctx) => {
  const DB = ctx.env.DB, b = await body(ctx);
  const u = await DB.prepare("SELECT id FROM users WHERE id = ?").bind(ctx.params.id).first();
  if (!u) return json({ error: "Not found" }, 404);
  if (typeof b.banned === "boolean") await DB.prepare("UPDATE users SET banned = ? WHERE id = ?").bind(b.banned ? 1 : 0, u.id).run();
  const p = C.products.find((x) => x.id === b.grantProductId);
  if (p) {
    await DB.prepare("INSERT INTO payments (user_id, order_id, method, product_id, amount_usd, status, created_at, paid_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(u.id, `M${u.id}${randomHex(5)}`, "manual", p.id, 0, "paid", Date.now(), Date.now()).run();
    await pay.extendPlan(ctx.env, u.id, p);
  }
  return json({ ok: true });
});
on("GET", "/admin/payments", admin, async (ctx) => json((await ctx.env.DB.prepare(`SELECT p.id, u.email, p.method, p.product_id, p.amount_usd, p.status, p.order_id, p.created_at, p.paid_at
  FROM payments p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 100`).all()).results));
