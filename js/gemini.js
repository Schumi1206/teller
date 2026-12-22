// Online-Fotoanalyse mit Google Gemini – über das Gratis-Kontingent der Gemini API (eigener Schlüssel).
//
// Ablauf (EINE Anfrage pro Foto, damit das Gratis-Kontingent lange reicht):
//  1. Foto + Anweisung + Liste aller Einträge der lokalen Nährwertdatenbank (id | Name) an Gemini.
//  2. Gemini antwortet mit JSON nach festem Schema: Komponenten, Mengen, gewählter Datenbank-Eintrag,
//     bei Markenprodukten ein Suchbegriff (und Barcode, falls vollständig lesbar), sonst eigene Schätzung.
//  3. Markenprodukte schlägt die App selbst in Open Food Facts nach (kostenlos).
//
// Kosten: Ohne verknüpftes Abrechnungskonto gibt es bei Google nur das Gratis-Kontingent. Ist es
// aufgebraucht, lehnt die API weitere Anfragen ab (HTTP 429) – die App zeigt das an.
// Der Schlüssel bleibt im Browser-Speicher dieses Geräts und geht nur an generativelanguage.googleapis.com.

import { allFoods } from './foods.js';
import * as off from './off.js';
import { imageForAI, PER100 } from './online.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const TIMEOUT = 60000; // pro Modell; überlastete Modelle hängen sonst minutenlang
const MAX_ATTEMPTS = 5; // höchstens so viele Modelle ausprobieren (Kontingent je Modell getrennt)
const TEST_TIMEOUT = 25000;

export class GeminiError extends Error {
  constructor(kind, message = '', { status = 0, retry = '' } = {}) {
    super(message || kind);
    this.name = 'GeminiError';
    this.kind = kind;
    this.status = status;
    this.retry = retry;
  }
}

// ---------------------------------------------------------------- HTTP
function classify(status, err) {
  const msg = String(err?.message || '');
  const details = Array.isArray(err?.details) ? err.details : [];
  const reasons = details.map((d) => d?.reason).filter(Boolean);
  const retry = details.find((d) => String(d?.['@type'] || '').endsWith('RetryInfo'))?.retryDelay || '';
  if (reasons.includes('API_KEY_INVALID') || /api key (not valid|expired|invalid)/i.test(msg)) return { kind: 'key', retry };
  if (/location is not supported|not (available|supported) in your (country|region)/i.test(msg)) return { kind: 'location', retry };
  if (status === 400 && /billing|free tier/i.test(msg)) return { kind: 'nofree', retry };
  if (status === 401 || status === 403) return { kind: 'permission', retry };
  if (status === 404) return { kind: 'notfound', retry };
  if (status === 429) {
    const viol = details.flatMap((d) => (Array.isArray(d?.violations) ? d.violations : []));
    if (/limit:\s*0\b/.test(msg)) return { kind: 'quota_zero', retry };
    if (viol.some((v) => /PerDay/i.test(String(v?.quotaId || ''))) || /per day/i.test(msg)) return { kind: 'quota_day', retry };
    return { kind: 'quota', retry };
  }
  if (status >= 500) return { kind: 'overloaded', retry };
  return { kind: 'bad', retry };
}

async function call(path, { key, body, signal, timeout = TIMEOUT }) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeout);
  let res;
  try {
    res = await fetch(`${API}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    if (signal?.aborted) throw new GeminiError('abort');
    if (timedOut) throw new GeminiError('timeout');
    throw new GeminiError('network', String(e?.message || e));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* kein JSON */
  }
  if (!res.ok) {
    const err = json?.error || {};
    const { kind, retry } = classify(res.status, err);
    throw new GeminiError(kind, String(err.message || `HTTP ${res.status}`), { status: res.status, retry });
  }
  return json;
}

// ---------------------------------------------------------------- Modelle
/**
 * Modelle sortieren: zuerst „Flash“ (stabil, neueste Version), dann „Flash-Lite“, dann Vorschau-Versionen.
 * Pro-Modelle und Spezialmodelle (Bild-/Audio-Erzeugung, Live, Einbettungen …) werden ausgelassen.
 */
export function rankModels(models) {
  const out = [];
  for (const m of models || []) {
    const id = String(m?.name || '').replace(/^models\//, '');
    if (!/^gemini-/.test(id) || !id.includes('flash')) continue;
    if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
    if (/image|tts|audio|live|embed|computer|robotic|native|learnlm|aqa|thinking|omni|pro\b/.test(id)) continue;
    const latest = /-latest$/.test(id);
    const lite = id.includes('lite');
    const preview = /preview|exp/.test(id);
    const version = parseFloat((id.match(/^gemini-(\d+(?:\.\d+)?)/) || [])[1]) || 0;
    const dated = /-\d{2,}/.test(id.replace(/^gemini-\d+(?:\.\d+)?/, ''));
    const group = (lite ? 2 : 0) + (preview ? 4 : 0) + (latest ? 1 : 0);
    out.push({ id, label: m.displayName || id, group, version, dated });
  }
  out.sort((a, b) => a.group - b.group || b.version - a.version || a.dated - b.dated || a.id.length - b.id.length);
  return out.map(({ id, label }) => ({ id, label }));
}

export async function listModels(key, signal) {
  const all = [];
  let token = '';
  for (let i = 0; i < 5; i++) {
    const j = await call(`models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, { key, signal, timeout: 20000 });
    all.push(...(j?.models || []));
    token = j?.nextPageToken || '';
    if (!token) break;
  }
  return rankModels(all);
}

function orderModels({ model, models, preferred, available = [] }) {
  const ids = [];
  if (model && model !== 'auto') ids.push(model);
  if (preferred) ids.push(preferred);
  ids.push(...available); // beim Schlüsseltest erreichbar
  ids.push(...(models || []).map((m) => m.id));
  return [...new Set(ids)];
}

const RETRYABLE = new Set(['notfound', 'quota', 'quota_day', 'quota_zero', 'overloaded', 'timeout']);

/** Probiert die Modelle der Reihe nach, bis eines antwortet (Kontingent je Modell getrennt). */
async function generate(body, { key, order, signal, onTry, timeout = TIMEOUT }) {
  const errors = [];
  for (const id of order.slice(0, MAX_ATTEMPTS)) {
    onTry?.(id);
    try {
      const res = await call(`models/${encodeURIComponent(id)}:generateContent`, { key, body, signal, timeout });
      return { res, id };
    } catch (e) {
      if (!(e instanceof GeminiError) || !RETRYABLE.has(e.kind)) throw e;
      errors.push(e);
    }
  }
  if (!errors.length) throw new GeminiError('notfound', 'Kein passendes Gemini-Modell gefunden.');
  // Aussagekräftigsten Fehler melden
  throw summarize(errors);
}

function summarize(errors) {
  if (errors.every((e) => e.kind === 'quota_zero')) return new GeminiError('nofree', errors[0].message, { status: 429 });
  if (errors.every((e) => e.kind === 'overloaded' || e.kind === 'timeout' || e.kind === 'notfound')) return new GeminiError('overloaded', errors[0].message);
  return errors.find((e) => e.kind === 'quota_day') || errors.find((e) => e.kind === 'quota') || errors[errors.length - 1];
}

/**
 * Schlüssel prüfen: Modellliste laden (kostenlos) und eine winzige Anfrage stellen
 * (zeigt, ob für das Konto ein Gratis-Kontingent besteht; verbraucht eine Anfrage davon).
 */
export async function testKey(key, { model = 'auto' } = {}) {
  const models = await listModels(key);
  if (!models.length) throw new GeminiError('notfound', 'Kein passendes Gemini-Modell für diesen Schlüssel gefunden.');
  // Alle Kandidaten gleichzeitig prüfen (je 1 Mini-Anfrage aus dem jeweiligen Modell-Kontingent):
  // überlastete Modelle hängen sonst nacheinander jeweils bis zur Zeitgrenze.
  const order = orderModels({ model, models }).slice(0, 8);
  const body = { contents: [{ role: 'user', parts: [{ text: 'Antworte nur mit: OK' }] }] };
  const results = await Promise.allSettled(order.map((id) => call(`models/${encodeURIComponent(id)}:generateContent`, { key, body, timeout: TEST_TIMEOUT })));
  const ok = order.filter((id, i) => results[i].status === 'fulfilled');
  if (!ok.length) {
    const errs = results.map((r) => r.reason);
    const hard = errs.find((e) => !(e instanceof GeminiError) || !RETRYABLE.has(e.kind));
    throw hard || summarize(errs);
  }
  const working = model !== 'auto' && ok.includes(model) ? model : ok[0];
  return { models, working, available: ok, label: (models.find((m) => m.id === working) || { label: working }).label };
}

// ---------------------------------------------------------------- Anweisung & Schema
function catalog() {
  const groups = new Map();
  for (const f of allFoods()) {
    const cat = f.src === 'EIGEN' || f.src === 'OFF' ? 'Eigene Lebensmittel und Produkte des Nutzers' : String(f.c || 'Sonstiges').split('/').pop();
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(`${f.id} | ${f.n}${f.src === 'REZ' ? ' [Rezept]' : ''}`);
  }
  return [...groups].map(([c, lines]) => `# ${c}\n${lines.join('\n')}`).join('\n');
}

function systemText() {
  return `You analyse a photo of a meal or food product for a nutrition-tracking app used in Austria. Reply in German (Austrian terms welcome).

Identify each separately visible component (main dish, side dish, sauce, salad, bread, dessert, drink, packaged product) and estimate the amount actually shown, in grams (millilitres for drinks). Use visual scale cues such as plate size (dinner plates are usually 26–28 cm), cutlery, hands, glasses and package sizes.

Choose the nutrition source for each component in this order:
1. source "db": the best matching entry of the app's database listed below (Swiss Food Composition Database). Put its id in db_id, exactly as listed. Names use Swiss terms (Poulet = Hähnchen/Hendl, Rahm = Sahne/Obers, Teigwaren = Nudeln, Kartoffelstock = Püree, Rüebli = Karotten, Peperoni = Paprika, Quark = Topfen). Choose the entry whose preparation matches (cooked vs. raw, fried, breaded). Entries marked [Rezept] are composed dishes that already contain typical cooking fat; use them for whole dishes such as Schnitzel or Spaghetti Bolognese, or list the components separately if that fits the photo better.
2. source "product": a clearly identifiable branded packaged product (readable brand and product name). Put brand and product name into product_query (for example "Red Bull Energy Drink"), and the barcode digits into barcode only if you can read all of them; never guess digits. The app looks the product up in Open Food Facts.
3. source "estimate": only when neither fits.

For countable foods (pieces of fruit such as strawberries, eggs, cookies, dumplings, nuggets, sushi pieces, slices of bread) set count to the number of pieces you can see and amount to their TOTAL weight; set count to 0 for everything that is not counted in pieces (rice, sauce, soup, salad, a whole dish).

Always fill per100 with your own best estimate per 100 g (or 100 ml), because the app falls back to it. Use "" for db_id, product_query and barcode when they do not apply. If the photo shows no food, set not_food to true and return no items. Keep each reason to one short German sentence.

Database (id | name):
${catalog()}`;
}

const SCHEMA = {
  type: 'object',
  properties: {
    dish: { type: 'string', description: 'short German title of the meal' },
    not_food: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'German display name of the component' },
          source: { type: 'string', enum: ['db', 'product', 'estimate'] },
          db_id: { type: 'string', description: 'id from the database list if source is db, else empty' },
          product_query: { type: 'string', description: 'brand and product name if source is product, else empty' },
          barcode: { type: 'string', description: 'all barcode digits if completely readable, else empty' },
          amount: { type: 'number', description: 'estimated TOTAL amount shown in the photo' },
          count: { type: 'integer', description: 'number of visible pieces for countable foods, else 0' },
          unit: { type: 'string', enum: ['g', 'ml'] },
          per100: PER100,
          confidence: { type: 'string', enum: ['hoch', 'mittel', 'niedrig'] },
          reason: { type: 'string', description: 'one short German sentence: what you saw and how you estimated the amount' },
        },
        required: ['name', 'source', 'db_id', 'product_query', 'barcode', 'amount', 'count', 'unit', 'per100', 'confidence', 'reason'],
        additionalProperties: false,
      },
    },
    notes: { type: 'string', description: 'short German note on the main uncertainties (hidden fat, sauce, portion), or empty' },
  },
  required: ['dish', 'not_food', 'items', 'notes'],
  additionalProperties: false,
};

// ---------------------------------------------------------------- Produkte (Open Food Facts)
const VARIANT = /zero|light|sugar ?free|zuckerfrei|ohne zucker|diet/i;

async function findProduct(x, signal) {
  const code = String(x.barcode || '').replace(/\D/g, '');
  if (code && off.validBarcode(code)) {
    const p = await off.byBarcode(code, { signal });
    if (p && p.per100.k !== null) return p;
  }
  const q = String(x.product_query || '').trim().slice(0, 100);
  if (!q) return null;
  const hits = (await off.search(q, { signal, limit: 5 })).filter((h) => !h.approx && h.per100.k !== null);
  // „Zero“/„Light“-Varianten nur, wenn sie auch gemeint sind
  const wantVariant = VARIANT.test(q);
  hits.sort((a, b) => (VARIANT.test(a.name) !== wantVariant) - (VARIANT.test(b.name) !== wantVariant));
  return hits[0] || null;
}

// ---------------------------------------------------------------- Analyse
function parseJSON(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  return JSON.parse(t);
}

/**
 * Analysiert ein Foto.
 * @param opts { key, model ('auto' oder ID), models (Liste), preferred (zuletzt funktionierendes Modell), hint, signal, onStatus, onModels, onWorking }
 * @returns { dish, notFood, notes, items:[roh, Format wie bei Claude], products: Map, model, modelLabel, ms, costUSD:null, free:true, tokens }
 */
export async function analyzePhoto(src, { key, model = 'auto', models = [], preferred = '', available = [], hint = '', signal, onStatus, onModels, onWorking } = {}) {
  const t0 = performance.now();
  if (!key) throw new GeminiError('key', 'Kein API-Schlüssel hinterlegt (Profil → Bilderkennung).');
  onStatus?.('Foto wird vorbereitet…');
  let list = models;
  if (!list.length) {
    list = await listModels(key, signal);
    onModels?.(list);
  }
  const img = await imageForAI(src);
  const labelOf = (id) => (list.find((m) => m.id === id) || { label: id }).label;
  const userText = `Analysiere dieses Foto für mein Ernährungstagebuch.${hint ? `\nHinweis von mir: ${hint.slice(0, 300)}` : ''}`;
  const body = {
    systemInstruction: { parts: [{ text: systemText() }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: img.data } }, { text: userText }] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA },
  };
  const { res, id } = await generate(body, {
    key,
    order: orderModels({ model, models: list, preferred, available }),
    signal,
    onTry: (m) => onStatus?.(`${labelOf(m)} analysiert das Foto…`),
  });
  onWorking?.(id);

  const cand = res?.candidates?.[0];
  if (!cand) {
    if (res?.promptFeedback?.blockReason) throw new GeminiError('blocked', res.promptFeedback.blockReason);
    throw new GeminiError('empty');
  }
  const finish = cand.finishReason || 'STOP';
  const text = (cand.content?.parts || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  if (!text && finish !== 'STOP' && finish !== 'MAX_TOKENS') throw new GeminiError('blocked', finish);
  let parsed;
  try {
    parsed = parseJSON(text);
  } catch {
    throw new GeminiError('empty', finish === 'MAX_TOKENS' ? 'Antwort zu lang' : 'kein gültiges JSON');
  }

  const raw = Array.isArray(parsed?.items) ? parsed.items.slice(0, 12) : [];
  const products = new Map();
  const wanted = raw.filter((x) => x?.source === 'product');
  if (wanted.length) onStatus?.(`Suche in Open Food Facts: ${wanted.map((x) => `„${x.product_query || x.barcode}“`).join(', ')}`);
  const items = await Promise.all(
    raw.map(async (x) => {
      const it = { ...x, product_code: '' };
      if (x?.source !== 'product') return it;
      const p = await findProduct(x, signal).catch((e) => {
        if (signal?.aborted) throw new GeminiError('abort');
        console.warn('Open Food Facts', e);
        return null;
      });
      if (p) {
        products.set(p.code, p);
        it.product_code = p.code;
      } else {
        it.source = 'estimate';
        it.reason = `${String(x.reason || '').trim()} (In Open Food Facts nicht gefunden – Werte geschätzt.)`.trim();
      }
      return it;
    }),
  );
  const um = res.usageMetadata || {};
  return {
    dish: String(parsed?.dish || '').slice(0, 80),
    notFood: !!parsed?.not_food,
    notes: String(parsed?.notes || '').slice(0, 400),
    items,
    products,
    model: res.modelVersion || id,
    modelLabel: labelOf(id),
    ms: Math.round(performance.now() - t0),
    costUSD: null,
    free: true,
    tokens: { input: um.promptTokenCount || 0, output: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) },
  };
}

// ---------------------------------------------------------------- Fehlermeldungen
// ---------------------------------------------------------------- Etikett Nahrungsergänzung
const SUPP_SCHEMA = {
  type: 'object',
  properties: {
    is_supplement: { type: 'boolean', description: 'true if the photo shows the label of a dietary supplement' },
    name: { type: 'string', description: 'short product name incl. brand, German' },
    per: { type: 'string', enum: ['day', 'week'], description: 'week only if the label says to take it once a week (or a few times per week)' },
    dose_note: { type: 'string', description: 'German, the recommended intake as printed, e.g. "2 Kapseln täglich"' },
    amounts: {
      type: 'object',
      description: 'amount per recommended DAILY intake (or per WEEK if per is week); 0 if not on the label',
      properties: {
        om3: { type: 'number', description: 'EPA + DHA combined in mg (not total fish oil, not ALA)' },
        k2: { type: 'number', description: 'vitamin K2 (menaquinone, MK-7) in µg; not K1' },
        vd: { type: 'number', description: 'vitamin D in µg (1 µg = 40 IU)' },
        mg: { type: 'number', description: 'magnesium in mg (elemental)' },
        zn: { type: 'number', description: 'zinc in mg (elemental)' },
        ca: { type: 'number', description: 'calcium in mg' },
        fe: { type: 'number', description: 'iron in mg' },
        io: { type: 'number', description: 'iodine in µg' },
        b12: { type: 'number', description: 'vitamin B12 in µg' },
        fo: { type: 'number', description: 'folate / folic acid in µg as printed' },
      },
      required: ['om3', 'k2', 'vd', 'mg', 'zn', 'ca', 'fe', 'io', 'b12', 'fo'],
      additionalProperties: false,
    },
    confidence: { type: 'string', enum: ['hoch', 'mittel', 'niedrig'] },
    notes: { type: 'string', description: 'short German note on what was unclear or not readable, or empty' },
  },
  required: ['is_supplement', 'name', 'per', 'dose_note', 'amounts', 'confidence', 'notes'],
};

const SUPP_SYSTEM = `You read the label of a dietary supplement (Nahrungsergänzungsmittel) for a nutrition-tracking app. Reply in German.

Find the recommended intake (Verzehrempfehlung / Tagesdosis) and the nutrient table. Report the amounts for that recommended intake: if the table lists values per capsule or tablet and the recommendation is 2 per day, multiply by 2. If the table already has a column "pro Tagesdosis", use it. If the product is taken once a week, set per to "week" and give the amounts for one week.

Convert units: vitamin D in IU/I.E. divided by 40 gives µg; mg to µg times 1000. For omega-3 report only EPA + DHA combined, never the total oil or fish oil weight. For vitamin K report only K2 (menaquinone, MK-7) in k2. Use elemental mineral amounts as printed in the nutrient table (not the weight of the compound such as magnesium citrate).

Only report what you can actually read; use 0 for everything not on the label or not readable, and never guess digits. If the photo does not show a supplement label, set is_supplement to false.`;

/**
 * Liest das Etikett eines Nahrungsergänzungsmittels.
 * @returns { isSupplement, name, per, doseNote, amounts, confidence, notes, model, modelLabel }
 */
export async function readSupplement(src, { key, model = 'auto', models = [], preferred = '', available = [], signal, onStatus, onModels, onWorking } = {}) {
  if (!key) throw new GeminiError('key', 'Kein API-Schlüssel hinterlegt (Profil → Bilderkennung).');
  onStatus?.('Foto wird vorbereitet…');
  let list = models;
  if (!list.length) {
    list = await listModels(key, signal);
    onModels?.(list);
  }
  const img = await imageForAI(src, 2048); // Kleingedrucktes braucht mehr Auflösung
  const labelOf = (id) => (list.find((m) => m.id === id) || { label: id }).label;
  const body = {
    systemInstruction: { parts: [{ text: SUPP_SYSTEM }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: img.data } }, { text: 'Lies dieses Etikett.' }] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SUPP_SCHEMA },
  };
  const { res, id } = await generate(body, {
    key,
    order: orderModels({ model, models: list, preferred, available }),
    signal,
    onTry: (m) => onStatus?.(`${labelOf(m)} liest das Etikett…`),
  });
  onWorking?.(id);
  const cand = res?.candidates?.[0];
  if (!cand) throw new GeminiError(res?.promptFeedback?.blockReason ? 'blocked' : 'empty', res?.promptFeedback?.blockReason);
  const text = (cand.content?.parts || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  let parsed;
  try {
    parsed = parseJSON(text);
  } catch {
    throw new GeminiError('empty', 'kein gültiges JSON');
  }
  const LIMIT = { om3: 10000, k2: 1000, vd: 5000, mg: 2000, zn: 200, ca: 3000, fe: 300, io: 3000, b12: 10000, fo: 10000 };
  const amounts = {};
  for (const [k, max] of Object.entries(LIMIT)) {
    const v = Number(parsed?.amounts?.[k]);
    if (Number.isFinite(v) && v > 0 && v <= max) amounts[k] = Math.round(v * 100) / 100;
  }
  return {
    isSupplement: parsed?.is_supplement !== false,
    name: String(parsed?.name || '').trim().slice(0, 60),
    per: parsed?.per === 'week' ? 'week' : 'day',
    doseNote: String(parsed?.dose_note || '').trim().slice(0, 120),
    amounts,
    confidence: ['hoch', 'mittel', 'niedrig'].includes(parsed?.confidence) ? parsed.confidence : 'mittel',
    notes: String(parsed?.notes || '').trim().slice(0, 300),
    model: id,
    modelLabel: labelOf(id),
  };
}

function waitText(retry) {
  const s = Math.ceil(parseFloat(retry) || 0);
  return s > 0 ? (s > 90 ? `${Math.ceil(s / 60)} Minuten` : `${s} Sekunden`) : 'einer Minute';
}

export function explainError(e) {
  if (!(e instanceof GeminiError)) return String(e?.message || e);
  switch (e.kind) {
    case 'abort': return 'Abgebrochen.';
    case 'key': return 'Der API-Schlüssel wurde von Google abgelehnt. Bitte im Profil prüfen.';
    case 'permission': return `Der Schlüssel darf die Gemini API nicht verwenden (in Google AI Studio prüfen). ${e.message}`;
    case 'location': return 'Die Gemini API ist von deinem Standort bzw. Netz aus nicht verfügbar.';
    case 'nofree': return 'Für dein Google-Konto steht kein Gratis-Kontingent zur Verfügung (das entscheidet Google automatisch). Ohne Abrechnungskonto geht die Online-Analyse damit nicht – nutze die Offline-Erkennung oder die Suche.';
    case 'quota_zero': return 'Für dieses Modell gibt es kein Gratis-Kontingent. Wähle im Profil „Automatisch“.';
    case 'quota_day': return 'Das kostenlose Tageskontingent ist aufgebraucht. Ab morgen geht es wieder – bis dahin Offline-Erkennung oder Suche verwenden.';
    case 'quota': return `Zu viele Anfragen in kurzer Zeit (Gratis-Kontingent). Bitte in ${waitText(e.retry)} nochmal versuchen.`;
    case 'notfound': return 'Kein passendes Gemini-Modell gefunden – im Profil „Automatisch“ wählen und den Schlüssel testen.';
    case 'overloaded': return 'Die Gemini-Modelle sind gerade überlastet (Google meldet hohe Nachfrage) oder antworten nicht. Bitte in ein paar Minuten nochmal versuchen – oder Offline-Erkennung bzw. Suche verwenden.';
    case 'network': return 'Keine Verbindung zu Google (offline?).';
    case 'timeout': return 'Zeitüberschreitung – die Verbindung ist zu langsam.';
    case 'blocked': return 'Gemini hat die Analyse dieses Fotos abgelehnt.';
    case 'empty': return 'Gemini hat keine verwertbare Antwort geliefert – bitte nochmal versuchen.';
    default: return `Anfrage abgelehnt: ${e.message}`;
  }
}
