// Implied decimal odds beside a stored probability. Pure: no DOM, network or model imports.
// This display assumes one margin per market, spread over its outcomes in proportion to their
// probability, so the implied book probabilities of one market sum to 1 + margin. A probability p
// (0..1) with margin m (percent) therefore shows odds 1 / (p * (1 + m/100)); m = 0 is the fair price.
// The figure is context for a probability that is already on the page: it never replaces it, and a
// probability outside 0..1 gets no figure at all (a stored value is never clamped or repaired here).
export const ODDS_DEFAULTS = Object.freeze({mode: 'margin', result: 5, twoWay: 5, outright: 15});
export const ODDS_MODES = Object.freeze(['off', 'fair', 'margin']);
export const ODDS_CLASSES = Object.freeze(['result', 'twoWay', 'outright']);
export const ODDS_FLOOR = 1.01;
export const MARGIN_MAX = 50;
const P_TOLERANCE = 1.0000001;   // float noise on a probability of exactly 1 is not invalid; 1.01 is

// Decimal odds, or null when there is nothing honest to show. p is never clamped.
export function oddsOf(p, margin = 0) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0 || p > P_TOLERANCE) return null;
  const m = margin == null ? 0 : margin;
  if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) return null;
  return Math.max(ODDS_FLOOR, 1 / (p * (1 + m / 100)));
}

// The kind of figure decides the decimals from the ROUNDED value, so 9.996 reads 10.0 (not 10.00),
// 99.96 reads 100 and 999.6 reads 1000+: the boundaries sit at 9.995, 99.95 and 999.5.
export function formatOdds(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return '—';
  if (x >= 999.5) return '1000+';
  if (x >= 99.95) return String(Math.round(x));
  if (x >= 9.995) return x.toFixed(1);
  return x.toFixed(2);
}

const RESULT_KINDS = new Set(['result', '1x2', 'h1', 'a1', 'd', 'w', 'l', 'home', 'away', 'draw', 'loss', 'lose']);
const TWO_WAY_KINDS = new Set(['twoway', 'two_way', 'yes_no', 'cs', 'cs_h', 'cs_a', 'clean_sheet', 'over25', 'over_2_5', 'btts', 'advance', 'to_advance']);
const SEASON_KINDS = new Set(['outright', 'title', 'top4', 'top_half', 'europe', 'relegation', 'releg', 'reach', 'stage', 'ucl', 'uel', 'uecl', 'top8', 'out', 'mid']);
// 'result' is the match 1X2 only. A cup tie's "to advance" is a yes/no market and every
// season-long probability (the p_* fields too) is an outright. Anything else gets no figure.
export function marketClass(kind) {
  const k = String(kind ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (RESULT_KINDS.has(k)) return 'result';
  if (TWO_WAY_KINDS.has(k)) return 'twoWay';
  if (SEASON_KINDS.has(k) || k.startsWith('p_')) return 'outright';
  return null;
}

// Stored preferences come from localStorage or an imported file: anything unusable falls back to the default.
export function readOddsPrefs(raw) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const margin = (v, fallback) => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(MARGIN_MAX, Math.max(0, v)) * 100) / 100 : fallback;
  return {mode: ODDS_MODES.includes(o.mode) ? o.mode : ODDS_DEFAULTS.mode,
    result: margin(o.result, ODDS_DEFAULTS.result), twoWay: margin(o.twoWay, ODDS_DEFAULTS.twoWay), outright: margin(o.outright, ODDS_DEFAULTS.outright)};
}

const shownMargin = m => String(+m.toFixed(2));
// {text, title, odds, fair, margin, cls} for one probability, or null (mode off, unknown class, invalid p).
// `fair` mode shows 1 / p; `margin` mode shows the odds after the class's margin and the tooltip carries both.
export function oddsView(p, cls, prefs) {
  const prefs2 = readOddsPrefs(prefs);
  if (prefs2.mode === 'off' || !ODDS_CLASSES.includes(cls)) return null;
  const margin = prefs2.mode === 'fair' ? 0 : prefs2[cls];
  const fair = oddsOf(p, 0), shown = oddsOf(p, margin);
  if (fair == null || shown == null) return null;
  const percentage = (100 * p).toFixed(p < 0.0005 ? 3 : 1);
  const text = formatOdds(shown), base = 1 / p < ODDS_FLOOR
    ? 'Fair odds shown at the 1.01 minimum.' : `Fair odds ${formatOdds(fair)} (1 ÷ ${percentage}%).`;
  return {text, odds: shown, fair, margin, cls,
    title: prefs2.mode === 'fair' ? base : `${base} With a ${shownMargin(margin)}% margin: ${text}. The margin is spread in proportion to each outcome.`};
}
