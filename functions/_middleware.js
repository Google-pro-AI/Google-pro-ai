// Translates every HTML page on the server before it reaches the visitor:
//  - picks the language (URL ?lang= → saved cookie → visitor's country → English)
//  - fills every element marked data-i18n="key" with the translated text
//  - sets <html lang dir> (Arabic is right-to-left) and gives the page its dictionary
import C from "../src/config.js";
import { T, RTL, LANG_NAMES, tr } from "../src/i18n.js";
import { detectLang } from "../src/lang.js";
import { cookies } from "../src/util.js";

export async function onRequest(context) {
  const res = await context.next();
  const type = res.headers.get("Content-Type") || "";
  if (!type.includes("text/html")) return res;
  if (new URL(context.request.url).pathname.startsWith("/admin")) return res; // admin stays in English

  const { lang, save } = detectLang(context.request, cookies(context.request).lang);
  const vars = { brand: C.brandName, daily: C.plans.basic.daily };
  const dict = {};
  for (const k of Object.keys(T.en)) dict[k] = tr(lang, k, { brand: C.brandName });

  const out = new HTMLRewriter()
    .on("html", { element(e) { e.setAttribute("lang", lang); e.setAttribute("dir", RTL.includes(lang) ? "rtl" : "ltr"); } })
    .on("[data-i18n]", { element(e) { e.setInnerContent(tr(lang, e.getAttribute("data-i18n"), vars), { html: true }); } })
    .on("[data-i18n-ph]", { element(e) { e.setAttribute("placeholder", tr(lang, e.getAttribute("data-i18n-ph"), vars)); } })
    .on("title", { element(e) { if (e.getAttribute("data-i18n-title") !== null) e.setInnerContent(tr(lang, e.getAttribute("data-i18n-title"), vars)); } })
    .on('meta[name="description"]', { element(e) { e.setAttribute("content", tr(lang, "meta.desc", vars)); } })
    .on("head", { element(e) {
      e.append(`<script>window.LANG=${JSON.stringify(lang)};window.LANG_NAMES=${JSON.stringify(LANG_NAMES)};window.I18N=${JSON.stringify(dict).replace(/</g, "\\u003c")};</script>`, { html: true });
    } })
    .transform(res);

  const headers = new Headers(out.headers);
  headers.set("Vary", "Cookie, CF-IPCountry");
  headers.set("Cache-Control", "no-store");
  if (save) headers.append("Set-Cookie", `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`);
  return new Response(out.body, { status: out.status, headers });
}
