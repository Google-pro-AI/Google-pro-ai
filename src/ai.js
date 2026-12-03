// Hidden smart router. Customers never choose or see which AI answers.
//  - Easy questions: free APIs first, then cheapest, then fastest.
//  - Hard questions (see difficulty.js): strongest level the plan still has budget for,
//    then falls back down. If an API fails it moves to the next one silently.
import C from "./config.js";
import { decrypt } from "./util.js";

const RANK = { standard: 0, advanced: 1, pro: 2 };
const SYSTEM_PROMPT = `You are the ${C.brandName} AI assistant. Answer clearly, accurately and helpfully. ` +
  `Always reply in the same language the user writes in. ` +
  `If asked which AI or model you are, say you are the ${C.brandName} assistant, which uses a mix of leading AI models; do not name a specific model or company.`;

export async function enabledEndpoints(env) {
  return (await env.DB.prepare("SELECT * FROM api_endpoints WHERE enabled = 1").all()).results;
}

export function orderCandidates(list, tiers, hard) {
  const t = Date.now();
  const usable = list.filter((e) => tiers.includes(e.tier));
  const speed = (e) => e.avg_ms ?? 5000;
  const cmp = (a, b) => {
    if (hard && RANK[a.tier] !== RANK[b.tier]) return RANK[b.tier] - RANK[a.tier];  // strongest first
    if (a.is_free !== b.is_free) return b.is_free - a.is_free;                         // free first
    if (!hard && RANK[a.tier] !== RANK[b.tier]) return RANK[a.tier] - RANK[b.tier];   // cheapest first
    if (a.priority !== b.priority) return a.priority - b.priority;
    return speed(a) - speed(b);                                                         // fastest first
  };
  const ready = usable.filter((e) => e.cooldown_until <= t).sort(cmp);
  const cooling = usable.filter((e) => e.cooldown_until > t).sort(cmp); // last resort
  return [...ready, ...cooling];
}

// Builds the request body. Each provider has small differences:
//  - OpenAI's newer models refuse "max_tokens" and need "max_completion_tokens".
//  - "Thinking" models (Gemini 3, GPT-5, gpt-oss…) think before answering; we ask them to think briefly.
function requestBody(ep, messages, maxTokens) {
  const url = ep.base_url;
  const body = { model: ep.model, stream: true, messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages] };
  if (url.includes("api.openai.com")) {
    body.max_completion_tokens = maxTokens;
    if (/^(gpt-5|o\d)/.test(ep.model)) body.reasoning_effort = "low";
  } else body.max_tokens = maxTokens;
  if (url.includes("generativelanguage.googleapis.com") && /gemini-(3|[4-9])/.test(ep.model)) body.reasoning_effort = "low";
  if (url.includes("api.groq.com") && /gpt-oss/.test(ep.model)) body.reasoning_effort = "low";
  if (!url.includes("api.anthropic.com")) body.stream_options = { include_usage: true };
  return body;
}

// Calls one API. onDelta(text) receives the visible answer.
// test = true: only checks that the key + model work (any real reply counts, even "thinking").
async function callEndpoint(env, ep, messages, onDelta, opts = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timeoutMs = opts.test ? 30000 : C.firstTokenTimeoutMs;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let firstTokenMs = null, alive = false, outChars = 0, usage = null, finish = null;
  try {
    const res = await fetch(`${ep.base_url.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json", Authorization: `Bearer ${await decrypt(env, ep.api_key_enc)}`,
        "HTTP-Referer": "https://aipropass.online", "X-Title": C.brandName, // used by OpenRouter
      },
      body: JSON.stringify(requestBody(ep, messages, opts.maxTokens || C.maxOutputTokens)),
    });
    if (!res.ok) {
      const e = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      e.rateLimited = res.status === 429;
      throw e;
    }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new Error("API error: " + JSON.stringify(j.error).slice(0, 300));
        const ch = j.choices?.[0];
        const d = ch?.delta || {};
        if (d.reasoning || d.reasoning_content || d.content || ch?.finish_reason) {
          if (!alive) { alive = true; clearTimeout(timer); } // it's answering (maybe still thinking)
        }
        if (ch?.finish_reason) finish = ch.finish_reason;
        if (d.content) {
          if (firstTokenMs === null) firstTokenMs = Date.now() - started;
          outChars += d.content.length;
          await onDelta(d.content);
        }
        if (j.usage) usage = { input: j.usage.prompt_tokens || 0, output: j.usage.completion_tokens || 0 };
      }
    }
    if (opts.test && alive) firstTokenMs ??= Date.now() - started; // the key and model work
    if (firstTokenMs === null) throw new Error(finish === "length" ? "The model used all its tokens thinking and gave no answer" : "Empty answer from the API");
  } catch (e) {
    e.partial = !opts.test && firstTokenMs !== null;
    if (ctrl.signal.aborted && !alive) e.message = `Timed out (no answer in ${timeoutMs / 1000}s)`;
    throw e;
  } finally { clearTimeout(timer); }
  if (!usage) {
    const inChars = messages.reduce((s, m) => s + m.content.length, 0) + SYSTEM_PROMPT.length;
    usage = { input: Math.ceil(inChars / 4), output: Math.ceil(outChars / 4) };
  }
  return { ...usage, firstTokenMs, totalMs: Date.now() - started };
}

async function logCall(env, ep, userId, hard, ok, info) {
  const cost = ok && !ep.is_free ? (info.input * ep.price_in + info.output * ep.price_out) / 1e6 : 0;
  const t = Date.now();
  const stmts = [env.DB.prepare(`INSERT INTO api_calls (endpoint_id, user_id, ok, hard, first_token_ms, total_ms, input_tokens, output_tokens, cost_usd, error, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(ep.id, userId, ok ? 1 : 0, hard ? 1 : 0, info.firstTokenMs ?? null, info.totalMs ?? null,
    info.input ?? null, info.output ?? null, cost, info.error ?? null, t)];
  if (ok) {
    stmts.push(env.DB.prepare("UPDATE api_endpoints SET fail_count = 0, cooldown_until = 0, avg_ms = CASE WHEN avg_ms IS NULL THEN ?1 ELSE avg_ms * 0.8 + ?1 * 0.2 END WHERE id = ?2")
      .bind(info.firstTokenMs, ep.id));
  } else {
    const fails = ep.fail_count + 1;
    const until = info.rateLimited ? t + 60e3 : fails >= C.failuresBeforeCooldown ? t + C.cooldownMinutes * 60e3 : 0;
    stmts.push(env.DB.prepare("UPDATE api_endpoints SET fail_count = ?, cooldown_until = ? WHERE id = ?").bind(fails, until, ep.id));
  }
  await env.DB.batch(stmts);
  return cost;
}

// Tries APIs until one answers. Throws { code: "NO_AI" } if none is set up, or the last error.
export async function route(env, { userId, tiers, hard, messages, onDelta }) {
  const all = await enabledEndpoints(env);
  let list = orderCandidates(all, tiers, hard);
  if (!list.length) list = orderCandidates(all, ["standard", "advanced", "pro"], false); // budget used up: cheapest that exists
  if (!list.length) { const e = new Error("no api"); e.code = "NO_AI"; throw e; }
  let lastErr;
  for (const ep of list) {
    const t0 = Date.now();
    try {
      const r = await callEndpoint(env, ep, messages, onDelta);
      const cost = await logCall(env, ep, userId, hard, true, r);
      return { endpoint: ep, cost };
    } catch (e) {
      await logCall(env, ep, userId, hard, false, { error: String(e.message).slice(0, 300), totalMs: Date.now() - t0, rateLimited: e.rateLimited });
      lastErr = e;
      if (e.partial) { e.endpoint = ep; throw e; } // words already sent: can't switch mid-answer
    }
  }
  throw lastErr;
}

export async function testEndpoint(env, ep) {
  let text = "";
  const r = await callEndpoint(env, ep, [{ role: "user", content: "Say hello in one short sentence." }], (d) => { text += d; }, { test: true, maxTokens: 300 });
  return { ok: true, reply: text.slice(0, 100), firstTokenMs: r.firstTokenMs };
}
