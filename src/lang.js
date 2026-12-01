// Picks the website language from the visitor's country (Cloudflare tells us the country).
// Order: ?lang= in the URL → saved choice (cookie) → country → English.
import { LANGS } from "./i18n.js";

const BY_COUNTRY = {
  fr: ["FR", "MC", "LU", "SN", "CI", "CM", "ML", "BF", "NE", "TD", "GN", "BJ", "TG", "GA", "CG", "CD", "MG", "HT", "RE", "MQ", "GP", "GF", "PF", "NC", "DJ", "KM", "BI", "RW", "CF"],
  es: ["ES", "MX", "AR", "CO", "CL", "PE", "VE", "EC", "GT", "CU", "BO", "DO", "HN", "PY", "SV", "NI", "CR", "PA", "UY", "PR", "GQ"],
  tr: ["TR"],
  pt: ["PT", "BR", "AO", "MZ", "CV", "GW", "ST", "TL"],
  ar: ["SA", "AE", "EG", "IQ", "JO", "KW", "QA", "BH", "OM", "YE", "SY", "LB", "PS", "LY", "SD", "MR", "MA", "DZ", "TN"],
  ru: ["RU", "BY", "KZ", "KG", "TJ"],
};
const COUNTRY_LANG = {};
for (const [lang, list] of Object.entries(BY_COUNTRY)) list.forEach((c) => (COUNTRY_LANG[c] = lang));

// Countries where several of our languages are common: the browser's preference decides.
const MULTI = { MA: ["ar", "fr"], DZ: ["ar", "fr"], TN: ["ar", "fr"], LB: ["ar", "fr"], BE: ["fr"], CH: ["fr"], CA: ["fr"] };

function browserPrefers(request, options) {
  const al = (request.headers.get("Accept-Language") || "").toLowerCase();
  const prefs = al.split(",").map((p) => p.trim().slice(0, 2));
  return prefs.find((p) => options.includes(p)) || null;
}

export function detectLang(request, cookieLang) {
  const url = new URL(request.url);
  const q = url.searchParams.get("lang");
  if (LANGS.includes(q)) return { lang: q, save: true };
  if (LANGS.includes(cookieLang)) return { lang: cookieLang, save: false };
  const c = (request.headers.get("CF-IPCountry") || request.cf?.country || "").toUpperCase();
  let lang = "en";
  if (MULTI[c]) lang = browserPrefers(request, MULTI[c]) || COUNTRY_LANG[c] || "en";
  else if (COUNTRY_LANG[c]) lang = COUNTRY_LANG[c];
  return { lang, save: false };
}
