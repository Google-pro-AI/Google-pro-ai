// Decides whether a question is "hard" enough to deserve a stronger (paid) model.
// Simple, free and instant: no extra AI call. Each signal adds points; a question
// is hard when its score reaches config.hardQuestionScore.

const HARD_WORDS = [
  // English
  "step by step", "in detail", "detailed", "analyze", "analyse", "prove", "proof", "derive", "debug", "optimize",
  "refactor", "architecture", "algorithm", "compare", "pros and cons", "essay", "business plan", "strategy",
  "research", "calculate", "equation", "integral", "derivative", "statistics", "legal", "contract",
  // French
  "étape par étape", "en détail", "analyser", "analyse", "démontrer", "prouver", "optimiser", "comparer",
  "dissertation", "plan d'affaires", "calculer", "équation", "stratégie",
  // Spanish
  "paso a paso", "en detalle", "analizar", "demostrar", "optimizar", "comparar", "ensayo", "plan de negocios", "calcular", "ecuación", "estrategia",
  // Portuguese
  "passo a passo", "em detalhe", "analisar", "demonstrar", "otimizar", "redação", "plano de negócios", "equação", "estratégia",
  // Turkish
  "adım adım", "detaylı", "ayrıntılı", "analiz", "kanıtla", "optimize et", "karşılaştır", "makale", "iş planı", "hesapla", "denklem", "strateji",
  // Arabic
  "خطوة بخطوة", "بالتفصيل", "حلل", "تحليل", "أثبت", "برهن", "قارن", "مقال", "خطة عمل", "احسب", "معادلة", "استراتيجية",
  // Russian
  "пошагово", "подробно", "проанализ", "анализ", "докажи", "оптимизир", "сравни", "эссе", "бизнес-план", "вычисли", "уравнени", "стратеги",
];
const RETRY_WORDS = [
  "wrong", "incorrect", "not correct", "doesn't work", "does not work", "try again", "mistake",
  "faux", "incorrect", "ne marche pas", "erreur", "incorrecto", "no funciona", "error",
  "errado", "não funciona", "yanlış", "çalışmıyor", "hata", "خطأ", "غلط", "لا يعمل",
  "неправильно", "не работает", "ошибка",
];
const CODE_RE = /```|\b(function|def|class|import|return|const|let|var|public|SELECT|INSERT|#include)\b|[{};]\s*$|=>/m;
const MATH_RE = /[∫∑√π≤≥≠∞]|\b\d+\s*[\^*/]\s*\d+|\bx\s*[=+\-*/^]\s*\d/;

export function difficultyScore(text, historyLength = 0) {
  const t = text.toLowerCase();
  let score = 0;
  if (CODE_RE.test(text)) score += 2;
  if (MATH_RE.test(text)) score += 2;
  if (text.length > 600) score += 2;
  else if (text.length > 250) score += 1;
  if (HARD_WORDS.some((w) => t.includes(w))) score += 2;
  if (RETRY_WORDS.some((w) => t.includes(w)) && historyLength > 0) score += 3; // unhappy with the last answer
  if (historyLength >= 8) score += 1;
  return score;
}
