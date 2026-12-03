// All /api/* routes (Cloudflare Pages Function).
import C from "../../src/config.js";
import { json, err, cookies, randomHex, hashPassword, verifyPassword, encrypt, decrypt, mask, clientIp } from "../../src/util.js";
import * as L from "../../src/limits.js";
import * as ai from "../../src/ai.js";
import * as pay from "../../src/payments.js";
import * as sharing from "../../src/sharing.js";
import { difficultyScore } from "../../src/difficulty.js";
import { LANGS } from "../../src/i18n.js";
import { SCHEMA, MIGRATIONS } from "../../src/schema.js";
import { emailReady, sendEmail, confirmEmail } from "../../src/email.js";
import { providerFromKey, modelCandidates } from "../../src/models.js";

// Creates the database tables automatically the first time (nothing to run by hand).
let schemaReady = null;
function ensureSchema(env) {
  if (!env.DB) throw new Error("Database not connected: add the D1 binding named DB (see README).");
  if (!schemaReady) schemaReady = (async () => {
    await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
    for (const m of MIGRATIONS) { try { await env.DB.prepare(m).run(); } catch { /* already applied */ } }
  })().catch((e) => { schemaReady = null; throw e; });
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
      return err("SERVER_ERROR", 500, { error: String(e.message || e).slice(0, 200) });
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
  const lang = LANGS.includes(b.lang) ? b.lang : "en";
  const needsVerify = emailReady(ctx.env);
  const token = needsVerify ? randomHex(24) : null;
  const r = await ctx.env.DB.prepare("INSERT INTO users (email, password_hash, lang, email_verified, verify_token, verify_sent_at, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(email, await hashPassword(password), lang, needsVerify ? 0 : 1, token, needsVerify ? Date.now() : null, Date.now()).run();
  const user = { id: r.meta.last_row_id };
  await startSession(ctx, user.id);
  await sharing.track(ctx.env, ctx.request, user, ctx.deviceId);
  let emailSent = false;
  if (needsVerify) {
    try { await sendEmail(ctx.env, { to: email, ...confirmEmail(lang, `${baseUrl(ctx)}/api/verify?token=${token}`) }); emailSent = true; }
    catch (e) { console.error("confirmation email failed:", e.message); }
  }
  return json({ ok: true, verify: needsVerify, emailSent });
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

// ---------------- Email confirmation ----------------
on("GET", "/verify", async (ctx) => {
  const token = ctx.url.searchParams.get("token") || "";
  const r = /^[a-f0-9]{48}$/.test(token)
    ? await ctx.env.DB.prepare("UPDATE users SET email_verified = 1, verify_token = NULL WHERE verify_token = ?").bind(token).run() : null;
  return Response.redirect(`${baseUrl(ctx)}/app?${r && r.meta.changes ? "verified=1" : "verify=invalid"}`, 302);
});
on("POST", "/verify/resend", async (ctx) => {
  const u = await loadUser(ctx);
  if (!u) return err("LOGIN_REQUIRED", 401);
  if (u.email_verified) return json({ ok: true, already: true });
  if (u.verify_sent_at && Date.now() - u.verify_sent_at < 60e3) return err("WAIT", 429);
  const token = u.verify_token || randomHex(24);
  await ctx.env.DB.prepare("UPDATE users SET verify_token = ?, verify_sent_at = ? WHERE id = ?").bind(token, Date.now(), u.id).run();
  try { await sendEmail(ctx.env, { to: u.email, ...confirmEmail(u.lang || "en", `${baseUrl(ctx)}/api/verify?token=${token}`) }); }
  catch (e) { console.error("resend email failed:", e.message); return err("EMAIL_FAILED", 502, { error: e.message.slice(0, 300) }); }
  return json({ ok: true });
});

// ---------------- Promo codes ----------------
const PLAN_RANK = { free: 0, basic: 1, plus: 2 };
on("POST", "/promo/redeem", auth, async (ctx) => {
  const { env, user: u } = ctx, DB = env.DB;
  if (!u.email_verified) return err("EMAIL_NOT_VERIFIED", 403);
  if (await tooMany(ctx, "promo", 10, 3600e3)) return err("TOO_MANY_ATTEMPTS", 429);
  const code = String((await body(ctx)).code || "").trim().toUpperCase();
  const p = code ? await DB.prepare("SELECT * FROM promo_codes WHERE code = ? AND active = 1").bind(code).first() : null;
  if (!p) return err("PROMO_INVALID");
  if (p.expires_at && p.expires_at < Date.now()) return err("PROMO_EXPIRED");
  if (await DB.prepare("SELECT 1 FROM promo_redemptions WHERE code_id = ? AND user_id = ?").bind(p.id, u.id).first()) return err("PROMO_USED");
  // Count the use only if there is still room (safe even if two people redeem at the same moment).
  const take = await DB.prepare("UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ? AND (max_uses = 0 OR used_count < max_uses)").bind(p.id).run();
  if (!take.meta.changes) return err("PROMO_LIMIT");
  try { await DB.prepare("INSERT INTO promo_redemptions (code_id, user_id, created_at) VALUES (?,?,?)").bind(p.id, u.id, Date.now()).run(); }
  catch { await DB.prepare("UPDATE promo_codes SET used_count = used_count - 1 WHERE id = ?").bind(p.id).run(); return err("PROMO_USED"); }
  // Add the free days to the customer's current plan (Basic for people with no plan yet).
  const cur = L.currentPlan(u);
  const plan = cur === "free" ? "basic" : cur;
  await pay.extendPlan(env, u.id, { plan, days: p.days });
  await DB.prepare("INSERT INTO payments (user_id, order_id, method, product_id, amount_usd, status, created_at, paid_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind(u.id, `P${u.id}${randomHex(5)}`, "promo", `${p.code} (+${p.days}d ${plan})`, 0, "paid", Date.now(), Date.now()).run();
  return json({ ok: true, days: p.days, plan });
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
    emailVerified: !!u.email_verified, hadPass: u.plan !== "free" && !!u.plan_expires_at,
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
  if (!u.email_verified) return err("EMAIL_NOT_VERIFIED", 403);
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

// ---- AI APIs (simple: pick the AI, paste the key; the system does the rest) ----
const toolById = (id) => C.tools.find((t) => t.id === id);

on("GET", "/admin/apis", admin, async (ctx) => {
  const DB = ctx.env.DB, ms = L.monthStart(), ds = L.dayStart();
  const eps = (await DB.prepare("SELECT * FROM api_endpoints ORDER BY is_free DESC, id").all()).results;
  const stats = (await DB.prepare(`SELECT endpoint_id,
      SUM(ok = 1 AND created_at >= ?1) okToday, SUM(ok = 1 AND created_at >= ?2) okMonth,
      COALESCE(SUM(CASE WHEN created_at >= ?2 THEN cost_usd END),0) costMonth
    FROM api_calls WHERE created_at >= ?2 GROUP BY endpoint_id`).bind(ds, ms).all()).results;
  const lastErrs = (await DB.prepare("SELECT endpoint_id, error, MAX(created_at) created_at FROM api_calls WHERE ok = 0 GROUP BY endpoint_id").all()).results;
  const apis = [];
  for (const e of eps) {
    let key = "••••"; try { key = mask(await decrypt(ctx.env, e.api_key_enc)); } catch {}
    const s = stats.find((x) => x.endpoint_id === e.id) || {};
    apis.push({
      id: e.id, name: e.name, tool: e.tool, toolName: (toolById(e.tool) || {}).name || e.tool, model: e.model, key,
      free: !!e.is_free, fails: e.fail_count, avgMs: e.avg_ms,
      status: e.fail_count >= C.failuresBeforeCooldown ? "dead" : e.fail_count > 0 ? "errors" : "ok",
      today: s.okToday || 0, month: s.okMonth || 0, costMonth: s.costMonth || 0,
      lastError: e.fail_count > 0 ? (lastErrs.find((x) => x.endpoint_id === e.id) || null) : null,
    });
  }
  return json({ apis, tools: C.tools.map(({ id, name }) => ({ id, name })), deadAfter: C.failuresBeforeCooldown });
});

// Add: detect the provider from the key, find a model that answers, save it only if it works.
on("POST", "/admin/apis", admin, async (ctx) => {
  const b = await body(ctx);
  const key = String(b.api_key || "").trim().replace(/^Bearer\s+/i, "");
  if (!key) return json({ error: "Paste the API key." }, 400);
  if (/\s/.test(key) || key.includes("@")) return json({ error: "That doesn't look like an API key. Copy it again from the provider's website." }, 400);
  let toolId = String(b.tool || "");
  const detected = providerFromKey(key);
  const switched = detected && detected !== toolId;
  if (detected) toolId = detected;
  const tool = toolById(toolId);
  if (!tool) return json({ error: "Pick an AI." }, 400);
  const dup = (await ctx.env.DB.prepare("SELECT api_key_enc FROM api_endpoints WHERE tool = ?").bind(tool.id).all()).results;
  for (const d of dup) { try { if ((await decrypt(ctx.env, d.api_key_enc)) === key) return json({ error: "This key is already added." }, 400); } catch {} }

  const enc = await encrypt(ctx.env, key);
  const { models, listStatus } = await modelCandidates(tool.id, tool.baseUrl, key);
  if (listStatus === 401 || listStatus === 403)
    return json({ error: `${tool.name} rejected this key (it's wrong, deleted or has no access). Create a new key on the provider's website and paste it again.` }, 400);
  let lastErr = "";
  const tried = [];
  for (const model of models) {
    const ep = { id: 0, tool: tool.id, base_url: tool.baseUrl, api_key_enc: enc, model };
    try {
      const r = await ai.testEndpoint(ctx.env, ep);
      const name = String(b.name || "").trim().slice(0, 80) || tool.name;
      const res = await ctx.env.DB.prepare(`INSERT INTO api_endpoints (name, tool, base_url, api_key_enc, model, tier, is_free, price_in, price_out, priority, enabled, avg_ms, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,0,1,?,?)`).bind(name, tool.id, tool.baseUrl, enc, model, tool.free ? "standard" : "advanced",
        tool.free ? 1 : 0, tool.price[0], tool.price[1], r.firstTokenMs, Date.now()).run();
      return json({ ok: true, id: res.meta.last_row_id, model, tool: tool.name, switched, firstTokenMs: r.firstTokenMs });
    } catch (e) {
      lastErr = String(e.message);
      tried.push(`${model}: ${lastErr.slice(0, 120)}`);
      if (/HTTP 40[13]/.test(lastErr)) break; // key problem: other models won't help
    }
  }
  console.error("add api failed", tool.id, tried);
  return json({ error: friendlyError(lastErr, tool.name), details: tried }, 400);
});

function friendlyError(m, toolName) {
  return friendlyText(m, toolName) + (m ? ` [${m.slice(0, 160)}]` : "");
}
function friendlyText(m, toolName) {
  if (/HTTP 401|HTTP 403|incorrect api key|invalid api key|unauthorized/i.test(m)) return `${toolName} rejected this key (wrong, deleted or no access). Create a new key and try again.`;
  if (/HTTP 402|insufficient|quota|billing|credit/i.test(m)) return `This ${toolName} account has no credit left or reached its limit. Add credit, or use a free AI (Groq, OpenRouter, Gemini).`;
  if (/HTTP 429|rate/i.test(m)) return `${toolName} says too many requests right now. Wait a minute and try again.`;
  if (/timed out/i.test(m)) return `${toolName} didn't answer in time. Try again in a minute.`;
  return `This key didn't work with ${toolName}. Details: ${m.slice(0, 160)}`;
}

on("DELETE", "/admin/apis/:id", admin, async (ctx) => {
  await ctx.env.DB.prepare("DELETE FROM api_endpoints WHERE id = ?").bind(ctx.params.id).run();
  return json({ ok: true });
});
// Test: success resets the error count; each failure adds one (5 in a row = "Not working").
on("POST", "/admin/apis/:id/test", admin, async (ctx) => {
  const ep = await ctx.env.DB.prepare("SELECT * FROM api_endpoints WHERE id = ?").bind(ctx.params.id).first();
  if (!ep) return json({ error: "Not found" }, 404);
  try {
    const r = await ai.testEndpoint(ctx.env, ep);
    await ctx.env.DB.prepare("UPDATE api_endpoints SET fail_count = 0, cooldown_until = 0 WHERE id = ?").bind(ep.id).run();
    return json(r);
  } catch (e) {
    const fails = ep.fail_count + 1;
    await ctx.env.DB.batch([
      ctx.env.DB.prepare("UPDATE api_endpoints SET fail_count = ?, cooldown_until = ? WHERE id = ?")
        .bind(fails, fails >= C.failuresBeforeCooldown ? Date.now() + C.cooldownMinutes * 60e3 : 0, ep.id),
      ctx.env.DB.prepare("INSERT INTO api_calls (endpoint_id, ok, error, created_at) VALUES (?,0,?,?)").bind(ep.id, String(e.message).slice(0, 300), Date.now()),
    ]);
    return json({ ok: false, error: friendlyError(String(e.message), (toolById(ep.tool) || {}).name || ep.tool) });
  }
});

on("POST", "/admin/test-email", admin, async (ctx) => {
  if (!emailReady(ctx.env)) return json({ ok: false, error: "RESEND_API_KEY is not set in Cloudflare (Settings → Variables and Secrets), or the site wasn't redeployed after adding it." });
  try {
    await sendEmail(ctx.env, { to: ctx.user.email, ...confirmEmail("en", `${baseUrl(ctx)}/app`) });
    return json({ ok: true, to: ctx.user.email, from: ctx.env.EMAIL_FROM || `${C.brandName} <no-reply@aipropass.online>` });
  } catch (e) { return json({ ok: false, error: e.message }); }
});
// Admin: confirm a customer's email by hand (if their email never arrives).
on("POST", "/admin/users/:id/verify", admin, async (ctx) => {
  await ctx.env.DB.prepare("UPDATE users SET email_verified = 1, verify_token = NULL WHERE id = ?").bind(ctx.params.id).run();
  return json({ ok: true });
});

on("GET", "/admin/promos", admin, async (ctx) => json((await ctx.env.DB.prepare("SELECT * FROM promo_codes ORDER BY id DESC").all()).results));
on("POST", "/admin/promos", admin, async (ctx) => {
  const b = await body(ctx);
  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return json({ error: "Code must be 3–30 letters or numbers (no spaces)." }, 400);
  const days = Math.round(Number(b.days) || 0);
  if (days < 1 || days > 3650) return json({ error: "Free days must be between 1 and 3650." }, 400);
  const plan = "any"; // free days go to whatever plan the customer has
  const maxUses = Math.max(0, Math.round(Number(b.max_uses) || 0));
  const expires = b.expires ? Date.parse(b.expires + "T23:59:59Z") : null;
  if (await ctx.env.DB.prepare("SELECT 1 FROM promo_codes WHERE code = ?").bind(code).first()) return json({ error: "This code already exists." }, 400);
  await ctx.env.DB.prepare("INSERT INTO promo_codes (code, plan, days, max_uses, expires_at, created_at) VALUES (?,?,?,?,?,?)")
    .bind(code, plan, days, maxUses, Number.isFinite(expires) ? expires : null, Date.now()).run();
  return json({ ok: true });
});
on("POST", "/admin/promos/:id", admin, async (ctx) => {
  const b = await body(ctx);
  await ctx.env.DB.prepare("UPDATE promo_codes SET active = ? WHERE id = ?").bind(b.active ? 1 : 0, ctx.params.id).run();
  return json({ ok: true });
});
on("DELETE", "/admin/promos/:id", admin, async (ctx) => {
  await ctx.env.DB.prepare("DELETE FROM promo_codes WHERE id = ?").bind(ctx.params.id).run();
  return json({ ok: true });
});

on("GET", "/admin/users", admin, async (ctx) => {
  const ms = L.monthStart(), win = Date.now() - C.sharing.windowHours * 3600e3;
  const q = `%${String(ctx.url.searchParams.get("q") || "").toLowerCase()}%`;
  return json((await ctx.env.DB.prepare(`SELECT u.id, u.email, u.plan, u.plan_expires_at, u.banned, u.lang, u.created_at, u.email_verified,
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
