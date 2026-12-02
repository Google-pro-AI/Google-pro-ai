// Picks a working model automatically, so the admin only pastes a key.
// 1) The key's prefix tells us the real provider (even if the wrong AI was selected).
// 2) We ask the provider for its model list and pick a good, cheap chat model.
// 3) The caller tests the candidates one by one and keeps the first that answers.

// Key prefix → provider id (longest prefixes first).
const KEY_PREFIXES = [
  ["sk-or-", "openrouter"], ["sk-ant-", "claude"], ["gsk_", "groq"], ["xai-", "grok"], ["AIza", "gemini"],
];
export function providerFromKey(key) {
  const hit = KEY_PREFIXES.find(([p]) => key.startsWith(p));
  return hit ? hit[1] : null;
}

// Preferred models per provider, best first. Each rule is a pattern; newest version wins.
const PREFER = {
  groq: [/^llama-3\.3-70b-versatile$/, /^openai\/gpt-oss-120b$/, /^llama-.*-versatile$/, /^openai\/gpt-oss/, /^llama/],
  openrouter: [], // uses the free router below
  gemini: [/^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash(-\d+)?$/, /^gemini-.*flash(?!.*(lite|image|tts|live|audio))/, /^gemini/],
  chatgpt: [/^gpt-[\d.]+-mini$/, /^gpt-[\d.]+-mini-\d/, /^gpt-4o-mini$/, /^gpt-[\d.]+$/],
  claude: [/^claude-haiku-[\d-]+$/, /haiku/, /sonnet/],
  grok: [/^grok-[\d.]+-fast(-non-reasoning)?$/, /^grok-.*fast/, /^grok-[\d.]+$/, /^grok/],
  muse: [/^muse-spark/, /^muse/],
};
const FALLBACK = {
  groq: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "llama-3.1-8b-instant"],
  openrouter: ["openrouter/free"],
  gemini: ["gemini-3.8-flash", "gemini-3-flash-preview", "gemini-2.5-flash"],
  chatgpt: ["gpt-5-mini", "gpt-4o-mini"],
  claude: ["claude-haiku-4-5"],
  grok: ["grok-4-fast", "grok-4"],
  muse: ["muse-spark-1.3"],
};
const EXCLUDE = /embed|tts|whisper|audio|image|vision-only|guard|moderation|realtime|transcri|search|dall-e|sora|live|speech|rerank|-instruct-|codex|computer-use|deep-research/i;

async function listModels(baseUrl, key, provider) {
  const headers = { Authorization: `Bearer ${key}` };
  if (provider === "claude") { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { headers, signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return { ids: [], status: r.status, text: (await r.text()).slice(0, 200) };
    const j = await r.json();
    return { ids: (j.data || j.models || []).map((m) => String(m.id || m.name || "").replace(/^models\//, "")).filter(Boolean) };
  } catch { return { ids: [] }; }
}

const newestFirst = (a, b) => b.localeCompare(a, "en", { numeric: true });

// Returns up to 4 model IDs to try, best first, plus any error from listing models.
export async function modelCandidates(provider, baseUrl, key) {
  const { ids, status, text } = await listModels(baseUrl, key, provider);
  const usable = ids.filter((id) => !EXCLUDE.test(id));
  const picked = [];
  for (const rule of PREFER[provider] || []) {
    for (const id of usable.filter((x) => rule.test(x)).sort(newestFirst)) if (!picked.includes(id)) picked.push(id);
    if (picked.length >= 3) break;
  }
  for (const id of FALLBACK[provider] || []) if (!picked.includes(id)) picked.push(id);
  return { models: picked.slice(0, 4), listStatus: status, listError: text };
}
