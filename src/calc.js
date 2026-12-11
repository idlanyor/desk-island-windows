// Calculator + unit converter for the launcher. Hand-written parser (no eval).
// Accepts Indonesian number style (1.250.000,5) as well as 1250000.5,
// ×/x/÷/:, ^, %, sqrt()/akar(), "15% dari 250000", "100000 + 10%",
// and conversions like "5 km ke mil", "30 c to f", "2 gb ke mb".

const fmt = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 10 });

/** "1.250.000,5" → 1250000.5, "1.5" → 1.5, "1,5" → 1.5, "1.234" → 1234 (thousands) */
export function parseNumber(s) {
  s = s.trim();
  if (!/^\d[\d.,]*$/.test(s) && !/^[.,]\d+$/.test(s)) return NaN;
  if (s.includes(",")) {
    // comma = decimal separator, dots = thousands
    return Number(s.replace(/\./g, "").replace(",", "."));
  }
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, "")); // 1.234.567
  return Number(s);
}

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[\d.,]/.test(c)) {
      let j = i;
      while (j < src.length && /[\d.,]/.test(src[j])) j++;
      // A comma followed by a space is a list separator, not a decimal: stop there.
      const raw = src.slice(i, j).replace(/[.,]$/, "");
      const n = parseNumber(raw);
      if (Number.isNaN(n)) return null;
      tokens.push({ t: "num", v: n });
      i += raw.length;
      continue;
    }
    const word = /^(sqrt|akar)/i.exec(src.slice(i));
    if (word) { tokens.push({ t: "fn", v: "sqrt" }); i += word[0].length; continue; }
    if ("+-*/^%()".includes(c)) { tokens.push({ t: c }); i++; continue; }
    return null; // anything else: not a calculation
  }
  return tokens;
}

/** Recursive-descent evaluation. `%` after a number makes it a percentage. */
function evaluate(tokens) {
  let pos = 0;
  const peek = () => tokens[pos]?.t;
  const eat = (t) => (peek() === t ? tokens[pos++] : null);

  function primary() {
    const tok = tokens[pos];
    if (!tok) throw 0;
    if (tok.t === "num") { pos++; return tok.v; }
    if (tok.t === "(") {
      pos++;
      const v = expr();
      if (!eat(")")) throw 0;
      return v;
    }
    if (tok.t === "fn") {
      pos++;
      if (!eat("(")) throw 0;
      const v = expr();
      if (!eat(")")) throw 0;
      return Math.sqrt(v);
    }
    throw 0;
  }
  // returns { v, pct }
  function postfix() {
    const v = primary();
    if (eat("%")) return { v, pct: true };
    return { v, pct: false };
  }
  function unary() {
    if (eat("-")) { const r = unary(); return { v: -r.v, pct: r.pct }; }
    if (eat("+")) return unary();
    return postfix();
  }
  function power() {
    const base = unary();
    if (eat("^")) {
      const e = power();
      return { v: Math.pow(base.pct ? base.v / 100 : base.v, e.pct ? e.v / 100 : e.v), pct: false };
    }
    return base;
  }
  function term() {
    let left = power();
    let v = left.pct ? left.v / 100 : left.v;
    let single = true;
    for (;;) {
      if (eat("*")) { const r = power(); v *= r.pct ? r.v / 100 : r.v; single = false; }
      else if (eat("/")) { const r = power(); v /= r.pct ? r.v / 100 : r.v; single = false; }
      else break;
    }
    // Keep "10%" as a percentage when it stands alone in this term (for a + b%).
    return single && left.pct ? { v: left.v, pct: true } : { v, pct: false };
  }
  function expr() {
    const first = term();
    let v = first.pct ? first.v / 100 : first.v;
    for (;;) {
      if (eat("+")) { const r = term(); v = r.pct ? v * (1 + r.v / 100) : v + r.v; }
      else if (eat("-")) { const r = term(); v = r.pct ? v * (1 - r.v / 100) : v - r.v; }
      else break;
    }
    return v;
  }

  const v = expr();
  if (pos !== tokens.length) throw 0;
  return v;
}

// ---------- units ----------
const UNITS = {
  // length → metres
  mm: ["len", 0.001], cm: ["len", 0.01], m: ["len", 1], meter: ["len", 1], km: ["len", 1000],
  in: ["len", 0.0254], inch: ["len", 0.0254], inci: ["len", 0.0254], ft: ["len", 0.3048], kaki: ["len", 0.3048],
  yd: ["len", 0.9144], mi: ["len", 1609.344], mil: ["len", 1609.344], mile: ["len", 1609.344],
  // mass → grams
  mg: ["mass", 0.001], g: ["mass", 1], gram: ["mass", 1], ons: ["mass", 100], kg: ["mass", 1000],
  ton: ["mass", 1e6], lb: ["mass", 453.59237], pon: ["mass", 453.59237], oz: ["mass", 28.349523125],
  // data → bytes (binary, like Windows)
  b: ["data", 1], kb: ["data", 1024], mb: ["data", 1024 ** 2], gb: ["data", 1024 ** 3], tb: ["data", 1024 ** 4],
  // time → seconds
  s: ["time", 1], detik: ["time", 1], menit: ["time", 60], min: ["time", 60], jam: ["time", 3600], h: ["time", 3600],
  hari: ["time", 86400], minggu: ["time", 604800], week: ["time", 604800],
  // temperature: handled separately
  c: ["temp", "c"], "°c": ["temp", "c"], celsius: ["temp", "c"], f: ["temp", "f"], "°f": ["temp", "f"],
  fahrenheit: ["temp", "f"], k: ["temp", "k"], kelvin: ["temp", "k"],
};

function toCelsius(v, u) { return u === "c" ? v : u === "f" ? ((v - 32) * 5) / 9 : v - 273.15; }
function fromCelsius(v, u) { return u === "c" ? v : u === "f" ? (v * 9) / 5 + 32 : v + 273.15; }

function convert(input) {
  const m = /^(-?[\d.,]+)\s*([a-z°]+)\s*(?:ke|to|in|=|->|jadi)\s*([a-z°]+)$/i.exec(input.trim());
  if (!m) return null;
  const n = m[1].startsWith("-") ? -parseNumber(m[1].slice(1)) : parseNumber(m[1]);
  const from = UNITS[m[2].toLowerCase()];
  const to = UNITS[m[3].toLowerCase()];
  if (Number.isNaN(n) || !from || !to || from[0] !== to[0]) return null;
  const value = from[0] === "temp" ? fromCelsius(toCelsius(n, from[1]), to[1]) : (n * from[1]) / to[1];
  const rounded = Math.round(value * 1e6) / 1e6;
  return { value: rounded, text: `${fmt.format(rounded)} ${m[3]}`, expr: `${fmt.format(n)} ${m[2]} → ${m[3]}` };
}

/**
 * @returns {{value:number, text:string, expr:string} | null}  null when the input is not a calculation
 */
export function calculate(input) {
  let s = input.trim().replace(/^=/, "").trim();
  if (!s) return null;

  const conv = convert(s);
  if (conv) return conv;

  // "15% dari 250000" / "15% of 250000"
  const pctOf = /^([\d.,]+)\s*%\s*(?:dari|of)\s*([\d.,]+)$/i.exec(s);
  if (pctOf) {
    const v = (parseNumber(pctOf[1]) / 100) * parseNumber(pctOf[2]);
    if (!Number.isFinite(v)) return null;
    return { value: v, text: fmt.format(v), expr: s };
  }

  s = s.replace(/[×xX]/g, "*").replace(/[÷:]/g, "/").replace(/\*\*/g, "^");
  if (!/[+\-*/^%]|sqrt|akar/i.test(s)) return null; // a lone number isn't a calculation
  const tokens = tokenize(s);
  if (!tokens || tokens.length < 2) return null;
  try {
    const v = evaluate(tokens);
    if (!Number.isFinite(v)) return null;
    const r = Math.round(v * 1e10) / 1e10;
    return { value: r, text: fmt.format(r), expr: input.trim() };
  } catch {
    return null;
  }
}
