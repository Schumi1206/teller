// Online-Fotoanalyse – Einstellungen und Auswahl des Dienstes:
//  - Google Gemini (Standard): kostenlos über das Gratis-Kontingent, siehe gemini.js
//  - Claude (Anthropic): kostenpflichtig, nur wenn ausdrücklich gewählt (dieser Teil hier)
//
// Claude – mit eigenem API-Schlüssel, direkt aus dem Browser.
// Ablauf (ein kurzer Werkzeug-Dialog, meist 2 Anfragen):
//  1. Foto + Anweisung an Claude. Claude erkennt die Komponenten und schätzt die Mengen.
//  2. Claude ruft dafür zwei Werkzeuge auf, die HIER im Browser laufen:
//     - search_food_db: Suche in der lokalen Schweizer Nährwertdatenbank (amtliche Werte)
//     - lookup_product: Open Food Facts (online) für verpackte Markenprodukte
//  3. Claude antwortet mit JSON nach festem Schema (Structured Outputs).
//
// Der API-Schlüssel bleibt im Browser-Speicher dieses Geräts und geht nur an api.anthropic.com.
// Er ist NICHT Teil der Datensicherung (Export).

import { searchFoods, getFood } from './foods.js';
import * as off from './off.js';

const SDK_URL = new URL('./vendor/anthropic-sdk.mjs', import.meta.url).href;
const GEMINI_URL = new URL('./gemini.js', import.meta.url).href;
const SETTINGS_KEY = 'teller.ai';
const MAX_EDGE = 1280; // ⌈1280/28⌉·⌈960/28⌉ ≈ 1.600 Bild-Tokens bei 4:3
const MAX_TURNS = 4;

// Preise in USD pro 1 Mio. Tokens (Stand 21.12.2026, platform.claude.com/docs/en/about-claude/pricing).
// Nur für die Kostenschätzung in der App – maßgeblich ist die Abrechnung in der Claude Console.
const PRICES = {
  'claude-opus-5-5': { in: 4, out: 20, cw: 5, cr: 0.2 },
  'claude-sonnet-5-5': { in: 2, out: 10, cw: 2.5, cr: 0.1 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cw: 0.125, cr: 0.01 },
  'claude-opus-5': { in: 5, out: 25, cw: 6.25, cr: 0.5 },
  'claude-opus-4-8': { in: 5, out: 25, cw: 6.25, cr: 0.5 },
  'claude-sonnet-5': { in: 2, out: 10, cw: 2.5, cr: 0.2 },
};

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', hint: 'am genauesten, ca. 5–10 Cent pro Foto', fallback: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'Mittelweg, ca. 2–5 Cent pro Foto', fallback: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'am günstigsten, unter 1 Cent pro Foto', fallback: false },
];

export const PROVIDERS = {
  gemini: { label: 'Google Gemini', free: true },
  claude: { label: 'Claude', free: false },
};

// ---------------------------------------------------------------- Einstellungen
// key/model: Claude · gkey/gmodel/gmodels/gworking: Gemini · provider: gewählter Dienst
const DEFAULTS = { provider: 'gemini', key: '', model: MODELS[0].id, gkey: '', gmodel: 'auto', gmodels: [], gworking: '', mode: 'online', spent: {} };
export function loadSettings() {
  try {
    const s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
    if (!PROVIDERS[s.provider]) s.provider = 'gemini';
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
/** Schlüssel des gewählten Dienstes */
export function activeKey(s = loadSettings()) {
  return s.provider === 'claude' ? s.key : s.gkey;
}
export function hasKey() {
  return !!activeKey();
}
export function isFree(s = loadSettings()) {
  return PROVIDERS[s.provider].free;
}
/** Anzeigename des aktiven Dienstes bzw. Modells */
export function activeLabel(s = loadSettings()) {
  if (s.provider === 'claude') return modelInfo(s.model).label;
  const m = s.gmodel !== 'auto' ? s.gmodel : s.gworking;
  const found = (s.gmodels || []).find((x) => x.id === m);
  return found ? found.label : 'Google Gemini';
}
/** Online-Analyse verwenden? (Schlüssel vorhanden, Modus online, Netz da) */
export function useOnline() {
  const s = loadSettings();
  return !!activeKey(s) && s.mode === 'online' && navigator.onLine !== false;
}
export function monthKey(d = new Date()) {
  return d.toISOString().slice(0, 7);
}
export function spentThisMonth() {
  return loadSettings().spent?.[monthKey()] || 0;
}
function addSpent(usd) {
  const s = loadSettings();
  const k = monthKey();
  s.spent = { [k]: (s.spent?.[k] || 0) + usd }; // nur aktueller Monat
  saveSettings(s);
}
export function modelInfo(id) {
  return MODELS.find((m) => m.id === id) || MODELS[0];
}

// ---------------------------------------------------------------- SDK & Client
let sdk = null;
async function loadSDK() {
  if (!sdk) sdk = await import(SDK_URL);
  return sdk;
}
async function client(key) {
  const { Anthropic } = await loadSDK();
  // dangerouslyAllowBrowser: nötig für Aufrufe direkt aus dem Browser (eigener Schlüssel des Nutzers,
  // kein Server dazwischen). Das SDK setzt dann den Header anthropic-dangerous-direct-browser-access.
  return new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 120000 });
}

/**
 * Schlüssel des gewählten Dienstes prüfen.
 * Claude: Models-API (wird nicht nach Tokens abgerechnet). Gemini: Modellliste + eine winzige Anfrage
 * im Gratis-Kontingent (zeigt, ob das Konto ein Gratis-Kontingent hat).
 * @returns { label }
 */
export async function testKey() {
  const s = loadSettings();
  if (s.provider === 'gemini') {
    const g = await import(GEMINI_URL);
    const r = await g.testKey(s.gkey, { model: s.gmodel });
    saveSettings({ ...loadSettings(), gmodels: r.models, gworking: r.working, gavailable: r.available });
    return { label: r.label, available: r.available.length };
  }
  const c = await client(s.key);
  const m = await c.models.retrieve(s.model);
  return { label: modelInfo(m?.id || s.model).label };
}

/** Fehler in eine verständliche Meldung übersetzen (typisierte Fehlerklassen). */
export async function explainError(e) {
  if (e?.name === 'GeminiError') return (await import(GEMINI_URL)).explainError(e);
  const { Anthropic } = await loadSDK().catch(() => ({ Anthropic: null }));
  if (!Anthropic) return String(e?.message || e);
  if (e instanceof Anthropic.APIUserAbortError) return 'Abgebrochen.';
  if (e instanceof Anthropic.AuthenticationError) return 'Der API-Schlüssel wurde abgelehnt. Bitte im Profil prüfen.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'Der API-Schlüssel hat keine Berechtigung für dieses Modell.';
  if (e instanceof Anthropic.NotFoundError) return 'Modell nicht gefunden – bitte im Profil ein anderes wählen.';
  if (e instanceof Anthropic.RateLimitError) return `Limit erreicht (zu viele Anfragen oder monatliches Ausgabenlimit). ${apiMessage(e)}`;
  if (e instanceof Anthropic.BadRequestError) return `Anfrage abgelehnt: ${apiMessage(e)}`;
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'Zeitüberschreitung – die Verbindung ist zu langsam.';
  if (e instanceof Anthropic.APIConnectionError) return 'Keine Verbindung zu Anthropic (offline?).';
  if (e instanceof Anthropic.InternalServerError) return 'Anthropic ist gerade überlastet oder gestört. Bitte später nochmal.';
  if (e instanceof Anthropic.APIError) return `Fehler ${e.status ?? ''}: ${apiMessage(e)}`;
  return String(e?.message || e);
}
function apiMessage(e) {
  return e?.error?.error?.message || e?.message || '';
}

// ---------------------------------------------------------------- Bild vorbereiten
async function toBitmap(src) {
  if (src instanceof Blob) return createImageBitmap(src);
  return src;
}
export async function imageForAI(src, maxEdge = MAX_EDGE) {
  const bmp = await toBitmap(src);
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  const dataURL = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  return { data: String(dataURL).split(',')[1], width: w, height: h };
}

// ---------------------------------------------------------------- Werkzeuge & Schema
const SYSTEM = `You analyse a photo of a meal or food product for a nutrition-tracking app used in Austria. Reply in German (Austrian terms welcome).

Identify each separately visible component (main dish, side dish, sauce, salad, bread, dessert, drink, packaged product) and estimate the amount actually shown, in grams (millilitres for drinks). Use visual scale cues such as plate size (dinner plates are usually 26–28 cm), cutlery, hands, glasses and package sizes.

For the nutrition values, prefer an entry of the app's local database (Swiss Food Composition Database), found with search_food_db. Its names use Swiss terms (e.g. Poulet = Hähnchen, Rahm = Sahne/Obers, Teigwaren = Nudeln, Kartoffelstock = Püree, Rüebli = Karotten). Choose the entry whose preparation matches (cooked vs. raw, fried, breaded). Entries marked as recipes are composed dishes and already contain typical cooking fat.

If a branded packaged product is clearly identifiable (readable brand and product name, or barcode digits you can read completely), call lookup_product to get the label values from Open Food Facts, and use a result only if it clearly is the same product. Never guess barcode digits.

For countable foods (pieces of fruit such as strawberries, eggs, cookies, dumplings, nuggets, sushi pieces, slices of bread) set count to the number of pieces you can see and amount to their TOTAL weight; set count to 0 for everything that is not counted in pieces (rice, sauce, soup, salad, a whole dish).

Use source "estimate" only when neither fits. Always fill per100 with your own best estimate, because the app falls back to it. If the photo shows no food, set not_food to true and return no items. Keep each reason to one short sentence.`;

const TOOLS = [
  {
    name: 'search_food_db',
    description:
      'Searches the local nutrition database (Swiss Food Composition Database plus recipes and the user\'s own foods). ' +
      'Each query must be 1–3 German words; every word must appear in the entry name, synonyms like Austrian terms are mapped automatically. ' +
      'Give 1–4 alternative queries, most specific first (e.g. ["Schnitzel paniert", "Schnitzel"]). ' +
      'Returns up to 10 entries with id, name, category, unit, default portion and values per 100 g/ml.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        queries: { type: 'array', items: { type: 'string' }, description: '1–4 alternative German search queries, most specific first' },
      },
      required: ['queries'],
      additionalProperties: false,
    },
  },
  {
    name: 'lookup_product',
    description:
      'Looks up a packaged product in Open Food Facts (online, community data from package labels). ' +
      'Pass the complete barcode digits if you can read them all, otherwise an empty string; and a query with brand and product name. ' +
      'Returns up to 5 products with code, name, brand, package size and values per 100 g/ml.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        barcode: { type: 'string', description: 'all barcode digits as printed, or empty string' },
        query: { type: 'string', description: 'brand and product name, e.g. "Clever Joghurt Erdbeere"' },
      },
      required: ['barcode', 'query'],
      additionalProperties: false,
    },
  },
];

export const PER100 = {
  type: 'object',
  description: 'your own best estimate per 100 g (or 100 ml)',
  properties: {
    kcal: { type: 'number' }, protein: { type: 'number' }, fat: { type: 'number' }, sat_fat: { type: 'number' },
    carbs: { type: 'number' }, sugar: { type: 'number' }, fiber: { type: 'number' }, salt: { type: 'number' },
    water: { type: 'number', description: 'water content in g per 100 g (drinks about 85–100)' },
  },
  required: ['kcal', 'protein', 'fat', 'sat_fat', 'carbs', 'sugar', 'fiber', 'salt', 'water'],
  additionalProperties: false,
};

const RESULT_SCHEMA = {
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
          db_id: { type: 'string', description: 'id from search_food_db if source is db, else empty' },
          product_code: { type: 'string', description: 'code from lookup_product if source is product, else empty' },
          amount: { type: 'number', description: 'estimated TOTAL amount shown in the photo' },
          count: { type: 'integer', description: 'number of visible pieces for countable foods, else 0' },
          unit: { type: 'string', enum: ['g', 'ml'] },
          per100: PER100,
          confidence: { type: 'string', enum: ['hoch', 'mittel', 'niedrig'] },
          reason: { type: 'string', description: 'one short German sentence: what you saw and how you estimated the amount' },
        },
        required: ['name', 'source', 'db_id', 'product_code', 'amount', 'count', 'unit', 'per100', 'confidence', 'reason'],
        additionalProperties: false,
      },
    },
    notes: { type: 'string', description: 'short German note on the main uncertainties (hidden fat, sauce, portion), or empty' },
  },
  required: ['dish', 'not_food', 'items', 'notes'],
  additionalProperties: false,
};

const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);

function runSearchDB(input) {
  const queries = (Array.isArray(input?.queries) ? input.queries : []).map((q) => String(q).slice(0, 60)).filter(Boolean).slice(0, 4);
  const out = [];
  const seen = new Set();
  for (const q of queries) {
    for (const f of searchFoods(q, 10)) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({
        id: f.id, name: f.n, category: (f.c || '').split('/').pop(), recipe: f.src === 'REZ', unit: f.u || 'g', portion: f.p,
        kcal: r1(f.k), protein: r1(f.pr), fat: r1(f.f), carbs: r1(f.ch), query: q,
      });
      if (out.length >= 10) break;
    }
    if (out.length >= 10) break;
  }
  return out.length ? { results: out } : { results: [], hint: 'Keine Treffer. Versuche ein allgemeineres Wort oder einen Schweizer Begriff.' };
}

async function runLookupProduct(input, products, signal) {
  const code = String(input?.barcode || '').replace(/\D/g, '');
  const query = String(input?.query || '').slice(0, 100);
  const found = [];
  if (code) {
    if (!off.validBarcode(code)) return { results: [], hint: 'Die Prüfziffer des Barcodes stimmt nicht – Ziffern vermutlich falsch gelesen. Suche ggf. nach Namen.' };
    const p = await off.byBarcode(code, { signal });
    if (p) found.push(p);
  }
  if (!found.length && query) found.push(...(await off.search(query, { signal, limit: 5 })));
  for (const p of found) products.set(p.code, p);
  if (!found.length) return { results: [], hint: 'Nicht in Open Food Facts gefunden.' };
  return {
    results: found.slice(0, 5).map((p) => ({
      code: p.code, name: p.name, brand: p.brand, package: p.quantity, unit: p.unit,
      kcal: p.per100.k, protein: p.per100.pr, fat: p.per100.f, carbs: p.per100.ch, sugar: p.per100.su, salt: p.per100.sa,
      complete: p.complete,
      ...(p.warn ? { warning: p.warn } : {}),
    })),
  };
}

function usageCost(usage, modelId) {
  const p = PRICES[modelId];
  if (!p || !usage) return null;
  const inTok = usage.input_tokens || 0;
  const cw = usage.cache_creation_input_tokens || 0;
  const cr = usage.cache_read_input_tokens || 0;
  const outTok = usage.output_tokens || 0;
  return (inTok * p.in + cw * p.cw + cr * p.cr + outTok * p.out) / 1e6;
}

/**
 * Analysiert ein Foto mit dem gewählten Dienst.
 * @param src ImageBitmap oder Blob
 * @param opts { hint, signal, onStatus(text) }
 * @returns { dish, notFood, notes, items:[roh], products: Map, model, modelLabel, ms, costUSD, free, tokens }
 */
export async function analyzePhoto(src, opts = {}) {
  const s = loadSettings();
  if (s.provider === 'gemini') {
    const g = await import(GEMINI_URL);
    return g.analyzePhoto(src, {
      ...opts,
      key: s.gkey,
      model: s.gmodel,
      models: s.gmodels || [],
      preferred: s.gworking,
      available: s.gavailable || [],
      onModels: (list) => saveSettings({ ...loadSettings(), gmodels: list }),
      onWorking: (id) => saveSettings({ ...loadSettings(), gworking: id }),
    });
  }
  return analyzeClaude(src, opts);
}

/** Etikett eines Nahrungsergänzungsmittels lesen (nur mit Gemini – kostenlos). */
export async function readSupplement(src, opts = {}) {
  const s = loadSettings();
  if (s.provider !== 'gemini' || !s.gkey) {
    const e = new Error(s.provider === 'claude'
      ? 'Etikett lesen geht nur mit Google Gemini (kostenlos). Im Profil unter „Bilderkennung“ Gemini wählen und den Schlüssel hinterlegen.'
      : 'Für das Etikett-Lesen zuerst im Profil unter „Bilderkennung“ einen kostenlosen Gemini-Schlüssel hinterlegen.');
    e.name = 'SetupError';
    throw e;
  }
  const g = await import(GEMINI_URL);
  return g.readSupplement(src, {
    ...opts,
    key: s.gkey,
    model: s.gmodel,
    models: s.gmodels || [],
    preferred: s.gworking,
    available: s.gavailable || [],
    onModels: (list) => saveSettings({ ...loadSettings(), gmodels: list }),
    onWorking: (id) => saveSettings({ ...loadSettings(), gworking: id }),
  });
}

async function analyzeClaude(src, { hint = '', signal, onStatus } = {}) {
  const t0 = performance.now();
  const s = loadSettings();
  if (!s.key) throw new Error('Kein API-Schlüssel hinterlegt (Profil → Bilderkennung).');
  const m = modelInfo(s.model);
  onStatus?.('Foto wird vorbereitet…');
  const [{ betaJSONSchemaOutputFormat }, img, c] = await Promise.all([loadSDK(), imageForAI(src), client(s.key)]);
  const format = betaJSONSchemaOutputFormat(RESULT_SCHEMA);
  const userText = `Analysiere dieses Foto für mein Ernährungstagebuch.${hint ? `\nHinweis von mir: ${hint.slice(0, 300)}` : ''}`;
  const messages = [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img.data } },
        { type: 'text', text: userText },
      ],
    },
  ];
  const products = new Map();
  let cost = 0;
  let costKnown = true;
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let served = m.id;
  let parsed = null;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    onStatus?.(turn === 0 ? `${m.label} analysiert das Foto…` : `${m.label} wertet die Treffer aus…`);
    const res = await c.beta.messages.create(
      {
        model: m.id,
        max_tokens: 16000,
        system: SYSTEM,
        tools: TOOLS,
        // Im letzten Durchgang keine Werkzeuge mehr: Claude muss das Ergebnis liefern.
        ...(turn === MAX_TURNS - 1 ? { tool_choice: { type: 'none' } } : {}),
        messages,
        output_config: { effort: 'medium', format },
        cache_control: { type: 'ephemeral' }, // Bild + Anweisungen werden im 2. Durchgang aus dem Cache gelesen
        // Lehnt das Modell aus Sicherheitsgründen ab, rechnet die API mit einem Ausweichmodell weiter.
        ...(m.fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      },
      { signal },
    );
    served = res.model || served;
    const u = res.usage || {};
    tokens.input += u.input_tokens || 0;
    tokens.output += u.output_tokens || 0;
    tokens.cacheRead += u.cache_read_input_tokens || 0;
    tokens.cacheWrite += u.cache_creation_input_tokens || 0;
    const tc = usageCost(u, res.model) ?? usageCost(u, m.id);
    if (tc === null) costKnown = false;
    else cost += tc;

    if (res.stop_reason === 'refusal') throw new Error('Claude hat die Analyse dieses Fotos abgelehnt.');
    if (res.stop_reason === 'max_tokens') throw new Error('Antwort zu lang – bitte nochmal versuchen.');
    if (res.stop_reason === 'tool_use') {
      // Antwort unverändert anhängen (inkl. Denk-Blöcke), dann alle Werkzeug-Ergebnisse in EINER Nachricht.
      messages.push({ role: 'assistant', content: res.content });
      const calls = res.content.filter((b) => b.type === 'tool_use');
      const names = calls.map((b) => (b.name === 'lookup_product' ? `Produkt „${b.input?.query || b.input?.barcode}“` : `„${(b.input?.queries || [])[0] || ''}“`));
      onStatus?.(`Suche: ${names.join(', ')}`);
      const results = await Promise.all(
        calls.map(async (b) => {
          try {
            const out = b.name === 'search_food_db' ? runSearchDB(b.input) : b.name === 'lookup_product' ? await runLookupProduct(b.input, products, signal) : { error: 'unknown tool' };
            return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out) };
          } catch (e) {
            if (signal?.aborted) throw e;
            return { type: 'tool_result', tool_use_id: b.id, content: `Fehler: ${String(e?.message || e)}`, is_error: true };
          }
        }),
      );
      messages.push({ role: 'user', content: results });
      continue;
    }
    if (res.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: res.content });
      continue;
    }
    // end_turn: JSON aus dem Text-Block (nur hier ist die Ausgabe garantiert schema-konform)
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Antwort von Claude war unvollständig – bitte nochmal versuchen.');
    }
    break;
  }
  if (!parsed) throw new Error('Claude hat kein Ergebnis geliefert – bitte nochmal versuchen.');
  if (costKnown) addSpent(cost);
  return {
    dish: String(parsed.dish || '').slice(0, 80),
    notFood: !!parsed.not_food,
    notes: String(parsed.notes || '').slice(0, 400),
    items: Array.isArray(parsed.items) ? parsed.items.slice(0, 12) : [],
    products,
    model: served,
    modelLabel: (MODELS.find((x) => x.id === served) || { label: served }).label,
    ms: Math.round(performance.now() - t0),
    costUSD: costKnown ? cost : null,
    free: false,
    tokens,
  };
}

/** Rohes Ergebnis-Element -> Werte pro 100 im App-Format. */
export function per100FromAI(p) {
  const v = (x, max) => {
    const n = Number(x);
    return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n * 10) / 10) : null;
  };
  return {
    k: v(p?.kcal, 950), pr: v(p?.protein, 100), f: v(p?.fat, 100), sf: v(p?.sat_fat, 100),
    ch: v(p?.carbs, 100), su: v(p?.sugar, 100), fi: v(p?.fiber, 100), sa: v(p?.salt, 100), wa: v(p?.water, 100),
  };
}

/** Prüft, ob ein DB-Eintrag zum Ergebnis passt (existiert). */
export function dbFood(id) {
  return id ? getFood(String(id)) : null;
}
