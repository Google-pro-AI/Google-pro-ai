// Client-side translation helper. The server injects window.LANG and window.I18N.
window.t = function (key, vars) {
  let s = (window.I18N && window.I18N[key]) || key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  return s;
};
// Fills a <select> with the 7 languages; changing it saves the choice and reloads.
window.langSwitcher = function (select, onChange) {
  const names = window.LANG_NAMES || { en: "English" };
  select.innerHTML = Object.entries(names).map(([k, v]) => `<option value="${k}" ${k === window.LANG ? "selected" : ""}>${v}</option>`).join("");
  select.onchange = async () => {
    document.cookie = `lang=${select.value}; Path=/; Max-Age=31536000; SameSite=Lax`;
    if (onChange) { try { await onChange(select.value); } catch {} }
    const u = new URL(location.href); u.searchParams.delete("lang"); location.href = u.toString();
  };
};
window.fmtDate = (ms) => new Date(ms).toLocaleDateString(window.LANG === "ar" ? "ar" : window.LANG);
