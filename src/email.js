// Sends emails through Resend (resend.com). Needs the secret RESEND_API_KEY.
// If it isn't set, emails are skipped and new accounts are confirmed automatically,
// so the site keeps working while you set Resend up.
import C from "./config.js";
import { tr } from "./i18n.js";

export const emailReady = (env) => !!env.RESEND_API_KEY || env.MOCK_EMAIL === "1";

export async function sendEmail(env, { to, subject, html }) {
  if (env.MOCK_EMAIL === "1") { console.log("MOCK EMAIL to", to, subject, html.match(/href="([^"]+)"/)?.[1]); return; }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM || `${C.brandName} <no-reply@aipropass.online>`, to: [to], subject, html }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

export function confirmEmail(lang, link) {
  const t = (k) => tr(lang, k, { brand: C.brandName });
  const rtl = lang === "ar";
  return {
    subject: t("email.subject"),
    html: `<!DOCTYPE html><html lang="${lang}" dir="${rtl ? "rtl" : "ltr"}"><body style="margin:0;background:#f4f4f8;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:30px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:14px;padding:32px;text-align:${rtl ? "right" : "left"}">
<tr><td style="font-size:22px;font-weight:bold;color:#7c5cff;padding-bottom:18px">✦ ${C.brandName}</td></tr>
<tr><td style="font-size:20px;font-weight:bold;color:#111;padding-bottom:10px">${t("email.hello")}</td></tr>
<tr><td style="font-size:15px;color:#444;line-height:1.6;padding-bottom:24px">${t("email.body")}</td></tr>
<tr><td style="padding-bottom:24px"><a href="${link}" style="display:inline-block;background:#7c5cff;color:#ffffff;text-decoration:none;font-weight:bold;padding:14px 26px;border-radius:10px;font-size:16px">${t("email.button")}</a></td></tr>
<tr><td style="font-size:12px;color:#888;line-height:1.5;word-break:break-all">${t("email.link")}<br><a href="${link}" style="color:#7c5cff">${link}</a></td></tr>
<tr><td style="font-size:12px;color:#888;padding-top:18px">${t("email.ignore")}</td></tr>
</table></td></tr></table></body></html>`,
  };
}
