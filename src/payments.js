// USDT on BNB Smart Chain (BEP-20) through NOWPayments.
// The pass activates when NOWPayments calls our webhook with a confirmed payment.
import C from "./config.js";
import { hmacHex, safeEqual, randomHex } from "./util.js";

const NOW = "https://api.nowpayments.io/v1";
const mock = (env) => env.MOCK_PAY === "1";

export const paymentsReady = (env) => mock(env) || !!(env.NOWPAYMENTS_API_KEY && env.NOWPAYMENTS_IPN_SECRET);

export async function extendPlan(env, userId, product) {
  const u = await env.DB.prepare("SELECT plan_expires_at FROM users WHERE id = ?").bind(userId).first();
  const start = Math.max(Date.now(), u?.plan_expires_at || 0);
  await env.DB.prepare("UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?")
    .bind(product.plan, start + product.days * 86400e3, userId).run();
}

export async function markPaid(env, orderId) {
  // Atomic: only the first confirmation flips pending → paid and extends the pass.
  const r = await env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE order_id = ? AND status != 'paid'")
    .bind(Date.now(), orderId).run();
  if (!r.meta.changes) return;
  const p = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ?").bind(orderId).first();
  await extendPlan(env, p.user_id, C.products.find((x) => x.id === p.product_id));
}

export async function createPayment(env, user, product, baseUrl, label) {
  const orderId = `U${user.id}${product.id.replace(/[^a-z0-9]/gi, "")}${randomHex(5)}`;
  await env.DB.prepare("INSERT INTO payments (user_id, order_id, method, product_id, amount_usd, created_at) VALUES (?,?,?,?,?,?)")
    .bind(user.id, orderId, "usdt_bsc", product.id, product.priceUsd, Date.now()).run();
  if (mock(env)) { await markPaid(env, orderId); return { url: `${baseUrl}/app?order=${orderId}`, orderId }; }

  const res = await fetch(`${NOW}/invoice`, {
    method: "POST",
    headers: { "x-api-key": env.NOWPAYMENTS_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      price_amount: product.priceUsd, price_currency: "usd", pay_currency: C.nowpaymentsPayCurrency,
      order_id: orderId, order_description: `${C.brandName} — ${label}`,
      ipn_callback_url: `${baseUrl}/api/pay/webhook`,
      success_url: `${baseUrl}/app?order=${orderId}`, cancel_url: `${baseUrl}/app?cancelled=1`,
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.invoice_url) throw new Error(`NOWPayments ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
  await env.DB.prepare("UPDATE payments SET gateway_ref = ? WHERE order_id = ?").bind(String(j.id || ""), orderId).run();
  return { url: j.invoice_url, orderId };
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.keys(v).sort().reduce((o, k) => ((o[k] = sortKeys(v[k])), o), {});
  return v;
}
export async function handleWebhook(env, rawBody, signature) {
  const body = JSON.parse(rawBody);
  if (!mock(env)) {
    const expected = await hmacHex(env.NOWPAYMENTS_IPN_SECRET || "", JSON.stringify(sortKeys(body)));
    if (!signature || !safeEqual(signature, expected)) throw new Error("Bad signature");
  }
  const s = body.payment_status;
  if (s === "finished" || s === "confirmed") return markPaid(env, body.order_id);
  if (["failed", "expired", "refunded", "partially_paid"].includes(s)) {
    await env.DB.prepare("UPDATE payments SET status = ? WHERE order_id = ? AND status = 'pending'").bind(s, body.order_id).run();
  }
}
