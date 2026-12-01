// Small helpers built on Web Crypto (works on Cloudflare Workers).
const enc = new TextEncoder();
const dec = new TextDecoder();

export const now = () => Date.now();
export const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export function randomHex(bytes = 16) { return hex(crypto.getRandomValues(new Uint8Array(bytes))); }

export function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- Passwords (PBKDF2-SHA256) ----------
const ITER = 100000;
async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256);
}
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(await pbkdf2(password, salt, ITER))}`;
}
export async function verifyPassword(password, stored) {
  const [, iter, salt, hash] = String(stored).split("$");
  if (!hash) return false;
  return safeEqual(b64(await pbkdf2(password, unb64(salt), Number(iter))), hash);
}

// ---------- Encryption for API keys (AES-256-GCM) ----------
const keyCache = new Map();
async function aesKey(secret) {
  if (!secret) throw new Error("ENCRYPTION_KEY is not set (Cloudflare → Settings → Variables and Secrets)");
  if (!keyCache.has(secret)) {
    const raw = await crypto.subtle.digest("SHA-256", enc.encode(secret));
    keyCache.set(secret, await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
  }
  return keyCache.get(secret);
}
export async function encrypt(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env.ENCRYPTION_KEY), enc.encode(text));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function decrypt(env, blob) {
  const [iv, ct] = blob.split(".");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(env.ENCRYPTION_KEY), unb64(ct)));
}
export const mask = (k) => (k.length <= 8 ? "••••" : k.slice(0, 4) + "••••" + k.slice(-4));

export async function hmacHex(secret, data, hash = "SHA-512") {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

// ---------- HTTP ----------
export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
}
export function err(code, status = 400, extra = {}) { return json({ code, ...extra }, status); }
export function cookies(request) {
  const out = {};
  (request.headers.get("Cookie") || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
export const clientIp = (request) => request.headers.get("CF-Connecting-IP") || "unknown";
export const country = (request) => request.headers.get("CF-IPCountry") || request.cf?.country || null;
