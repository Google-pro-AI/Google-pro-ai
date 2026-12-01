import C from "./config.js";

export function currentPlan(u) {
  if (u.plan !== "free" && u.plan_expires_at && u.plan_expires_at > Date.now()) return u.plan;
  return "free";
}
export function dayStart() { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); }
export function monthStart() { const d = new Date(); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0); return d.getTime(); }
const isTrial = (plan) => plan === "free" && C.trialIsLifetime;

// One query returns everything needed for limits.
async function counts(env, u, plan) {
  const d = isTrial(plan) ? 0 : dayStart(), m = isTrial(plan) ? 0 : monthStart();
  return env.DB.prepare(`SELECT
      COALESCE(SUM(created_at >= ?1), 0) daily,
      COALESCE(SUM(tier = 'advanced' AND created_at >= ?2), 0) advanced,
      COALESCE(SUM(tier = 'pro' AND created_at >= ?2), 0) pro
    FROM usage_log WHERE user_id = ?3 AND created_at >= ?4`).bind(d, m, u.id, Math.min(d, m)).first();
}

// What the customer sees: only the daily (or trial) message count.
export async function usageSummary(env, u) {
  const plan = currentPlan(u), c = await counts(env, u, plan);
  return { plan, used: c.daily, limit: C.plans[plan].daily, period: isTrial(plan) ? "trial" : "day" };
}

// Internal: can the user send a message, and which levels may answer it?
export async function allowance(env, u) {
  const plan = currentPlan(u), p = C.plans[plan], c = await counts(env, u, plan);
  if (c.daily >= p.daily) return { ok: false, code: isTrial(plan) ? "LIMIT_TRIAL" : "LIMIT_DAILY" };
  const tiers = ["standard"];
  if (c.advanced < p.advanced) tiers.push("advanced");
  if (c.pro < p.pro) tiers.push("pro");
  return { ok: true, tiers };
}

export async function recordUsage(env, u, ep, hard, cost) {
  await env.DB.prepare("INSERT INTO usage_log (user_id, endpoint_id, tool, tier, hard, cost_usd, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(u.id, ep.id, ep.tool, ep.tier, hard ? 1 : 0, cost, Date.now()).run();
}
