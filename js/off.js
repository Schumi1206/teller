// Open Food Facts: verpackte Produkte online nachschlagen (per Barcode oder Name).
// Daten: Open Food Facts, Open Database License (ODbL) – https://world.openfoodfacts.org
// Die Werte stammen von Freiwilligen (meist abgetippt von der Verpackung) und sind nicht amtlich geprüft.
// Gefundene Produkte speichert die App lokal; danach sind sie auch offline in der Suche.

const API = 'https://world.openfoodfacts.org';
const SEARCH = 'https://search.openfoodfacts.org/search';
const FIELDS = [
  'code', 'product_name', 'product_name_de', 'brands', 'quantity', 'serving_size',
  'nutriments', 'categories_tags', 'countries_tags',
];
const TIMEOUT_MS = 12000;

export const ATTRIBUTION = 'Open Food Facts (ODbL)';

/** Prüfziffer für EAN-8, UPC-A (12), EAN-13 und GTIN-14. */
export function validBarcode(code) {
  const s = String(code || '').replace(/\s/g, '');
  if (!/^(\d{8}|\d{12,14})$/.test(s)) return false;
  const digits = s.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  // von rechts: Gewicht 3, 1, 3, 1, …
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += digits[i] * w;
  return (10 - (sum % 10)) % 10 === check;
}

async function getJSON(url, signal) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Open Food Facts antwortet mit HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
    signal?.removeEventListener('abort', onAbort);
  }
}

const num = (v) => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

function parseAmount(text) {
  // "30 g", "75 gram", "250ml", "1,5 l", "2 x 125 g" -> { value, unit }
  const m = String(text || '').toLowerCase().replace(',', '.')
    .match(/(\d+(?:\.\d+)?)\s*(kg|kilogramm?|g|gr|gramm?e?s?|ml|cl|l|liter|litre)\b/);
  if (!m) return null;
  const v = Number(m[1]);
  const u = m[2];
  if (u.startsWith('k')) return { value: v * 1000, unit: 'g' };
  if (u.startsWith('g')) return { value: v, unit: 'g' };
  if (u === 'ml') return { value: v, unit: 'ml' };
  if (u === 'cl') return { value: v * 10, unit: 'ml' };
  return { value: v * 1000, unit: 'ml' }; // l, liter, litre
}

// Marke: Produkt-API liefert "Marke A, Marke B", die Suche eine Liste wie ["xx:Red Bull"] oder ["xx:ja-naturlich"].
function brandOf(b) {
  let first = Array.isArray(b) ? b[0] : String(b || '').split(',')[0];
  first = String(first || '').replace(/^[a-z]{2}:/, '').trim();
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(first)) first = first.replace(/-/g, ' '); // Schlagwort-Form
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : '';
}

/**
 * Plausibilitätsprüfung Energie. Open-Food-Facts-Daten sind von Hand erfasst; Tippfehler kommen vor
 * (z. B. Red Bull 90162602: 463 kcal, aber 194 kJ ≈ 46 kcal). kJ und kcal werden gegeneinander und gegen
 * die Atwater-Faktoren (4 kcal/g Protein und Kohlenhydrate, 9 kcal/g Fett) geprüft.
 */
export function checkEnergy(kcal, kj, pr, f, ch) {
  const fromKJ = kj !== null ? kj / 4.184 : null;
  const macro = pr !== null && f !== null && ch !== null ? 4 * pr + 4 * ch + 9 * f : null;
  const differ = (a, b, rel = 0.2, abs = 8) => Math.abs(a - b) > Math.max(abs, rel * Math.max(a, b));
  let k = kcal;
  let warn = '';
  if (k === null && fromKJ !== null) k = fromKJ;
  else if (k !== null && fromKJ !== null && differ(k, fromKJ)) {
    // Welcher Wert stimmt? Der, der besser zu den Nährstoffen passt; ohne Nährstoffe bleibt kcal.
    const pick = macro === null || Math.abs(k - macro) <= Math.abs(fromKJ - macro) ? k : fromKJ;
    if (pick !== k) warn = `Energie korrigiert: Packungsdaten widersprüchlich (${Math.round(k)} kcal, aber ${Math.round(kj)} kJ ≈ ${Math.round(fromKJ)} kcal)`;
    else warn = `Energieangaben widersprüchlich (kcal und kJ passen nicht zusammen) – bitte mit der Packung vergleichen`;
    k = pick;
  }
  // Nur grobe Prüfung gegen die Nährstoffe: Alkohol (7 kcal/g), Ballaststoffe (2 kcal/g) und
  // Zuckeralkohole (2,4 kcal/g) erklären auch deutliche Abweichungen, z. B. bei Bier oder Kaugummi.
  if (!warn && k !== null && macro !== null && Math.abs(k - macro) > 50 && (k > 2 * macro || k < 0.5 * macro)) {
    warn = `Energie passt nicht zu den Nährstoffen (${Math.round(k)} kcal angegeben, rechnerisch ca. ${Math.round(macro)} kcal) – bitte mit der Packung vergleichen`;
  }
  if (k !== null && k > 950) {
    warn = 'Energieangabe unplausibel (über 950 kcal/100 g) – bitte mit der Packung vergleichen';
  }
  return { k: k === null ? null : Math.round(k * 10) / 10, warn };
}

/** Rohdaten -> einheitliches Format (Werte pro 100 g bzw. 100 ml). */
export function normalize(p) {
  if (!p || !p.code) return null;
  const n = p.nutriments || {};
  let sa = num(n.salt_100g);
  if (sa === null && num(n.sodium_100g) !== null) sa = Math.round(num(n.sodium_100g) * 2.5 * 100) / 100;
  const pr = num(n.proteins_100g);
  const f = num(n.fat_100g);
  const ch = num(n.carbohydrates_100g);
  const { k, warn } = checkEnergy(num(n['energy-kcal_100g']), num(n['energy-kj_100g']) ?? num(n.energy_100g), pr, f, ch);
  // Mikronährstoffe stehen bei OFF in Gramm pro 100 g -> mg bzw. µg (meist nicht angegeben -> null)
  const micro = (key, factor) => {
    const v = num(n[`${key}_100g`]);
    return v === null ? null : Math.round(v * factor * 100) / 100;
  };
  const per100 = {
    k, pr, f, sf: num(n['saturated-fat_100g']), ch, su: num(n.sugars_100g), fi: num(n.fiber_100g), sa,
    mg: micro('magnesium', 1e3), zn: micro('zinc', 1e3), vd: micro('vitamin-d', 1e6), ca: micro('calcium', 1e3),
    fe: micro('iron', 1e3), io: micro('iodine', 1e6), b12: micro('vitamin-b12', 1e6),
    fo: micro('vitamin-b9', 1e6) ?? micro('folates', 1e6),
  };
  const qty = parseAmount(p.quantity);
  const serving = parseAmount(p.serving_size);
  const cats = Array.isArray(p.categories_tags) ? p.categories_tags : [];
  const liquid = qty?.unit === 'ml' || serving?.unit === 'ml' || cats.includes('en:beverages');
  const unit = liquid ? 'ml' : 'g';
  // Portion: Angabe auf der Packung, sonst kleine Packung, sonst 100
  let portion = serving?.value || (qty && qty.value <= 500 ? qty.value : 100);
  portion = Math.max(5, Math.min(1000, Math.round(portion)));
  const name = String(p.product_name_de || p.product_name || '').trim();
  const brand = brandOf(p.brands);
  const missing = ['k', 'pr', 'f', 'ch'].filter((x) => per100[x] === null);
  return {
    code: String(p.code),
    name: name || 'Unbenanntes Produkt',
    brand,
    quantity: String(p.quantity || '').trim(),
    unit,
    portion,
    per100,
    complete: missing.length === 0,
    missing,
    austria: Array.isArray(p.countries_tags) && p.countries_tags.includes('en:austria'),
    warn,
  };
}

/** Produkt per Barcode. Liefert normalisiertes Produkt oder null. */
export async function byBarcode(code, { signal } = {}) {
  const c = String(code).replace(/\s/g, '');
  if (!validBarcode(c)) return null;
  const data = await getJSON(`${API}/api/v2/product/${c}?fields=${FIELDS.join(',')}&lc=de`, signal);
  if (!data || data.status === 0 || !data.product) return null;
  return normalize({ code: c, ...data.product });
}

async function searchOnce(q, limit, signal) {
  const url = `${SEARCH}?q=${encodeURIComponent(q)}&page_size=${limit * 2}&langs=de,en&fields=${FIELDS.join(',')}`;
  const data = await getJSON(url, signal);
  if (!data || !Array.isArray(data.hits)) throw new Error('Unerwartete Antwort der Open-Food-Facts-Suche');
  return data.hits;
}

/**
 * Freitextsuche (Name, Marke) über search.openfoodfacts.org.
 * Alle Wörter müssen vorkommen; findet das nichts, wird ohne das erste Wort (oft eine Handelsmarke,
 * die nicht erfasst ist) erneut gesucht – diese Treffer sind als `approx` markiert.
 */
export async function search(query, { signal, limit = 10 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  if (/^\d{8,14}$/.test(q)) {
    const p = await byBarcode(q, { signal });
    return p ? [p] : [];
  }
  let hits = await searchOnce(q, limit, signal);
  let approx = false;
  const words = q.split(/\s+/).filter((w) => w.length >= 3);
  if (!hits.length && words.length > 1) {
    hits = await searchOnce(words.slice(1).join(' '), limit, signal);
    approx = true;
  }
  const out = [];
  const seen = new Set();
  for (const h of hits) {
    const p = normalize(h);
    if (!p || seen.has(p.code) || p.per100.k === null) continue;
    seen.add(p.code);
    out.push({ ...p, approx });
  }
  // Vollständige Angaben zuerst, sonst Reihenfolge der Suche (Relevanz)
  out.sort((a, b) => b.complete - a.complete);
  return out.slice(0, limit);
}

/** Datensatz für den lokalen Lebensmittel-Speicher (store.customFoods). */
export function toFood(p) {
  const label = p.brand && !p.name.toLowerCase().includes(p.brand.toLowerCase()) ? `${p.name} (${p.brand})` : p.name;
  return {
    id: `off-${p.code}`,
    n: label + (p.quantity ? `, ${p.quantity}` : ''),
    u: p.unit,
    p: p.portion,
    c: 'Produkte (Open Food Facts)',
    ...p.per100,
    rec: false,
    src: 'OFF',
    warn: p.warn || '',
    code: p.code,
    brand: p.brand,
    saved: new Date().toISOString(),
  };
}
