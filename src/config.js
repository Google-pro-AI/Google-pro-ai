// =====================================================================
//  AI Pro Pass — business settings. Edit, commit, push → Cloudflare redeploys.
//  AI API keys are added in the admin panel (/admin). Secrets go in
//  Cloudflare → Pages project → Settings → Variables and Secrets.
// =====================================================================

export default {
  brandName: "AI Pro Pass",
  supportEmail: "support@aipropass.online",
  whatsappNumber: "212600000000", // digits only, international format
  companyName: "Your Company Name",
  companyAddress: "Your business address",

  // AI providers you can attach APIs to (admin only — customers never see these).
  tools: [
    { id: "chatgpt", name: "ChatGPT", baseUrl: "https://api.openai.com/v1" },
    { id: "claude",  name: "Claude",  baseUrl: "https://api.anthropic.com/v1" },
    { id: "grok",    name: "Grok",    baseUrl: "https://api.x.ai/v1" },
    { id: "muse",    name: "Muse",    baseUrl: "https://api.meta.ai/v1" },
    { id: "gemini",  name: "Gemini",  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
    { id: "llama",   name: "Llama (Groq)", baseUrl: "https://api.groq.com/openai/v1" },
    { id: "other",   name: "Other / OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  ],

  // ---------------- Plans ----------------
  // daily     = max messages per day (fair use). Every message counts.
  // advanced  = per month: hard questions may be answered by Advanced APIs.
  // pro       = per month: the hardest questions may be answered by Pro APIs.
  // When a budget is used up, answers silently come from Standard/free APIs.
  plans: {
    free:  { name: "Free trial", daily: 15,  advanced: 3,   pro: 0  }, // trial: counted once in total
    basic: { name: "Basic",      daily: 150, advanced: 150, pro: 0  },
    plus:  { name: "Plus",       daily: 300, advanced: 500, pro: 50 },
  },
  trialIsLifetime: true,

  products: [
    { id: "basic_1m",  plan: "basic", days: 30,  priceUsd: 3 },
    { id: "plus_1m",   plan: "plus",  days: 30,  priceUsd: 7 },
    { id: "basic_12m", plan: "basic", days: 365, priceUsd: 30 },
  ],

  // ---------------- Smart routing ----------------
  // A question scoring at least this many points is "hard" and may use stronger APIs.
  // Raise it to save money, lower it for better quality. See src/difficulty.js.
  hardQuestionScore: 2,
  firstTokenTimeoutMs: 20000,
  failuresBeforeCooldown: 3,
  cooldownMinutes: 5,

  // ---------------- Abuse protection ----------------
  maxMessagesPerMinute: 10,
  maxInputChars: 6000,
  historyMessages: 12,
  maxOutputTokens: 2000,

  // ---------------- Account sharing ----------------
  // More devices than this within the window → automatic yellow warning.
  sharing: { windowHours: 24, maxDevices: 3 },

  // ---------------- Payments (NOWPayments, USDT on BSC) ----------------
  nowpaymentsPayCurrency: "usdtbsc",
};
