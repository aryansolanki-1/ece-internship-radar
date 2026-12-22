// Bump this value whenever matching rules change. A version change bypasses
// the source ETag once so existing listings are fetched and re-scored.
export const ECE_RULESET_VERSION = "2026-12-22-v3";
export const MIN_ECE_SCORE = 18;

// Terms are matched as whole words/phrases, not arbitrary substrings.
// Variants such as circuit/circuits and analog/analogue are listed explicitly.
export const ECE_RULES = [
  ["electrical engineering", 12],
  ["electrical engineer", 11],
  ["electrical systems", 9],
  ["electrical design", 9],
  ["electrical intern", 7],
  ["electrical co-op", 7],
  ["electronics", 9],
  ["electronic engineering", 10],
  ["computer engineering", 9],
  ["hardware", 9],
  ["embedded", 9],
  ["firmware", 9],
  ["fpga", 12],
  ["asic", 12],
  ["rtl", 10],
  ["pcb", 10],
  ["circuit design", 11],
  ["circuit", 8],
  ["circuits", 8],
  ["circuitry", 8],
  ["power systems", 12],
  ["power electronics", 12],
  ["power engineering", 11],
  ["electric grid", 9],
  ["grid systems", 8],
  ["energy systems", 7],
  ["semiconductor", 10],
  ["sram", 8],
  ["microelectronics", 10],
  ["radio frequency", 10],
  ["rf", 9],
  ["antenna", 9],
  ["analog", 9],
  ["analogue", 9],
  ["signal integrity", 11],
  ["signal processing", 7],
  ["hardware verification", 12],
  ["design verification", 10],
  ["fpga verification", 12],
  ["asic verification", 12],
  ["verification engineer", 9],
  ["verification", 4],
  ["avionics", 10],
  ["cellular", 8],
  ["controls", 6],
  ["controls engineering", 9],
  ["control systems", 8],
  ["controls systems", 8],
  ["automation", 6],
  ["robotics", 6],
  ["mechatronics", 9],
  ["photonics", 10],
  ["optics", 6],
  ["instrumentation", 8],
  ["design for test", 9],
  ["test engineering", 6],
  ["validation engineer", 8],
  ["validation engineering", 5],
  ["systems engineering", 4]
];

const NEGATIVE_RULES = [
  ["marketing", 4],
  ["human resources", 4],
  ["recruiting", 4],
  ["accounting", 4],
  ["sales intern", 3],
  ["business development", 3],
  ["product marketing", 3]
];

export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileWholeTerm(term) {
  return new RegExp(
    `(^|[^a-z0-9])${escapeRegExp(normalizeText(term))}(?=$|[^a-z0-9])`,
    "i"
  );
}

// Compile once at module startup rather than creating dozens of RegExp objects
// for every listing. This matters when the source feed contains thousands of rows.
const COMPILED_ECE_RULES = ECE_RULES.map(([term, weight]) => ({
  term,
  weight,
  expression: compileWholeTerm(term)
}));
const COMPILED_NEGATIVE_RULES = NEGATIVE_RULES.map(([term, penalty]) => ({
  term,
  penalty,
  expression: compileWholeTerm(term)
}));

export function matchesWholeTerm(haystack, term) {
  return compileWholeTerm(term).test(haystack);
}

export function scoreEceRole(record) {
  const title = normalizeText(record.title ?? record.job_title);
  const category = normalizeText(record.category ?? record.team ?? "");
  const description = normalizeText(record.description ?? record.job_description ?? "");
  const haystack = `${title} ${category} ${description}`;
  let points = 0;
  const tags = [];

  for (const rule of COMPILED_ECE_RULES) {
    if (rule.expression.test(haystack)) {
      points += rule.weight;
      tags.push(rule.term);
    }
  }

  for (const rule of COMPILED_NEGATIVE_RULES) {
    if (rule.expression.test(title)) points -= rule.penalty;
  }

  const score = Math.max(0, Math.min(100, points * 3));
  return { score, tags: [...new Set(tags)] };
}

export function isEceCandidate(record) {
  return scoreEceRole(record).score >= MIN_ECE_SCORE;
}
