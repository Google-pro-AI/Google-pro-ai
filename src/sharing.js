// Account-sharing detection: IPs + devices per account, automatic yellow warning.
import C from "./config.js";
import { clientIp, country } from "./util.js";

export const AUTO_WARNING = "@multi_device"; // translated in the app

export async function track(env, request, user, deviceId) {
  const t = Date.now();
  await env.DB.prepare(`INSERT INTO user_access (user_id, ip, device_id, user_agent, country, first_seen, last_seen, hits)
    VALUES (?,?,?,?,?,?,?,1)
    ON CONFLICT(user_id, ip, device_id) DO UPDATE SET last_seen = excluded.last_seen, hits = hits + 1, user_agent = excluded.user_agent`)
    .bind(user.id, clientIp(request), deviceId, (request.headers.get("User-Agent") || "").slice(0, 200), country(request), t, t).run();
}

const windowStart = () => Date.now() - C.sharing.windowHours * 3600e3;

// More than the allowed devices in the window → automatic yellow warning (max one per window).
export async function autoWarn(env, user) {
  const ws = windowStart();
  const r = await env.DB.prepare(`SELECT
      (SELECT COUNT(DISTINCT device_id) FROM user_access WHERE user_id = ?1 AND last_seen >= ?2) devices,
      (SELECT COUNT(*) FROM warnings WHERE user_id = ?1 AND auto = 1 AND created_at >= ?2) recent`).bind(user.id, ws).first();
  if (r.devices > C.sharing.maxDevices && !r.recent) {
    await env.DB.prepare("INSERT INTO warnings (user_id, level, message, auto, created_at) VALUES (?, 'yellow', ?, 1, ?)")
      .bind(user.id, AUTO_WARNING, Date.now()).run();
  }
}

export async function suspects(env, adminEmail) {
  return (await env.DB.prepare(`SELECT u.id, u.email, u.banned, u.plan, u.plan_expires_at,
      COUNT(DISTINCT a.ip) ips, COUNT(DISTINCT a.device_id) devices, COUNT(DISTINCT a.country) countries, MAX(a.last_seen) last_seen,
      (SELECT COUNT(*) FROM warnings w WHERE w.user_id = u.id AND w.level = 'yellow') yellow_cards
    FROM user_access a JOIN users u ON u.id = a.user_id
    WHERE a.last_seen >= ? AND u.email != ?
    GROUP BY u.id HAVING devices > ?
    ORDER BY devices DESC, ips DESC`).bind(windowStart(), (adminEmail || "").toLowerCase(), C.sharing.maxDevices).all()).results;
}

export async function accessLog(env, userId) {
  return (await env.DB.prepare(`SELECT ip, device_id, user_agent, country, first_seen, last_seen, hits
    FROM user_access WHERE user_id = ? ORDER BY last_seen DESC LIMIT 100`).bind(userId).all()).results;
}
