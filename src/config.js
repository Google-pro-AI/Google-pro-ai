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
  // free: true = tried first for everyday questions. Paid ones answer hard questions
  // (and step in when free ones fail). price = $ per 1M tokens in/out, for cost stats.
  tools: [
    { id: "groq",       name: "Groq (free)",        baseUrl: "https://api.groq.com/openai/v1", free: true,  price: [0, 0] },
    { id: "openrouter", name: "OpenRouter (free)",  baseUrl: "https://openrouter.ai/api/v1",   free: true,  price: [0, 0] },
    { id: "gemini",     name: "Gemini",             baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", free: true, price: [0, 0] },
    { id: "chatgpt",    name: "ChatGPT (OpenAI)",   baseUrl: "https://api.openai.com/v1",      free: false, price: [0.25, 2] },
    { id: "claude",     name: "Claude (Anthropic)", baseUrl: "https://api.anthropic.com/v1",   free: false, price: [1, 5] },
    { id: "grok",       name: "Grok (xAI)",         baseUrl: "https://api.x.ai/v1",            free: false, price: [0.2, 0.5] },
    { id: "muse",       name: "Muse (Meta)",        baseUrl: "https://api.meta.ai/v1",         free: false, price: [1.25, 4.25] },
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
  failuresBeforeCooldown: 5,  // after 5 errors in a row an API shows "Not working"
  cooldownMinutes: 30,        // ...and is only retried every 30 minutes

  // ---------------- Abuse protection ----------------
  maxMessagesPerMinute: 10,
  maxInputChars: 6000,
  historyMessages: 12,
  maxOutputTokens: 4000,   // room for "thinking" models to think and still answer

  // ---------------- Account sharing ----------------
  // More devices than this within the window → automatic yellow warning.
  sharing: { windowHours: 24, maxDevices: 3 },

  // ---------------- Payments (NOWPayments, USDT on BSC) ----------------
  nowpaymentsPayCurrency: "usdtbsc",
};
