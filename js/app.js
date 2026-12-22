// Teller – App-Logik (Vanilla JS, keine Build-Schritte nötig).
import {
  NUTRIENTS, NUTRIENT_KEYS, MICROS, MICRO_KEYS, FLUID, PAL_LEVELS, GOALS, DEFAULT_PROFILE, targetNotes, goalOf,
  computeTargets, dayTotals, mealTotals, itemNutrients, fmt, meterState, proteinPerKg,
} from './nutrition.js';
import {
  meals as mealStore, customFoods, body as bodyStore, loadFavs, saveFavs, loadProfile, saveProfile, uid, localDate,
  exportAll, importAll, requestPersistence,
} from './store.js';
import { trend as weightTrend, movingAvg, corridorOf, assess, waistChange, weightEntries } from './body.js';
import { drawWeightChart } from './chart.js';
import {
  loadFoods, searchFoods, getFood, variantsOf, per100Of, sourceLabel, foodsMeta,
  addCustomToIndex, removeCustomFromIndex, allFoods,
} from './foods.js';
import * as recognizer from './recognizer.js';
import * as online from './online.js';
import * as off from './off.js';
import * as scanner from './scanner.js';
import * as supps from './supplements.js';

// ---------------------------------------------------------------- Zustand
const state = {
  profile: loadProfile(),
  hasProfile: !!loadProfile(),
  date: localDate(),
  tab: 'today',
  openNotes: new Set(),
  draft: null,
  recog: { status: 'idle', progress: 0, text: '', result: null, error: null },
  ai: { status: 'idle' }, // Online-Analyse (Gemini oder Claude)
  off: { status: 'idle', q: '', results: [] }, // Online-Produktsuche (Open Food Facts)
  pickerCb: null,
  photoURLs: new Map(),
  favs: loadFavs(),
};
if (!state.profile) state.profile = { ...DEFAULT_PROFILE };

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLOTS = ['Frühstück', 'Mittagessen', 'Abendessen', 'Snack'];
// Kochfett-Schnellknöpfe. Löffelmengen sind Schätzwerte (Küchentabellen nennen 10–15 g je EL Öl, 15–20 g je EL Butter).
const COOK_FAT = {
  'oil-el': { id: '600', add: 12, portion: 12, label: '1 EL Öl', name: 'Öl zum Kochen (Rapsöl)' },
  'oil-tl': { id: '600', add: 4, portion: 12, label: '1 TL Öl', name: 'Öl zum Kochen (Rapsöl)' },
  'butter-el': { id: '49', add: 15, portion: 15, label: '1 EL Butter', name: 'Butter zum Kochen' },
};

function targets() {
  return computeTargets(state.profile);
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

function shortName(n) {
  // "Pizza Margherita, gebacken" -> "Pizza Margherita"; Klammerzusätze entfernen
  return n.replace(/\s*\((ohne|mit) Zu[^)]*\)/g, '').replace(/,\s*(zubereitet|gebacken|gekocht)$/, '').trim();
}

/** Automatischer Mahlzeit-Name: Komponenten ohne Kochfett (sofern noch etwas anderes dabei ist). */
function autoTitle(items) {
  const main = items.filter((i) => !i.cook);
  const names = (main.length ? main : items).map((i) => shortName(i.name)).join(', ');
  return main.length && main.length < items.length ? `${names} + Kochfett` : names;
}

function guessSlot(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h < 10.5) return 'Frühstück';
  if (h < 14.5) return 'Mittagessen';
  if (h < 17.5) return 'Snack';
  if (h < 22) return 'Abendessen';
  return 'Snack';
}

function dateLabel(iso) {
  const today = localDate();
  const d = new Date(iso + 'T12:00:00');
  const y = new Date();
  y.setDate(y.getDate() - 1);
  if (iso === today) return 'Heute';
  if (iso === localDate(y)) return 'Gestern';
  return d.toLocaleDateString('de-AT', { weekday: 'short', day: 'numeric', month: 'short' });
}

function shiftDate(iso, days) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return localDate(d);
}

const MINUS = '\u2212';
/** Vorzeichen-Zahl im österreichischen Format; fixed=true -> immer `digits` Nachkommastellen. */
function signed(v, digits = 1, fixed = true) {
  const r = Number(Number(v).toFixed(digits));
  const abs = Math.abs(r).toLocaleString('de-AT', { minimumFractionDigits: fixed ? digits : 0, maximumFractionDigits: digits });
  return r > 0 ? `+${abs}` : r < 0 ? `${MINUS}${abs}` : abs;
}
const dec1 = (v) => Number(v).toLocaleString('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function fmtUSD(v) {
  if (v === null || v === undefined) return '–';
  if (v > 0 && v < 0.01) return '< 0,01 $';
  return `${Number(v).toLocaleString('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}
/** Bereich "langsam bis schnell": bei Abnahme-Zielen z. B. "−0,5 bis −1 kg". */
function rangeText(lo, hi, unit) {
  const [a, b] = hi <= 0 ? [hi, lo] : [lo, hi];
  return `${signed(a, 2, false)} bis ${signed(b, 2, false)} ${unit}`;
}

function photoURL(meal) {
  if (!(meal.photo instanceof Blob)) return null;
  if (!state.photoURLs.has(meal.id)) state.photoURLs.set(meal.id, URL.createObjectURL(meal.photo));
  return state.photoURLs.get(meal.id);
}

// ---------------------------------------------------------------- Balken
// Balkenspur: bis zum Ziel/Grenze normal gefüllt; ist der Wert "über" (Grenze überschritten
// bzw. Ziel deutlich überschritten), wird der Anteil jenseits der Markierung als eigenes
// rotes (bzw. orangefarbenes) Segment gezeichnet. Die Skala wächst mit, damit alles sichtbar bleibt.
function trackHTML(st, tag = 'div') {
  const scaleMax = Math.max(1, st.ratio);
  const fillPct = Math.min(100, (st.ratio / scaleMax) * 100);
  const targetPct = (1 / scaleMax) * 100;
  const split = st.state === 'over';
  const base = split ? targetPct : fillPct;
  let h = `<${tag} class="meter-fill" style="width:${base.toFixed(1)}%"></${tag}>`;
  if (split) h += `<${tag} class="meter-excess" style="left:${targetPct.toFixed(1)}%;width:${(fillPct - targetPct).toFixed(1)}%" title="Anteil über dem Wert"></${tag}>`;
  if (st.ratio > 1) h += `<${tag} class="meter-target" style="left:calc(${targetPct.toFixed(1)}% - 1px)" title="Ziel/Grenze"></${tag}>`;
  return `<${tag} class="meter-track"${tag === 'span' ? ' style="display:block"' : ''}>${h}</${tag}>`;
}

function meterHTML(n, value, target, unknown, opts = {}) {
  const st = meterState(n.kind, value, target);
  const kindWord = n.kind === 'max' ? 'max.' : n.kind === 'min' ? 'mind.' : 'Ziel';
  let rest = '';
  if (n.kind === 'max') rest = value <= target ? `noch ${fmt(target - value, n.unit)} ${n.unit} bis zur Grenze` : `${fmt(value - target, n.unit)} ${n.unit} über der Grenze`;
  else if (value < target) rest = `noch ${fmt(target - value, n.unit)} ${n.unit}`;
  else rest = n.kind === 'min' ? `+${fmt(value - target, n.unit)} ${n.unit}` : `${fmt(value - target, n.unit)} ${n.unit} über Ziel`;
  const open = state.openNotes.has(n.key);
  const label = `${n.label}: ${fmt(value, n.unit)} von ${kindWord} ${fmt(target, n.unit)} ${n.unit}, ${st.label}`;
  const tap = !!opts.tap;
  const brk = tap && state.openBreak === n.key;
  return `
  <div class="meter kind-${n.kind} state-${st.state}${tap ? ' tappable' : ''}" role="meter" aria-valuemin="0" aria-valuemax="${Math.round(target)}" aria-valuenow="${Math.round(value)}" aria-label="${esc(label)}"${tap ? ` data-action="breakdown" data-key="${n.key}" tabindex="0" aria-expanded="${brk}" title="Antippen: woraus sich der Wert zusammensetzt"` : ''}>
    ${opts.compact ? '' : `<div class="meter-name">${esc(n.label)}
      <button class="info-btn" data-action="note" data-key="${n.key}" aria-expanded="${open}" aria-label="Erklärung zu ${esc(n.label)}">ⓘ</button>
    </div>
    <div class="meter-val"><b>${fmt(value, n.unit)}</b> / ${kindWord} ${fmt(target, n.unit)} ${esc(n.unit)}</div>`}
    ${trackHTML(st)}
    <div class="meter-status">${st.icon ? `<span class="badge" aria-hidden="true">${st.icon}</span>` : ''}<span>${esc(st.icon ? st.label + ' · ' : '')}${esc(rest)}</span>
      ${unknown ? `<span class="unknown-hint">· Werte teils unbekannt</span>` : ''}</div>
    ${open && !opts.compact ? `<div class="meter-note">${esc(targetNotes(state.profile)[n.key])}</div>` : ''}
    ${brk ? breakdownHTML(n, value) : ''}
  </div>`;
}

/** Aufschlüsselung eines Balkens: welche Lebensmittel (und Präparate) des Tages wie viel beitragen. */
function breakdownHTML(n, total) {
  const rows = (state.dayItems || []).map((x) => ({ ...x, v: x.values[n.key] }));
  const known = rows.filter((r) => r.v !== null && r.v > 0).sort((a, b) => b.v - a.v);
  const unknown = rows.filter((r) => r.v === null);
  const pct = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);
  const line = (r) => `<li><span class="bd-name">${esc(r.label)}<br><span class="tiny muted">${esc(r.sub)}</span></span>
      <span class="bd-val">${fmt(r.v, n.unit)} ${esc(n.unit)}<span class="tiny muted"> · ${pct(r.v)} %</span></span>
      <span class="bd-bar" aria-hidden="true"><i style="width:${pct(r.v)}%"></i></span></li>`;
  const MAX = 10;
  const rest = known.slice(MAX);
  const restSum = rest.reduce((a, r) => a + r.v, 0);
  return `<div class="breakdown">
    ${known.length
      ? `<ul>${known.slice(0, MAX).map(line).join('')}${rest.length ? `<li><span class="bd-name muted">${rest.length} weitere</span><span class="bd-val">${fmt(restSum, n.unit)} ${esc(n.unit)}<span class="tiny muted"> · ${pct(restSum)} %</span></span></li>` : ''}</ul>`
      : `<p class="tiny muted" style="margin:0">Heute noch nichts${rows.length ? ' mit diesem Nährstoff' : ''} eingetragen.</p>`}
    ${unknown.length ? `<p class="tiny muted" style="margin:6px 0 0">Ohne Angabe (nicht mitgezählt): ${unknown.map((r) => esc(r.label)).join(', ')}</p>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- Flüssigkeit
const WATER_ID = '47'; // Trinkwasser (Mittelwert Schweiz)
const litre = (ml) => (ml / 1000).toLocaleString('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

function fluidCardHTML(list, tot, t) {
  const drinks = list.reduce((a, m) => a + (m.items || []).filter((i) => i.unit === 'ml').reduce((b, i) => b + (itemNutrients(i).wa || 0), 0), 0);
  const total = tot.wa;
  const food = Math.max(0, total - drinks);
  const water = (list.find((m) => m.id === `water-${state.date}`)?.items || []).reduce((a, i) => a + Number(i.amount || 0), 0);
  const missing = Math.max(0, t.wa - total);
  return `<div class="card fluid-card">
    <div class="row between"><h3 style="margin:0">💧 Flüssigkeit</h3><button class="info-btn" data-action="note" data-key="wa" aria-label="Erklärung zu Flüssigkeit">ⓘ</button></div>
    <div class="hero" style="margin-top:8px"><span class="hero-value">${litre(total)}</span><span class="hero-unit">l von ${litre(t.wa)} l</span></div>
    <div class="hero-sub">${missing > 0 ? `noch <b>${litre(missing)} l</b> bis zum Tagessoll` : '<b>Tagessoll erreicht</b> ✓'} · Getränke ${litre(drinks)} l · aus Speisen ${litre(food)} l${tot.unknown.has('wa') ? ' · <span class="unknown-hint">Werte teils unbekannt</span>' : ''}</div>
    ${meterHTML(FLUID, total, t.wa, tot.unknown.has('wa'), { compact: true, tap: true })}
    ${state.openNotes.has('wa') ? `<div class="meter-note" style="margin-top:8px">${esc(targetNotes(state.profile).wa)}</div>` : ''}
    <div class="chips" style="margin-top:10px">
      <button class="chip" data-action="water" data-ml="250">＋ Glas Wasser 250 ml</button>
      <button class="chip" data-action="water" data-ml="500">＋ Flasche 500 ml</button>
      ${water > 0 ? `<button class="chip" data-action="water" data-ml="-250" aria-label="250 ml Wasser abziehen">− 250 ml</button>` : ''}
    </div>
    ${water > 0 ? `<p class="tiny muted" style="margin:6px 0 0">Davon Wasser über die Schnellknöpfe: ${litre(water)} l</p>` : ''}
  </div>`;
}

/** Wasser schnell eintragen: ein Eintrag „Wasser“ pro Tag, Menge wird addiert. */
async function addWater(ml) {
  const food = getFood(WATER_ID);
  if (!food) return toast('Trinkwasser nicht in der Datenbank gefunden.');
  const id = `water-${state.date}`;
  let m = await mealStore.get(id);
  if (!m) {
    if (ml <= 0) return;
    const now = new Date();
    const ts = state.date === localDate() ? now.toISOString() : new Date(state.date + 'T12:00:00').toISOString();
    m = { id, date: state.date, ts, slot: 'Snack', title: 'Wasser', items: [itemFromFood(food, 0)], photo: null, embedding: null, recogTop: null, note: '' };
  }
  const it = m.items[0];
  it.amount = Math.max(0, Number(it.amount || 0) + ml);
  m.updated = new Date().toISOString();
  if (it.amount <= 0) await mealStore.delete(id);
  else await mealStore.put(m);
  requestPersistence();
  await render();
  toast(ml > 0 ? `+${ml} ml Wasser` : `${ml} ml Wasser`, 1500);
}

/** Einzelposten des Tages für die Aufschlüsselung. */
function dayItemsOf(list, suppList) {
  const out = [];
  for (const m of list) {
    for (const it of m.items || []) {
      out.push({ label: shortName(it.name), sub: `${m.slot} · ${fmt(it.amount, 'g')} ${it.unit}`, values: itemNutrients(it) });
    }
  }
  for (const x of suppList) {
    if (!supps.takenOn(x, state.date)) continue;
    const values = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, MICRO_KEYS.includes(k) ? supps.dailyAmount(x, k) : 0]));
    out.push({ label: `💊 ${x.name}`, sub: 'Nahrungsergänzung', values });
  }
  return out;
}

// ---------------------------------------------------------------- Heute
/** Mahlzeiten von vor dem Mikronährstoff-Update: fehlende Werte aus der Datenbank ergänzen (nur Anzeige). */
const BACKFILL_KEYS = [...MICRO_KEYS, 'wa'];
function withMicros(list) {
  for (const m of list) for (const it of m.items || []) {
    if (!it.per100 || !it.foodId || BACKFILL_KEYS.every((k) => k in it.per100)) continue;
    const f = getFood(it.foodId);
    if (f) for (const k of BACKFILL_KEYS) if (!(k in it.per100)) it.per100[k] = f[k] ?? null;
  }
  return list;
}

const MICRO_OPEN_KEY = 'teller.microsOpen';

async function renderToday() {
  const view = $('#view-today');
  const list = withMicros(await mealStore.byDate(state.date));
  const tot = dayTotals(list);
  const suppList = supps.loadSupps().filter((x) => supps.scheduledOn(x, state.date));
  const suppTot = supps.suppTotals(suppList, state.date);
  for (const k of MICRO_KEYS) tot[k] += suppTot[k];
  state.dayItems = dayItemsOf(list, suppList);
  const { targets: t } = targets();
  const energy = NUTRIENTS[0];
  const kcal = tot.k;
  const remaining = t.k - kcal;

  const bySlot = new Map(SLOTS.map((s) => [s, []]));
  for (const m of list) (bySlot.get(m.slot) || bySlot.get('Snack')).push(m);

  const mealsHTML = list.length
    ? SLOTS.filter((s) => bySlot.get(s).length)
        .map(
          (s) => `<div class="slot-title">${s}</div>` +
            bySlot.get(s).map((m) => {
              const mt = mealTotals(m);
              const url = photoURL(m);
              const title = m.title || autoTitle(m.items) || 'Ohne Inhalt';
              const time = new Date(m.ts).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
              return `<button class="meal" data-action="open-meal" data-id="${m.id}">
                ${url ? `<img src="${url}" alt="">` : `<span class="ph" aria-hidden="true">🍽</span>`}
                <span class="grow"><div class="meal-title">${esc(title)}</div>
                <div class="meal-sub">${time} · ${m.items.reduce((a, i) => a + Number(i.amount || 0), 0)} g/ml · P ${fmt(mt.pr, 'g')} · F ${fmt(mt.f, 'g')} · KH ${fmt(mt.ch, 'g')}</div></span>
                <span class="meal-kcal">${fmt(mt.k, 'kcal')} kcal</span></button>`;
            }).join('')
        )
        .join('')
    : `<div class="card empty"><span class="big" aria-hidden="true">📷</span>Noch nichts eingetragen.<br>Fotografiere dein Essen mit dem Kamera-Knopf unten.</div>`;

  const welcome = state.hasProfile
    ? ''
    : `<div class="card"><h3>Willkommen 👋</h3><p class="small muted" style="margin:0 0 10px">Die Balken nutzen gerade Beispielwerte. Lege dein Profil an (Alter, Größe, Gewicht, Aktivität), damit dein persönlicher Tagesbedarf berechnet wird.</p><button class="btn primary small" data-tab="profile">Profil anlegen</button></div>`;

  const weigh = await weighPromptHTML();

  view.innerHTML = `
    ${welcome}
    ${weigh}
    <div class="card">
      <div class="row between"><h3 style="margin:0">Energie</h3><button class="info-btn" data-action="note" data-key="k" aria-label="Erklärung zu Energie">ⓘ</button></div>
      <div class="hero" style="margin-top:8px"><span class="hero-value">${fmt(kcal, 'kcal')}</span><span class="hero-unit">kcal</span></div>
      <div class="hero-sub">${remaining >= 0 ? `noch <b>${fmt(remaining, 'kcal')} kcal</b> von ${fmt(t.k, 'kcal')}` : `<b>${fmt(-remaining, 'kcal')} kcal</b> über dem Ziel von ${fmt(t.k, 'kcal')}`}</div>
      ${meterHTML(energy, kcal, t.k, tot.unknown.has('k'), { compact: true, tap: true })}
    </div>
    ${fluidCardHTML(list, tot, t)}
    <div class="card">
      <h3>Nährstoffe</h3>
      <div class="meters">
        ${NUTRIENTS.slice(1).map((n) => meterHTML(n, tot[n.key], t[n.key], tot.unknown.has(n.key), { tap: true })).join('')}
      </div>
    </div>
    <details class="card micros" id="microsCard"${localStorage.getItem(MICRO_OPEN_KEY) === '1' ? ' open' : ''}>
      <summary><h3 style="display:inline">Mikronährstoffe</h3> <span class="tiny muted">${microSummary(tot, t)}${suppList.length ? ` · 💊 ${suppList.filter((x) => supps.takenOn(x, state.date)).length}/${suppList.length}` : ''}</span></summary>
      ${suppTodayHTML(suppList, suppTot)}
      <p class="tiny muted" style="margin:8px 0 12px">Mindestmengen nach DGE/ÖGE, angepasst an dein Profil – eigene Werte im Profil unter „Tagesziele“. Nur Lebensmittel aus der Datenbank liefern diese Werte; KI-Schätzungen und die meisten Online-Produkte nicht.</p>
      <div class="meters">
        ${MICROS.map((n) => meterHTML(n, tot[n.key], t[n.key], tot.unknown.has(n.key), { tap: true })).join('')}
      </div>
    </details>
    ${mealsHTML}
    <p class="foot">Alle Werte sind Schätzungen auf Basis von Standardrezepten und deiner Mengenangabe – keine medizinische Beratung.</p>
  `;
}

/** Nahrungsergänzung des Tages: abhakbar (Standard: genommen), plus Werte ohne eigenen Balken. */
function suppTodayHTML(list, sum) {
  if (!list.length) {
    return `<p class="tiny muted" style="margin:8px 0 0">Nimmst du täglich Nahrungsergänzung (z. B. Omega-3, Vitamin D)? <button class="link-btn" data-action="goto-supp">Im Profil anlegen</button> – sie wird dann jeden Tag automatisch mitgezählt.</p>`;
  }
  const extras = supps.SUPP_EXTRAS.filter((x) => sum[x.key] > 0)
    .map((x) => `<div class="tiny"><b>${esc(x.label)}: ${fmt(sum[x.key], x.unit)} ${x.unit}</b> <span class="muted">– ${esc(x.note)}</span></div>`).join('');
  return `<div class="supp-today">
    <div class="small" style="font-weight:600;margin:10px 0 6px">💊 Nahrungsergänzung ${state.date === localDate() ? 'heute' : 'an diesem Tag'}</div>
    <div class="chips">${list.map((x) => {
      const on = supps.takenOn(x, state.date);
      return `<button class="chip supp-chip${on ? ' on' : ''}" role="checkbox" aria-checked="${on}" data-action="supp-toggle" data-id="${esc(x.id)}" title="${esc(supps.suppSummary(x, fmt))}">${on ? '✓' : '○'} ${esc(x.name)}</button>`;
    }).join('')}</div>
    <p class="tiny muted" style="margin:6px 0 0">Wird automatisch jeden Tag mitgezählt. Nicht genommen? Antippen zum Abwählen.</p>
    ${extras ? `<div style="margin-top:8px">${extras}</div>` : ''}
  </div>`;
}

function microSummary(tot, t) {
  const done = MICROS.filter((n) => tot[n.key] >= t[n.key]).length;
  return `· ${done} von ${MICROS.length} erreicht`;
}

// ---------------------------------------------------------------- Wöchentliches Wiegen
// Fragt beim Öffnen der App nach dem Gewicht, wenn die letzte Messung 7+ Tage her ist.
// (Eine Web-App kann ohne Server keine zeitgesteuerte Benachrichtigung schicken – daher beim Öffnen.)
const WEIGH_EVERY = 7;
const WEIGH_SNOOZE_KEY = 'teller.weighSnooze';
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

async function weighPromptHTML() {
  const today = localDate();
  if (!state.hasProfile || state.date !== today) return '';
  if ((localStorage.getItem(WEIGH_SNOOZE_KEY) || '') >= today) return '';
  const w = weightEntries(await bodyStore.all());
  const last = w[w.length - 1];
  const ago = last ? daysBetween(last.date, today) : Infinity;
  if (ago < WEIGH_EVERY) return '';
  const lastTxt = last
    ? `Letzte Messung vor ${ago} Tagen: <b>${dec1(last.weight)} kg</b>.`
    : `Noch keine Messung eingetragen – dein Profil rechnet mit <b>${dec1(state.profile.weight)} kg</b>.`;
  return `<div class="card weigh-card">
    <h3>⚖️ Zeit fürs wöchentliche Wiegen</h3>
    <p class="small muted" style="margin:0 0 10px">${lastTxt} Am besten vergleichbar: morgens, nach dem WC, vor dem Frühstück.</p>
    <form id="weighForm" class="row" style="gap:8px;align-items:flex-end">
      <input type="hidden" name="date" value="${today}">
      <div class="field grow" style="margin:0"><label for="wWeight">Gewicht heute (kg)</label><input id="wWeight" name="weight" type="number" inputmode="decimal" step="0.1" min="25" max="350" required placeholder="${dec1(last ? last.weight : state.profile.weight)}"></div>
      <button class="btn primary" type="submit">Speichern</button>
    </form>
    <button class="btn small" style="margin-top:8px" data-action="weigh-later">Morgen erinnern</button>
  </div>`;
}

// ---------------------------------------------------------------- Verlauf
async function bodyCardHTML(entries) {
  const today = localDate();
  const todayEntry = entries.find((e) => e.date === today);
  const p = state.profile;
  const goal = goalOf(p);
  const w = weightEntries(entries);
  const lastW = w.length ? Number(w[w.length - 1].weight) : p.weight;
  const corr = corridorOf(p, lastW);
  const tr = weightTrend(entries, today);
  const a = assess(tr, corr);
  const wc = waistChange(entries);
  const corrText = `Zielkorridor für „${esc(goal.label)}“: ${rangeText(corr.loKg, corr.hiKg, 'kg')} pro Woche (${rangeText(corr.lo, corr.hi, '%')}) – ${esc(corr.note)}.`;
  const status = tr
    ? `<div class="trend state-${a.state}"><span class="badge" aria-hidden="true">${a.icon}</span>
        <span><b>${signed(tr.kgPerWeek, 2)} kg pro Woche</b> (${signed(tr.pctPerWeek, 2)} %) · <span class="trend-label">${esc(a.label)}</span><br>
        <span class="tiny muted">Trend der letzten 3 Wochen aus ${tr.n} Messungen.</span></span></div>`
    : `<div class="trend state-info"><span class="badge" aria-hidden="true">i</span><span class="small">Für eine Tempo-Einschätzung brauche ich mind. 4 Messungen über mind. 7 Tage${w.length ? ` (bisher ${w.length})` : ''}.</span></div>`;
  const waistHTML = wc
    ? `<p class="small" style="margin:10px 0 0">Bauchumfang: <b>${dec1(wc.last.waist)} cm</b>${wc.delta !== null ? ` · ${signed(wc.delta)} cm seit ${esc(new Date(wc.ref.date + 'T12:00:00').toLocaleDateString('de-AT', { day: 'numeric', month: 'short' }))}` : ' <span class="muted">(Vergleich ab 2 Wochen Abstand)</span>'}</p>`
    : '';
  const recompTip = goal.sport
    ? `<p class="tiny muted" style="margin:8px 0 0">${goal.value === 'recomp'
      ? 'Gutes Zeichen: Gewicht stabil bis leicht fallend, Bauchumfang sinkt, Kraftwerte im Training steigen. Die Waage allein zeigt Rekomposition schlecht.'
      : 'Achte neben dem Gewicht auf Bauchumfang und Kraftwerte im Training.'}</p>`
    : '';
  const list = entries.slice().reverse();
  return `<div class="card" id="bodyCard">
    <h3>Gewicht &amp; Bauchumfang</h3>
    <form class="form body-form" id="bodyForm">
      <div class="field"><label for="bWeight">Gewicht (kg)</label><input id="bWeight" name="weight" type="number" inputmode="decimal" step="0.1" min="25" max="350" required value="${todayEntry?.weight ?? ''}" placeholder="${dec1(lastW)}"></div>
      <div class="field"><label for="bWaist">Bauchumfang (cm)</label><input id="bWaist" name="waist" type="number" inputmode="decimal" step="0.5" min="40" max="250" value="${todayEntry?.waist ?? ''}" placeholder="optional"></div>
      <div class="field"><label for="bDate">Datum</label><input id="bDate" name="date" type="date" value="${today}" max="${today}" data-action="body-date"></div>
      <button type="submit" class="btn primary">Speichern</button>
    </form>
    <p class="tiny muted" style="margin:8px 0 0">Am besten täglich morgens nach dem Klo wiegen; Tageswerte schwanken stark (Wasser, Salz, Verdauung) – aussagekräftig ist der Trend. Bauchumfang immer an derselben Stelle messen.</p>
    ${status}
    <p class="tiny muted" style="margin:6px 0 0">${corrText}</p>
    ${w.length ? '<div id="weightChart"></div>' : ''}
    ${w.length ? `<div class="wc-legend" aria-hidden="true"><span><i class="wc-key dot"></i>Tageswert</span><span><i class="wc-key line"></i>7-Tage-Schnitt</span>${w.length > 1 ? '<span><i class="wc-key band"></i>Zielkorridor</span>' : ''}</div>` : ''}
    ${waistHTML}
    ${recompTip}
    ${list.length ? `<details style="margin-top:10px"><summary class="small">Alle Messungen (${list.length})</summary>
      <table class="targets body-list"><thead><tr><th>Datum</th><th class="num">Gewicht</th><th class="num">Bauch</th><th></th></tr></thead><tbody>
      ${list.map((e) => `<tr><td>${esc(new Date(e.date + 'T12:00:00').toLocaleDateString('de-AT', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' }))}</td>
        <td class="num">${e.weight ? dec1(e.weight) + ' kg' : '–'}</td><td class="num">${e.waist ? dec1(e.waist) + ' cm' : '–'}</td>
        <td class="num"><button class="icon-btn" style="font-size:16px;width:32px;height:32px" data-action="body-delete" data-date="${e.date}" aria-label="Messung vom ${esc(e.date)} löschen">🗑</button></td></tr>`).join('')}
      </tbody></table></details>` : ''}
  </div>`;
}

function drawBodyChart(entries) {
  const host = $('#weightChart');
  if (!host) return;
  const today = localDate();
  const w = weightEntries(entries);
  const avg = movingAvg(entries);
  const lastW = w.length ? Number(w[w.length - 1].weight) : state.profile.weight;
  const corr = corridorOf(state.profile, lastW);
  // Korridor ab Beginn des 3-Wochen-Fensters (bzw. erster Messung), Startwert = 7-Tage-Schnitt dort
  const from = shiftDate(today, -20);
  const anchorIdx = w.findIndex((e) => e.date >= from);
  let corridor = null;
  if (w.length > 1 && anchorIdx >= 0 && anchorIdx < w.length - 1) {
    corridor = { from: w[anchorIdx].date, start: avg[anchorIdx].avg, loKgWeek: corr.loKg, hiKgWeek: corr.hiKg };
  }
  drawWeightChart(host, { points: w, avg, today, corridor });
}

async function renderHistory() {
  const view = $('#view-history');
  const days = 14;
  const to = localDate();
  const from = shiftDate(to, -(days - 1));
  const list = await mealStore.range(from, to);
  const entries = await bodyStore.all();
  const byDate = new Map();
  for (const m of list) {
    if (!byDate.has(m.date)) byDate.set(m.date, []);
    byDate.get(m.date).push(m);
  }
  const { targets: t } = targets();
  const rows = [];
  let sumK = 0;
  let nDays = 0;
  for (let i = 0; i < days; i++) {
    const d = shiftDate(to, -i);
    const ms = byDate.get(d) || [];
    const tot = dayTotals(ms);
    if (ms.length) {
      sumK += tot.k;
      nDays++;
    }
    const st = meterState('target', tot.k, t.k);
    rows.push(`<button class="day-row" data-action="goto-day" data-date="${d}" aria-label="${esc(dateLabel(d))}: ${fmt(tot.k, 'kcal')} kcal">
      <span class="small"><b>${esc(dateLabel(d))}</b><br><span class="muted tiny">${ms.length} Mahlz.</span></span>
      <span class="meter kind-target state-${ms.length ? st.state : 'progress'}" style="display:block">${trackHTML(ms.length ? st : { ...st, state: 'progress' }, 'span')}</span>
      <span class="day-kcal">${ms.length ? `${fmt(tot.k, 'kcal')} kcal` : '–'}</span>
    </button>`);
  }
  view.innerHTML = `
    ${await bodyCardHTML(entries)}
    <div class="card">
      <h3>Essen – letzte 14 Tage</h3>
      <div class="kv" style="margin-bottom:8px"><span class="muted">Ø an erfassten Tagen</span><span>${nDays ? fmt(sumK / nDays, 'kcal') + ' kcal' : '–'}</span>
      <span class="muted">Dein Ziel</span><span>${fmt(t.k, 'kcal')} kcal</span></div>
      ${rows.join('')}
    </div>
    <p class="foot">Tippe auf einen Tag, um ihn zu öffnen.</p>`;
  drawBodyChart(entries);
}

async function saveBodyForm(form) {
  const fd = new FormData(form);
  const num = (k) => {
    const v = String(fd.get(k) ?? '').replace(',', '.').trim();
    return v === '' ? null : Number(v);
  };
  const date = String(fd.get('date') || localDate());
  const weight = num('weight');
  const waist = num('waist');
  if (!weight || weight < 25 || weight > 350) return toast('Bitte ein gültiges Gewicht eingeben.');
  if (waist !== null && (waist < 40 || waist > 250)) return toast('Bauchumfang bitte in cm (40–250).');
  await bodyStore.put({ date, weight: Math.round(weight * 10) / 10, waist: waist === null ? null : Math.round(waist * 10) / 10, updated: new Date().toISOString() });
  requestPersistence();
  // Neueste Messung = aktuelles Profilgewicht (für Tagesziele)
  const all = weightEntries(await bodyStore.all());
  const newest = all[all.length - 1];
  let msg = 'Messung gespeichert';
  if (newest && newest.date === date && Math.abs(state.profile.weight - newest.weight) >= 0.05) {
    state.profile.weight = newest.weight;
    persistProfile();
    msg += ' · Profilgewicht aktualisiert';
  }
  await render();
  toast(msg);
}

// ---------------------------------------------------------------- Profil
function segHTML(name, options, current) {
  return `<div class="seg" role="radiogroup">${options
    .map((o) => `<button type="button" role="radio" aria-checked="${String(o.value) === String(current)}" class="${String(o.value) === String(current) ? 'on' : ''}" data-action="seg" data-name="${name}" data-value="${o.value}">${esc(o.label)}</button>`)
    .join('')}</div>`;
}

async function renderProfile() {
  const view = $('#view-profile');
  const p = state.profile;
  const { targets: t, auto, bmr, tdee, floorApplied } = targets();
  const pal = PAL_LEVELS.find((x) => x.value === p.pal) || PAL_LEVELS[1];
  const goal = goalOf(p);
  const cached = await recognizer.modelCached();
  const customs = allFoods().filter((f) => f.src === 'EIGEN' || f.src === 'OFF');
  const ai = online.loadSettings();
  const aiKey = online.activeKey(ai);
  const aiMode = aiKey ? ai.mode : 'offline';
  const isGemini = ai.provider === 'gemini';
  const meta = foodsMeta();

  view.innerHTML = `
  <div class="card">
    <h3>Dein Profil</h3>
    <div class="form" id="profileForm">
      <div class="field full"><span class="lbl">Geschlecht (für die Grundumsatz-Formel)</span>
        ${segHTML('sex', [{ value: 'w', label: 'weiblich' }, { value: 'm', label: 'männlich' }, { value: 'd', label: 'divers/k. A.' }], p.sex)}</div>
      <div class="field"><label for="pAge">Alter (Jahre)</label><input id="pAge" type="number" inputmode="numeric" min="14" max="110" value="${p.age}" data-field="age"></div>
      <div class="field"><label for="pHeight">Größe (cm)</label><input id="pHeight" type="number" inputmode="numeric" min="120" max="230" value="${p.height}" data-field="height"></div>
      <div class="field"><label for="pWeight">Gewicht (kg)</label><input id="pWeight" type="number" inputmode="decimal" step="0.1" min="30" max="300" value="${p.weight}" data-field="weight"></div>
      <div class="field full"><label for="pGoal">Ziel</label><select id="pGoal" data-field="goal">${GOALS.map((g) => `<option value="${g.value}" ${g.value === p.goal ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}</select></div>
      <div class="field full"><label for="pPal">Aktivität im Alltag</label>
        <select id="pPal" data-field="pal">${PAL_LEVELS.map((l) => `<option value="${l.value}" ${l.value === p.pal ? 'selected' : ''}>${esc(l.label)}</option>`).join('')}</select>
        <span class="tiny muted">${esc(pal.hint)}</span></div>
    </div>
    <div class="kv" style="margin-top:14px">
      <span class="muted">Grundumsatz (Mifflin-St Jeor)</span><span>${fmt(bmr, 'kcal')} kcal</span>
      <span class="muted">× Aktivität (PAL ${String(p.pal).replace('.', ',')})</span><span>${fmt(tdee, 'kcal')} kcal</span>
      <span class="muted">Ziel: ${esc(goal.label)}${goal.hint ? ` (${esc(goal.hint)})` : ''}</span><span>${fmt(auto.k, 'kcal')} kcal</span>
    </div>
    ${goal.sport ? `<div class="notice" style="margin-top:10px">Dieses Ziel setzt regelmäßiges Krafttraining voraus – ${goal.value === 'muscle' ? 'ohne Trainingsreiz wird der Überschuss großteils als Fett gespeichert' : goal.value === 'recomp' ? 'ohne Trainingsreiz baut der Körper keine Muskeln auf, und im Defizit geht eher Muskulatur verloren' : 'ohne Trainingsreiz geht beim Abnehmen mehr Muskulatur verloren'}. Die Werte sind Orientierungen aus Sportstudien, keine Garantie.</div>` : ''}
    ${floorApplied ? `<div class="notice warn" style="margin-top:10px">Der Wert wurde auf 1.200 kcal angehoben (Sicherheitsuntergrenze der App). Für stärkere Defizite bitte ärztlich begleiten lassen.</div>` : ''}
    <p class="tiny muted" style="margin:10px 0 0">Formeln liefern Durchschnittswerte; dein tatsächlicher Bedarf kann um 10 % und mehr abweichen. Beobachte dein Gewicht über einige Wochen und passe das Ziel unten bei Bedarf an.</p>
  </div>

  <div class="card">
    <h3>Tagesziele</h3>
    <p class="tiny muted" style="margin:-4px 0 8px">${goal.sport ? `Automatisch: Protein, Fett und Energie nach Sportstudien (Ziel „${esc(goal.label)}“), Kohlenhydrate = Rest der Energie, übrige Werte nach DGE/ÖGE.` : 'Automatisch nach DGE/ÖGE-Referenzwerten.'} Eigene Werte (z. B. von deiner Ernährungsberatung) kannst du rechts eintragen – leer lassen = automatisch.</p>
    <table class="targets">
      <thead><tr><th>Nährstoff</th><th class="num">Auto</th><th class="num">Eigener Wert</th></tr></thead>
      <tbody>
      ${[...NUTRIENTS, FLUID].map((n) => `<tr>
        <td>${esc(n.label)}<br><span class="tiny muted">${n.kind === 'max' ? 'Obergrenze' : n.kind === 'min' ? 'Mindestmenge' : 'Richtwert'}${n.key === 'pr' ? ` · ${proteinPerKg(p).toFixed(1).replace('.', ',')} g/kg` : ''}${n.key === 'ch' && goal.sport ? ' · Rest der Energie' : ''}${n.key === 'f' && goal.fatShare ? ` · ${Math.round(goal.fatShare * 100)} % der Energie` : ''}</span></td>
        <td class="num">${fmt(auto[n.key], n.unit)} ${n.unit}</td>
        <td class="num"><input type="number" inputmode="decimal" step="any" min="0" placeholder="auto" value="${p.overrides?.[n.key] ?? ''}" data-override="${n.key}" aria-label="Eigener Wert ${esc(n.label)}"></td></tr>`).join('')}
      </tbody>
    </table>
    <details class="micro-targets" style="margin-top:12px"${MICROS.some((n) => p.overrides?.[n.key] !== undefined) ? ' open' : ''}>
      <summary>Mikronährstoffe</summary>
      <p class="tiny muted" style="margin:6px 0 8px">Automatisch nach DGE/ÖGE für ${p.sex === 'w' ? 'Frauen' : p.sex === 'm' ? 'Männer' : 'Erwachsene (Mittel aus Frauen/Männer)'}${p.sex !== 'm' ? `, ${p.age} Jahre` : ''}. Bei ärztlich festgestelltem Mangel oder anderer Empfehlung eigenen Wert eintragen.</p>
      <table class="targets">
        <thead><tr><th>Nährstoff</th><th class="num">Auto</th><th class="num">Eigener Wert</th></tr></thead>
        <tbody>
        ${MICROS.map((n) => `<tr>
          <td>${esc(n.label)}<br><span class="tiny muted">Mindestmenge${n.key === 'vd' ? ' · ohne Sonne' : ''}</span></td>
          <td class="num">${fmt(auto[n.key], n.unit)} ${n.unit}</td>
          <td class="num"><input type="number" inputmode="decimal" step="any" min="0" placeholder="auto" value="${p.overrides?.[n.key] ?? ''}" data-override="${n.key}" aria-label="Eigener Wert ${esc(n.label)}"></td></tr>`).join('')}
        </tbody>
      </table>
    </details>
    <p class="tiny muted" style="margin:8px 0 0">Aktiv: ${fmt(t.k, 'kcal')} kcal · Protein ${fmt(t.pr, 'g')} g · Fett ${fmt(t.f, 'g')} g · KH ${fmt(t.ch, 'g')} g</p>
  </div>

  <div class="card" id="aiCard">
    <h3>Bilderkennung</h3>
    <div class="field full"><span class="lbl">Fotos auswerten</span>
      ${segHTML('aimode', [{ value: 'online', label: 'Online' }, { value: 'offline', label: 'Offline (Gerät)' }], aiMode)}</div>
    <p class="small muted" style="margin:10px 0">${aiMode === 'online'
      ? `Aktiv: <b>Online mit ${esc(online.activeLabel(ai))}</b>${isGemini ? ' (kostenlos)' : ' (<b>kostenpflichtig</b>)'}. Erkennt die Komponenten, schätzt die Mengen und nimmt die Nährwerte aus der Schweizer Nährwertdatenbank bzw. bei Markenprodukten aus Open Food Facts. Ohne Internet nutzt die App automatisch die Offline-Erkennung.`
      : `Aktiv: <b>Offline</b>. Die Erkennung läuft auf dem Gerät (ungenauer, nur Vorschläge, keine Mengen). Für die genauere Online-Analyse unten einen kostenlosen Gemini-Schlüssel speichern.`}</p>

    <h4 class="sub-h">Online-Analyse</h4>
    <div class="field full"><span class="lbl">Dienst</span>
      ${segHTML('aiprov', [{ value: 'gemini', label: 'Google Gemini – kostenlos' }, { value: 'claude', label: 'Claude – kostenpflichtig' }], ai.provider)}</div>
    <div class="field full" style="margin-top:10px"><label for="aiKey">API-Schlüssel (${isGemini ? 'Google AI Studio' : 'Anthropic'})</label>
      <div class="row"><input id="aiKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${aiKey ? `gespeichert (endet auf …${esc(aiKey.slice(-4))})` : isGemini ? 'Schlüssel aus Google AI Studio' : 'sk-ant-…'}"><button class="btn small" data-action="ai-key-save">Speichern</button></div>
      ${aiKey ? '<div class="chips" style="margin-top:6px"><button class="btn small" data-action="ai-key-test">Schlüssel testen</button><button class="btn small danger" data-action="ai-key-delete">Schlüssel entfernen</button></div>' : ''}</div>
    ${isGemini ? `
    <div class="field full" style="margin-top:10px"><label for="aiModel">Modell</label>
      <select id="aiModel" data-action="ai-model"><option value="auto" ${ai.gmodel === 'auto' ? 'selected' : ''}>Automatisch (empfohlen)${ai.gmodel === 'auto' && ai.gworking ? ` – zuletzt ${esc((ai.gmodels.find((m) => m.id === ai.gworking) || { label: ai.gworking }).label)}` : ''}</option>${(ai.gmodels || []).map((m) => `<option value="${esc(m.id)}" ${m.id === ai.gmodel ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
      <span class="tiny muted">„Automatisch“ nimmt das beste Flash-Modell und weicht auf ein anderes aus, wenn dessen Gratis-Kontingent aufgebraucht ist. Die Liste füllt sich beim Testen des Schlüssels.</span></div>
    <div class="notice" style="margin-top:10px"><b>Kostenlos:</b> Ohne verknüpftes Abrechnungskonto (Billing) gibt es bei Google nur das Gratis-Kontingent – es kann also nichts verrechnet werden. Ist das Kontingent aufgebraucht, lehnt Google weitere Anfragen ab; dann hilft die Offline-Erkennung oder die Suche. Wie viele Fotos pro Tag gratis sind, legt Google fest und zeigt es in AI Studio an.</div>
    <details style="margin-top:8px"><summary class="small">So bekommst du einen kostenlosen Schlüssel</summary>
      <ol class="small muted" style="padding-left:20px;margin:6px 0">
        <li><a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com</a> mit deinem Google-Konto öffnen und den Bedingungen zustimmen.</li>
        <li>„API-Schlüssel erstellen“ (Create API key) wählen, kopieren und oben einfügen.</li>
        <li><b>Kein</b> Abrechnungskonto einrichten und kein Guthaben kaufen – dann bleibt es kostenlos.</li>
        <li>„Speichern“ tippen: Die App prüft den Schlüssel und ob dein Konto ein Gratis-Kontingent hat (das entscheidet Google automatisch).</li>
      </ol></details>
    <details><summary class="small">Datenschutz &amp; Sicherheit</summary>
      <p class="small muted">Bei der Online-Analyse gehen das Foto (verkleinert auf höchstens 1280 Pixel), dein optionaler Hinweis und die Namensliste der Nährwertdatenbank an die Gemini API von Google; Suchbegriffe bzw. Barcodes von Markenprodukten an Open Food Facts. Profil, Gewicht und Tagebuch werden nicht übertragen.</p>
      <p class="small muted">Laut den Zusatzbedingungen der Gemini API (Stand Dezember 2026) gelten für Nutzer im EWR, in der Schweiz und in Großbritannien die Datenregeln der kostenpflichtigen Dienste auch für das Gratis-Kontingent: Google verwendet die Inhalte dann nicht zur Verbesserung seiner Produkte. Außerhalb dieser Regionen darf Google Inhalte aus dem Gratis-Kontingent dafür nutzen, und Menschen können sie prüfen. Bitte bei Google nachlesen, das ist keine Rechtsberatung.</p>
      <p class="small muted">Der Schlüssel liegt nur im Speicher dieses Browsers und ist nicht Teil der Datensicherung. In AI Studio kannst du ihn jederzeit löschen.</p></details>` : `
    <div class="notice warn" style="margin-top:10px"><b>Kostenpflichtig:</b> Claude rechnet jede Analyse über dein Guthaben in der Claude Console ab (Schätzung: von unter 1 Cent bis ca. 10 Cent pro Foto, je nach Modell). Für die kostenlose Variante oben „Google Gemini“ wählen.</div>
    <div class="field full" style="margin-top:10px"><label for="aiModel">Modell</label>
      <select id="aiModel" data-action="ai-model">${online.MODELS.map((m) => `<option value="${m.id}" ${m.id === ai.model ? 'selected' : ''}>${esc(m.label)} – ${esc(m.hint)}</option>`).join('')}</select>
      <span class="tiny muted">Kosten pro Foto sind grobe Schätzungen (abhängig von Foto und Anzahl der Komponenten). Nach jeder Analyse zeigt die App den berechneten Betrag.</span></div>
    <p class="small" style="margin:10px 0 6px">Verbrauch diesen Monat laut App: <b>≈ ${fmtUSD(online.spentThisMonth())}</b> <span class="tiny muted">(maßgeblich ist die Abrechnung in der Claude Console)</span></p>
    <details><summary class="small">So bekommst du einen API-Schlüssel</summary>
      <ol class="small muted" style="padding-left:20px;margin:6px 0">
        <li>Auf <a href="https://platform.claude.com" target="_blank" rel="noopener">platform.claude.com</a> ein Konto anlegen. Das ist ein eigenes Konto, unabhängig von einem Claude-Abo.</li>
        <li>Unter <b>Billing</b> Guthaben kaufen (mindestens 5 US-$; es gibt keine Gratis-Stufe). Max-, Ultra- und Team-Abos enthalten monatliches API-Guthaben, das man dort verknüpfen kann.</li>
        <li>Unter <b>Spend limits</b> ein Monatslimit setzen, z. B. 5 $. Mehr kann dann nicht verbraucht werden.</li>
        <li>Unter <b>API keys</b> einen eigenen Schlüssel „Teller“ erstellen, kopieren und oben einfügen.</li>
      </ol></details>
    <details><summary class="small">Datenschutz &amp; Sicherheit</summary>
      <p class="small muted">Bei der Online-Analyse gehen das Foto (verkleinert auf höchstens 1280 Pixel) und dein optionaler Hinweis direkt an die Anthropic-API; Suchbegriffe bzw. Barcodes von Markenprodukten an Open Food Facts. Profil, Gewicht und Tagebuch werden nicht übertragen.</p>
      <p class="small muted">Der Schlüssel liegt nur im Speicher dieses Browsers und ist nicht Teil der Datensicherung. Wer dein entsperrtes Gerät benutzt, könnte ihn auslesen – deshalb einen eigenen Schlüssel mit Ausgabenlimit verwenden, den du in der Console jederzeit löschen kannst.</p></details>`}

    <h4 class="sub-h">Offline-Erkennung (Ersatz ohne Internet)</h4>
    <p class="small muted" style="margin:0 0 10px">${esc(recognizer.MODEL_INFO.name)}. Läuft komplett auf deinem Gerät. Einmaliger Download von ca. 100 MB (Modell 84 MB + Laufzeit 15 MB).</p>
    <div class="row between"><span class="small">Status: <b id="modelStatus">${recognizer.isReady() ? 'geladen ✓' : cached ? 'heruntergeladen ✓' : 'noch nicht geladen'}</b></span>
      <button class="btn small" data-action="model-load" ${recognizer.isReady() ? 'disabled' : ''}>${cached ? 'Initialisieren' : 'Jetzt laden'}</button></div>
    <div class="progress" id="modelProgress" hidden style="margin-top:10px"><i></i></div>
  </div>

  ${suppCardHTML()}

  <div class="card">
    <div class="row between"><h3 style="margin:0">Eigene Lebensmittel &amp; Produkte</h3><button class="btn small" data-action="custom-new">＋ Neu</button></div>
    <p class="tiny muted" style="margin:6px 0 8px">Selbst angelegt (z. B. von der Nährwerttabelle der Verpackung) oder online in Open Food Facts gefunden.</p>
    ${customs.length ? customs.map((f) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--hair)"><span class="small">${esc(f.n)}${f.src === 'OFF' ? '<span class="tag">PRODUKT</span>' : ''} <span class="muted">· ${fmt(f.k, 'kcal')} kcal/100 ${f.u}</span></span><span><button class="btn small" data-action="custom-edit" data-id="${f.id}">Bearbeiten</button></span></div>`).join('') : '<p class="small muted" style="margin:0">Noch keine.</p>'}
  </div>

  <div class="card">
    <h3>Daten</h3>
    <p class="tiny muted" style="margin:-4px 0 10px">Alles liegt nur auf diesem Gerät (Browser-Speicher). Lege ab und zu eine Sicherung an.</p>
    <div class="chips">
      <button class="btn small" data-action="export">Sicherung exportieren</button>
      <button class="btn small" data-action="import">Sicherung importieren</button>
      <button class="btn small danger" data-action="wipe">Alle Mahlzeiten löschen</button>
    </div>
  </div>

  <div class="card small">
    <h3>Über die Werte</h3>
    <details><summary>Woher kommen die Nährwerte?</summary>
      <p class="muted">${esc(meta?.source || '')}. ${meta?.count || ''} Einträge pro 100 g bzw. 100 ml. Einträge mit „Rezept“ sind von dieser App aus Datenbank-Zutaten zusammengesetzt (Schätzung, ohne Garverluste und ohne zugesetztes Salz). Standardportionen sind Schätzwerte.</p>
      <p class="muted">Markenprodukte: Packungsangaben aus Open Food Facts (Open Database License), von Freiwilligen erfasst und nicht amtlich geprüft. Komponenten mit „KI-Schätzung“: Werte von der KI (Gemini bzw. Claude) geschätzt, weil kein passender Eintrag gefunden wurde.</p></details>
    <details><summary>Wie genau ist die Foto-Erkennung?</summary>
      <p class="muted"><b>Online (Gemini bzw. Claude):</b> erkennt auch gemischte Teller, Beilagen, Getränke und Verpackungen und schätzt die Menge anhand von Teller, Besteck und Packungsgröße. Die Mengen bleiben Schätzungen – Fett in der Pfanne, Soßen und verdeckte Zutaten sieht auch die KI nicht sicher. Eine eigene Genauigkeitsmessung gibt es dafür (noch) nicht.</p>
      <p class="muted"><b>Offline:</b> Das Modell erkennt, <em>was</em> wahrscheinlich auf dem Teller liegt – nicht wie viel und nicht, wie viel Öl, Butter oder Sahne verwendet wurde. Diese beiden Punkte machen in der Praxis den größten Fehler aus. Prüfe deshalb immer den Vorschlag und passe die Menge an.</p>
      <p class="muted">Eigener Test mit 960 Fotos aus dem Food-101-Datensatz (24 Gerichtsarten mit Gegenstück in der Datenbank): Der erste Vorschlag war in 55 % der Fälle passend, unter den ersten fünf in 82 %. Gut: Pizza, Burger, Pfannkuchen, Risotto, Steak. Schwach: Hummus, Krapfen, Chicken Wings. Für typisch österreichische Gerichte gibt es keine Messung.</p>
      <p class="muted"> Bestätigte Fotos werden lokal gespeichert und helfen bei ähnlichen Gerichten beim nächsten Mal.</p></details>
    <details><summary>Woher kommen die Tagesziele?</summary>
      <p class="muted">DGE/ÖGE-Referenzwerte: Protein 0,8 g/kg (ab 65: 1,0 g/kg), Fett 30 % der Energie, ges. Fettsäuren max. 10 %, Kohlenhydrate &gt; 50 %, Ballaststoffe mind. 30 g, Salz bis 6 g. Freie Zucker &lt; 10 % der Energie (DAG/DDG/DGE 2018). Energie: Mifflin-St Jeor × PAL.</p>
      <p class="muted">Muskelaufbau: +10 % Energie (Empfehlung 10–20 % Überschuss, Zunahme ca. 0,25–0,5 % des Körpergewichts pro Woche; Iraki et al. 2019), Protein 1,6 g/kg (Morton et al. 2018; ISSN 2017: 1,4–2,0 g/kg). Fett ab &amp; Muskeln auf: −10 % Energie (kleines Defizit; laut einer Meta-Analyse bremst ein Defizit den Muskelzuwachs, ab etwa 500 kcal/Tag stark – Murphy &amp; Koehler; die Schwelle ist umstritten), Protein 2,0 g/kg, Fett 25 %. Muskeln definieren: −15 % Energie (Ziel: 0,5–1 % des Körpergewichts pro Woche abnehmen; Helms et al. 2014), Protein 2,0 g/kg (Näherung für 2,3–3,1 g/kg fettfreie Masse), Fett 25 %. Bei allen drei: Kohlenhydrate = Rest, nur mit Krafttraining sinnvoll.</p></details>
  </div>
  <p class="foot">Teller · lokal &amp; offline · keine medizinische Beratung</p>
  `;
}

// ---------------------------------------------------------------- Rendering & Navigation
async function render() {
  for (const v of ['today', 'history', 'profile']) $(`#view-${v}`).hidden = state.tab !== v;
  document.querySelectorAll('.tab[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  $('#daynav').style.visibility = state.tab === 'today' ? 'visible' : 'hidden';
  $('#dayLabel').textContent = dateLabel(state.date);
  if (state.tab === 'today') await renderToday();
  else if (state.tab === 'history') await renderHistory();
  else await renderProfile();
}

async function setTab(tab, scrollId) {
  state.tab = tab;
  window.scrollTo({ top: 0 });
  await render();
  if (scrollId) document.getElementById(scrollId)?.scrollIntoView({ block: 'start' });
}

// ---------------------------------------------------------------- Entwurf (Mahlzeit)
function newDraft(extra = {}) {
  const now = new Date();
  const isToday = state.date === localDate(now);
  const ts = isToday ? now : new Date(state.date + 'T12:00:00');
  return {
    id: uid(),
    isNew: true,
    date: state.date,
    ts: ts.toISOString(),
    slot: guessSlot(isToday ? now : ts),
    items: [],
    photo: null,
    photoURL: null,
    embedding: null,
    recogTop: null,
    note: '',
    ...extra,
  };
}

// ---------- Menge: Portionen oder Stück
// Typische Stückgewichte (essbarer Anteil). SCHÄTZWERTE, eigene Annahmen aus Küchentabellen –
// nur Startwert, im Editor änderbar. Erste passende Regel gewinnt (Regex auf den Datenbank-Namen).
const PIECE_WEIGHTS = [
  [/^Erdbeere/, 12], [/^Himbeere/, 4], [/^Heidelbeere|^Blaubeere/, 1], [/^Kirsche/, 7], [/^Weintraube|^Traube/, 6],
  [/^Apfel/, 150], [/^Birne/, 160], [/^Banane/, 120], [/^Orange/, 150], [/^Mandarine|^Clementine/, 60],
  [/^Kiwi/, 70], [/^Pflaume|^Zwetschge/, 35], [/^Aprikose/, 40], [/^Pfirsich|^Nektarine/, 130], [/^Dattel/, 8],
  [/^Feige, getrocknet/, 20], [/^Feige/, 50],
  [/^Cherrytomate|^Cocktailtomate/, 15], [/^Tomate/, 100], [/^Kartoffel/, 100], [/^Karotte|^Rüebli/, 70],
  [/^Hühnerei|Ei, gekocht|Spiegelei/, 55], [/^Walnuss/, 5], [/^Haselnuss/, 1.5], [/^Mandel/, 1.2], [/^Cashew/, 1.5],
  [/^Gipfeli|^Croissant/, 45], [/^Semmeli|^Weggli|^Bürli|^Mütschli/, 50], [/Brezel|^Laugenbrezel/, 80],
  [/^Wienerli|^Frankfurter/, 50], [/^Cervelat/, 100], [/Knödel|Knöpfli/, 80], [/^Falafel/, 20],
  [/Chicken Nuggets|Poulet-Nuggets/, 18], [/^Sushi/, 30], [/^Praline/, 12], [/^Guetzli|Keks/, 8],
  [/^Lebkuchen/, 30], [/^Muffin/, 80], [/^Berliner|^Krapfen/, 70],
];
function pieceGuess(name) {
  for (const [re, g] of PIECE_WEIGHTS) if (re.test(name || '')) return g;
  return null;
}
const qtyRound = (v) => Math.round(v * 10) / 10;
/** Anzahl im aktuellen Modus: Stück oder Portionen (beides aus den Gramm abgeleitet). */
function qtyOf(it) {
  return it.mode === 'piece' && it.piece > 0 ? it.amount / it.piece : it.amount / (it.portion || 100);
}
function qtyText(v) {
  return qtyRound(v).toLocaleString('de-AT', { maximumFractionDigits: 1 });
}

function itemFromFood(food, amount) {
  return {
    foodId: food.id,
    name: food.n,
    amount: Math.round(amount ?? food.p ?? 100),
    unit: food.u || 'g',
    portion: food.p || 100,
    src: food.src,
    per100: per100Of(food),
  };
}

async function makeThumb(bitmap, max = 720) {
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
}

async function startFromFile(file) {
  if (!file) return;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      toast('Dieses Bildformat kann der Browser nicht öffnen.');
      return;
    }
  }
  const photo = await makeThumb(bitmap);
  state.draft = newDraft({ photo, photoURL: URL.createObjectURL(photo) });
  state.recog = { status: 'idle', progress: 0, text: '', result: null, error: null };
  openSheet();
  runRecognition(bitmap);
}

function runRecognition(bitmap) {
  if (online.useOnline()) return runOnline(bitmap);
  return runOffline(bitmap);
}

// ---------- Online (Gemini oder Claude + Open Food Facts)
async function runOnline(src, hint = '') {
  const draft = state.draft;
  if (!draft) return;
  state.ai.abort?.abort();
  const ctrl = new AbortController();
  state.ai = { status: 'running', text: 'Startet…', src, hint, abort: ctrl };
  state.recog = { status: 'idle' };
  renderSheet();
  try {
    const r = await online.analyzePhoto(src, {
      hint,
      signal: ctrl.signal,
      onStatus: (t) => {
        if (state.ai.abort !== ctrl) return;
        state.ai.text = t;
        const el = $('#aiText');
        if (el) el.textContent = t;
      },
    });
    if (state.draft !== draft || state.ai.abort !== ctrl) return;
    const items = await resolveAIItems(r);
    // Frühere KI-Komponenten ersetzen, selbst ergänzte (Suche, Kochfett) behalten
    draft.items = [...items, ...draft.items.filter((i) => !i.ai)];
    if (r.dish && (!draft.title || draft.titleFromAI)) {
      draft.title = r.dish;
      draft.titleFromAI = true;
    }
    state.ai = { status: 'done', src, hint, result: r };
  } catch (e) {
    if (state.ai.abort !== ctrl) return;
    console.error(e);
    state.ai = ctrl.signal.aborted ? { status: 'idle' } : { status: 'error', src, hint, error: await online.explainError(e) };
  }
  if (state.draft === draft) renderSheet();
}

async function saveOffProduct(p) {
  const f = off.toFood(p);
  await customFoods.put(f);
  addCustomToIndex(f);
  return getFood(f.id);
}

/** Ergebnis der KI -> Komponenten des Entwurfs (Datenbank, Open Food Facts oder Schätzung). */
async function resolveAIItems(r) {
  const out = [];
  for (const x of r.items) {
    const amount = Math.max(1, Math.min(3000, Math.round(Number(x.amount) || 0)));
    const meta = { ai: true, aiConf: ['hoch', 'mittel', 'niedrig'].includes(x.confidence) ? x.confidence : 'mittel', aiNote: String(x.reason || '').slice(0, 200) };
    let food = null;
    if (x.source === 'db') food = online.dbFood(x.db_id);
    if (!food && x.source === 'product' && r.products.has(String(x.product_code))) food = await saveOffProduct(r.products.get(String(x.product_code)));
    const count = Math.round(Number(x.count) || 0);
    if (count >= 1 && count <= 200) Object.assign(meta, { mode: 'piece', piece: Math.round((amount / count) * 10) / 10 });
    if (food) {
      out.push({ ...itemFromFood(food, amount), ...meta });
      continue;
    }
    out.push({
      foodId: null, name: String(x.name || 'Komponente').slice(0, 80), amount, unit: x.unit === 'ml' ? 'ml' : 'g',
      portion: amount, src: 'KI', per100: online.per100FromAI(x.per100), ...meta,
    });
  }
  return out;
}

// ---------- Offline (CLIP auf dem Gerät)
async function runOffline(bitmap) {
  const draft = state.draft;
  try {
    if (!recognizer.isReady()) {
      state.recog.status = 'loading';
      renderSheet();
      await recognizer.load((p, text) => {
        state.recog.progress = p;
        state.recog.text = text;
        const bar = $('#recogProgress i');
        if (bar) bar.style.width = `${Math.round(p * 100)}%`;
        const tx = $('#recogText');
        if (tx) tx.textContent = text;
      });
    }
    if (state.draft !== draft) return;
    state.recog.status = 'running';
    renderSheet();
    const history = (await mealStore.all()).filter((m) => m.embedding && m.id !== draft.id).slice(-800);
    const result = await recognizer.classify(bitmap, history);
    if (state.draft !== draft) return;
    draft.embedding = result.embedding;
    draft.recogTop = result.candidates.slice(0, 5).map((c) => ({ id: c.ids[0], p: Math.round(c.prob * 1000) / 1000 }));
    state.recog = { status: 'done', result, progress: 1, text: '', error: null };
  } catch (e) {
    console.error(e);
    state.recog = { status: 'error', error: String(e.message || e), progress: 0, text: '', result: null };
  }
  renderSheet();
}

function openSheet() {
  $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden';
  renderSheet();
}

function closeSheet() {
  state.ai.abort?.abort();
  state.ai = { status: 'idle' };
  $('#sheet').hidden = true;
  document.body.style.overflow = '';
  if (state.draft?.photoURL && state.draft.isNew) URL.revokeObjectURL(state.draft.photoURL);
  state.draft = null;
}

function aiSourcesText(items) {
  const c = { db: 0, off: 0, ki: 0 };
  for (const it of items) {
    if (!it.ai) continue;
    if (it.src === 'KI') c.ki++;
    else if (it.src === 'OFF') c.off++;
    else c.db++;
  }
  return [c.db && `${c.db}× Nährwertdatenbank`, c.off && `${c.off}× Open Food Facts`, c.ki && `${c.ki}× KI-Schätzung`].filter(Boolean).join(', ');
}

function aiHTML() {
  const a = state.ai;
  const d = state.draft;
  if (a.status === 'running') {
    return `<div class="card"><div class="row"><span class="spinner"></span><b class="small" id="aiText" aria-live="polite">${esc(a.text)}</b></div>
      <p class="tiny muted" style="margin:6px 0 8px">Online-Analyse${online.isFree() ? ' (kostenlos)' : ''} – kann bis zu einer Minute dauern.</p>
      <button class="btn small" data-action="ai-cancel">Abbrechen</button></div>`;
  }
  const hintField = `<div class="row" style="margin-top:8px"><input id="aiHint" type="text" maxlength="300" placeholder="z. B. mit Topfen, halbe Portion, Cola zero" value="${esc(a.hint || '')}" aria-label="Hinweis für die Analyse"><button class="btn small" data-action="ai-retry">Neu analysieren</button></div>`;
  if (a.status === 'error') {
    return `<div class="notice warn"><strong>Online-Analyse fehlgeschlagen.</strong><br>${esc(a.error)}
      <div class="chips" style="margin-top:8px"><button class="btn small" data-action="ai-retry">Nochmal versuchen</button><button class="btn small" data-action="ai-offline">Offline-Erkennung verwenden</button></div>
      <div class="tiny" style="margin-top:6px">Einstellungen: Profil → Bilderkennung. Eintragen geht auch über „Komponente suchen“.</div></div>`;
  }
  if (a.status !== 'done') return '';
  const r = a.result;
  if (r.notFood || !r.items.length) {
    return `<div class="notice warn"><strong>Kein Essen erkannt.</strong> ${esc(r.notes)}<br>Gib einen Hinweis und analysiere neu, oder suche die Komponenten.${hintField}</div>`;
  }
  const meta = [r.modelLabel, `${Math.round(r.ms / 1000)} s`, r.free ? 'kostenlos' : r.costUSD !== null ? `≈ ${fmtUSD(r.costUSD)}` : ''].filter(Boolean).join(' · ');
  return `<div class="card stack ai-card">
    <div class="row between" style="align-items:flex-start"><b class="small">✓ Online erkannt: ${esc(r.dish)}</b><span class="tiny muted" style="white-space:nowrap">${esc(meta)}</span></div>
    ${r.notes ? `<p class="small muted" style="margin:0">${esc(r.notes)}</p>` : ''}
    <p class="tiny muted" style="margin:0">Komponenten und Mengen sind Schätzungen der KI – bitte prüfen und anpassen. Nährwerte: ${esc(aiSourcesText(d.items) || '–')}.</p>
    <details><summary class="small">Falsch erkannt? Hinweis geben</summary>${hintField}</details>
  </div>`;
}

function recogHTML() {
  const d = state.draft;
  if (!d.photo) return '';
  if (state.ai.status !== 'idle') return aiHTML();
  const r = state.recog;
  if (r.status === 'idle') {
    // gespeicherte Mahlzeit mit Foto: Analyse auf Wunsch
    return online.hasKey() ? `<button class="btn block" data-action="ai-run">Foto online analysieren${online.isFree() ? ' (kostenlos)' : ''}</button>` : '';
  }
  if (r.status === 'loading') {
    return `<div class="card"><div class="row"><span class="spinner"></span><b class="small">Bilderkennung wird vorbereitet…</b></div>
      <p class="tiny muted" style="margin:6px 0 8px">Beim ersten Mal wird das Modell (ca. 100 MB) heruntergeladen. Danach geht das offline und schnell.</p>
      <div class="progress" id="recogProgress"><i style="width:${Math.round(r.progress * 100)}%"></i></div>
      <div class="tiny muted" id="recogText" style="margin-top:4px">${esc(r.text)}</div></div>`;
  }
  if (r.status === 'running') return `<div class="card row"><span class="spinner"></span><span class="small">Erkenne Gericht…</span></div>`;
  if (r.status === 'error') {
    return `<div class="notice warn"><strong>Bilderkennung nicht verfügbar.</strong><br>${esc(r.error)}<br>Du kannst das Gericht trotzdem über die Suche eintragen.</div>`;
  }
  const res = r.result;
  const chosen = new Set(d.items.map((i) => i.foodId));
  const top = res.candidates[0];
  const unsure = top.prob < 0.35;
  const simHTML = res.similar.length
    ? `<div class="stack"><div class="small"><b>Sieht aus wie ein früherer Eintrag</b></div>${res.similar
        .map(({ meal, sim }) => `<button class="cand" data-action="use-similar" data-id="${meal.id}">
          <span class="cand-name">${esc(autoTitle(meal.items))}</span>
          <span class="cand-prob">${Math.round(sim * 100)} % ähnlich</span>
          <span class="cand-sub">${esc(dateLabel(meal.date))} · ${meal.items.map((i) => `${i.amount} ${i.unit}`).join(' + ')} · ${fmt(mealTotals(meal).k, 'kcal')} kcal – übernehmen</span></button>`)
        .join('')}</div>`
    : '';
  const cands = res.candidates
    .slice(0, 6)
    .map((c) => {
      const f = getFood(c.ids[0]);
      if (!f) return '';
      const pct = Math.round(c.prob * 100);
      const portionK = (f.k ?? 0) * (f.p / 100);
      return `<button class="cand" data-action="add-cand" data-id="${f.id}" ${chosen.has(f.id) ? 'aria-pressed="true"' : ''}>
        <span class="cand-name">${chosen.has(f.id) ? '✓ ' : ''}${esc(shortName(f.n))}${f.src === 'REZ' ? '<span class="tag">REZEPT</span>' : ''}</span>
        <span class="cand-prob">${pct < 1 ? '<1' : pct} %</span>
        <span class="cand-bar"><i style="width:${Math.max(2, pct)}%"></i></span>
        <span class="cand-sub">Standardportion ${f.p} ${f.u} ≈ ${fmt(portionK, 'kcal')} kcal${c.ids.length > 1 ? ` · ${c.ids.length} Varianten` : ''}</span></button>`;
    })
    .join('');
  return `<div class="card stack">
    ${simHTML}
    <div class="row between"><b class="small">Vorschläge der Bilderkennung</b><span class="tiny muted">${res.ms} ms</span></div>
    ${unsure ? `<div class="notice warn"><strong>Unsicher.</strong> Kein Vorschlag ist eindeutig – bitte genau prüfen oder suchen.</div>` : ''}
    <div class="stack">${cands}</div>
    <p class="tiny muted" style="margin:0">Tippe einen Vorschlag an, um ihn hinzuzufügen. Mehrere Komponenten (z. B. Beilage) einzeln ergänzen.</p>
  </div>`;
}

function itemHTML(it, idx) {
  const n = itemNutrients(it);
  const food = getFood(it.foodId);
  const variants = food ? variantsOf(food) : [];
  const maxAmt = Math.max(it.portion * 3, it.amount * 1.5, 50);
  return `<div class="item" data-idx="${idx}">
    <div class="item-head">
      <div class="grow"><div class="item-name">${esc(shortName(it.name))}${it.src === 'REZ' ? '<span class="tag">REZEPT</span>' : ''}${it.src === 'EIGEN' ? '<span class="tag">EIGEN</span>' : ''}${it.src === 'OFF' ? '<span class="tag">PRODUKT</span>' : ''}${it.src === 'KI' ? '<span class="tag">KI-SCHÄTZUNG</span>' : ''}</div>
        <div class="item-src">${esc(food ? sourceLabel(food) : it.src === 'KI' ? 'Nährwerte von der KI geschätzt (kein Datenbank-Eintrag)' : 'gespeicherte Werte')} · ${esc(it.name)}</div>
        ${it.ai && it.aiNote ? `<div class="ai-note">KI, Sicherheit ${esc(it.aiConf)}: ${esc(it.aiNote)}</div>` : ''}
        ${food?.warn ? `<div class="ai-note">⚠ ${esc(food.warn)}</div>` : ''}</div>
      ${food ? `<button class="icon-btn" data-action="fav" data-id="${food.id}" aria-pressed="${state.favs.has(food.id)}" aria-label="${state.favs.has(food.id) ? 'Aus Favoriten entfernen' : 'Als Favorit merken'}" style="font-size:20px">${state.favs.has(food.id) ? '★' : '☆'}</button>` : ''}
      <button class="icon-btn" data-action="item-remove" data-idx="${idx}" aria-label="Entfernen" style="font-size:18px">🗑</button>
    </div>
    <div class="amount">
      <input type="number" inputmode="numeric" min="0" step="5" value="${it.amount}" data-action="amount" data-idx="${idx}" aria-label="Menge in ${it.unit}">
      <span class="small muted">${esc(it.unit)}</span>
      <input type="range" min="0" max="${Math.round(maxAmt)}" step="5" value="${it.amount}" data-action="amount" data-idx="${idx}" aria-label="Menge">
    </div>
    ${qtyHTML(it, idx)}
    <div class="item-nutr">
      <span><b>${fmt(n.k, 'kcal')}</b>kcal</span><span><b>${fmt(n.pr, 'g')} g</b>Protein</span><span><b>${fmt(n.f, 'g')} g</b>Fett</span><span><b>${fmt(n.ch, 'g')} g</b>KH</span>
    </div>
    ${variants.length ? `<select data-action="variant" data-idx="${idx}" aria-label="Variante wählen"><option value="">Variante wählen…</option>${variants.map((v) => `<option value="${v.id}">${esc(v.n)}</option>`).join('')}</select>` : ''}
    ${food?.items ? `<button class="btn small" data-action="split" data-idx="${idx}">In Zutaten aufteilen (anpassen)</button>` : ''}
  </div>`;
}

function qtyHTML(it, idx) {
  const piece = it.mode === 'piece' && it.piece > 0;
  const q = qtyOf(it);
  const unitWord = piece ? 'Stück' : qtyRound(q) === 1 || qtyRound(q) === 0.5 ? 'Portion' : 'Portionen';
  const chips = piece ? '' : `<div class="chips" style="margin-top:8px">${[0.5, 1, 2].map((f) => `<button class="chip ${Math.abs(it.amount - it.portion * f) < 1 ? 'on' : ''}" data-action="portion" data-idx="${idx}" data-f="${f}">${f === 0.5 ? '½ Portion' : f === 1 ? '1 Portion' : '2 Portionen'}</button>`).join('')}</div>`;
  return `<div class="qty" data-idx="${idx}">
    <div class="row between" style="gap:8px;flex-wrap:wrap">
      <div class="seg seg-sm" role="radiogroup" aria-label="Zählen in">
        <button type="button" role="radio" aria-checked="${!piece}" class="${piece ? '' : 'on'}" data-action="qty-mode" data-idx="${idx}" data-mode="portion">Portionen</button>
        <button type="button" role="radio" aria-checked="${piece}" class="${piece ? 'on' : ''}" data-action="qty-mode" data-idx="${idx}" data-mode="piece">Stück</button>
      </div>
      <div class="stepper">
        <button type="button" class="step-btn" data-action="qty-step" data-idx="${idx}" data-d="-1" aria-label="${piece ? 'Ein Stück weniger' : 'Halbe Portion weniger'}">−</button>
        <input type="text" inputmode="decimal" value="${qtyText(q)}" data-action="qty" data-idx="${idx}" aria-label="Anzahl ${unitWord}">
        <button type="button" class="step-btn" data-action="qty-step" data-idx="${idx}" data-d="1" aria-label="${piece ? 'Ein Stück mehr' : 'Halbe Portion mehr'}">+</button>
        <span class="small muted qty-unit">${unitWord}</span>
      </div>
    </div>
    ${piece
      ? `<div class="row small muted" style="margin-top:8px;gap:6px">1 Stück ≈ <input type="text" inputmode="decimal" class="piece-g" value="${qtyText(it.piece)}" data-action="piece-g" data-idx="${idx}" aria-label="Gewicht pro Stück"> ${esc(it.unit)} <span class="tiny piece-src">${it.pieceSrc === 'guess' ? '(Schätzwert)' : it.ai ? '(aus dem Foto geschätzt)' : '(änderbar)'}</span></div>`
      : `<div class="tiny muted" style="margin-top:6px">1 Portion = ${fmt(it.portion, 'g')} ${esc(it.unit)}${it.src === 'KI' ? ' (Menge aus dem Foto)' : ' (Standardportion, Schätzwert)'}</div>${chips}`}
  </div>`;
}

function cookFatHTML() {
  const oil = getFood('600');
  const butter = getFood('49');
  if (!oil || !butter) return '';
  const d = state.draft;
  // Rezepte, die Bratfett schon enthalten (sonst doppelt gezählt), und Einträge ausdrücklich ohne Fett
  const included = [];
  const withoutFat = [];
  for (const it of d.items) {
    if (it.cook) continue;
    const food = getFood(it.foodId);
    if (/ohne Zusatz von Fett/.test(it.name)) withoutFat.push(shortName(it.name));
    if (!food?.items) continue;
    const factor = (Number(it.amount) || 0) / (food.p || it.portion || 100);
    const g = food.items
      .filter((x) => /^Fette und Öle\/(Öle|Fette)/.test(getFood(x.id)?.c || ''))
      .reduce((a, x) => a + x.g * factor, 0);
    if (g >= 1) included.push(`${shortName(food.n)} ≈ ${Math.round(g)} g`);
  }
  const notes = [
    included.length ? `<div class="notice warn" style="margin:0">Schon enthalten: ${esc(included.join(', '))} Fett zum Braten. Nur zusätzliches Fett ergänzen.</div>` : '',
    withoutFat.length ? `<div class="notice" style="margin:0">Ohne Bratfett erfasst: ${esc(withoutFat.join(', '))}. Falls mit Fett zubereitet, hier ergänzen.</div>` : '',
  ].join('');
  return `<div class="card fat-quick">
    <div class="small"><b>Mit Öl oder Butter gekocht?</b><br><span class="tiny muted">Fett in der Pfanne sieht die Kamera nicht – es ist eine der größten Fehlerquellen.</span></div>
    ${notes}
    <div class="chips">${Object.entries(COOK_FAT).map(([k, c]) => `<button class="chip" data-action="add-fat" data-kind="${k}">＋ ${c.label}</button>`).join('')}</div>
    <p class="tiny muted" style="margin:0">Schätzwerte: 1 EL Öl ≈ 12 ml ≈ ${fmt(oil.k * 0.12, 'kcal')} kcal · 1 TL ≈ 4 ml · 1 EL Butter ≈ 15 g ≈ ${fmt(butter.k * 0.15, 'kcal')} kcal. Mehrfach tippen addiert; Menge danach anpassbar.</p>
  </div>`;
}

function renderSheet() {
  const d = state.draft;
  if (!d) return;
  $('#sheetTitle').textContent = d.isNew ? 'Neue Mahlzeit' : 'Mahlzeit bearbeiten';
  const tot = mealTotals(d);
  const body = $('#sheetBody');
  const scrollTop = body.scrollTop;
  body.innerHTML = `
    ${d.photoURL ? `<div class="photo-wrap"><img src="${d.photoURL}" alt="Foto der Mahlzeit"></div>` : ''}
    ${recogHTML()}
    <div class="card">
      <div class="sum-grid">
        <div><b>${fmt(tot.k, 'kcal')}</b><span>kcal</span></div>
        <div><b>${fmt(tot.pr, 'g')}</b><span>Protein g</span></div>
        <div><b>${fmt(tot.f, 'g')}</b><span>Fett g</span></div>
        <div><b>${fmt(tot.ch, 'g')}</b><span>KH g</span></div>
      </div>
      ${tot.unknown.size ? '<p class="tiny muted" style="margin:8px 0 0;text-align:center">Für einzelne Nährstoffe fehlen Datenbankwerte.</p>' : ''}
    </div>
    <div class="stack">
      ${d.items.length ? d.items.map(itemHTML).join('') : `<div class="notice">Noch keine Komponenten. ${d.photo ? 'Wähle einen Vorschlag oder suche.' : 'Suche ein Gericht oder Lebensmittel.'}</div>`}
      <button class="btn block" data-action="add-search">＋ Komponente suchen</button>
    </div>
    ${d.items.length ? cookFatHTML() : ''}
    <div class="card form">
      <div class="field full"><label for="mTitle">Bezeichnung (optional)</label><input id="mTitle" type="text" value="${esc(d.title || '')}" data-action="meal-title" placeholder="${esc(autoTitle(d.items) || 'z. B. Mittagsmenü Kantine')}"></div>
      <div class="field full"><span class="lbl">Mahlzeit</span>${segHTML('slot', SLOTS.map((s) => ({ value: s, label: s === 'Mittagessen' ? 'Mittag' : s === 'Abendessen' ? 'Abend' : s })), d.slot)}</div>
      <div class="field"><label for="mDate">Datum</label><input id="mDate" type="date" value="${d.date}" data-action="meal-date"></div>
      <div class="field"><label for="mTime">Uhrzeit</label><input id="mTime" type="time" value="${new Date(d.ts).toTimeString().slice(0, 5)}" data-action="meal-time"></div>
      ${d.photo ? '' : `<div class="field full"><span class="lbl">Foto</span><div class="photo-actions"><button class="btn small" data-action="draft-photo" data-src="camera">Kamera</button><button class="btn small" data-action="draft-photo" data-src="gallery">Galerie</button></div></div>`}
    </div>
    ${d.isNew ? '' : '<button class="btn block" data-action="meal-copy">Nochmal eintragen (heute)</button><button class="btn danger block" data-action="meal-delete">Mahlzeit löschen</button>'}
  `;
  body.scrollTop = scrollTop;
  $('#saveBtn').disabled = d.items.length === 0;
}

function updateItemDisplay(idx) {
  // Nur Zahlen aktualisieren (kein Re-Render), damit Slider flüssig bleibt.
  const d = state.draft;
  const it = d.items[idx];
  const el = document.querySelector(`.item[data-idx="${idx}"]`);
  if (!el) return;
  const n = itemNutrients(it);
  const bs = el.querySelectorAll('.item-nutr b');
  bs[0].textContent = fmt(n.k, 'kcal');
  bs[1].textContent = `${fmt(n.pr, 'g')} g`;
  bs[2].textContent = `${fmt(n.f, 'g')} g`;
  bs[3].textContent = `${fmt(n.ch, 'g')} g`;
  el.querySelectorAll('[data-action="amount"]').forEach((inp) => {
    if (document.activeElement !== inp) inp.value = it.amount;
  });
  el.querySelectorAll('.chip[data-f]').forEach((c) => c.classList.toggle('on', Math.abs(it.amount - it.portion * Number(c.dataset.f)) < 1));
  const qi = el.querySelector('[data-action="qty"]');
  if (qi && document.activeElement !== qi) qi.value = qtyText(qtyOf(it));
  const qu = el.querySelector('.qty-unit');
  if (qu && it.mode !== 'piece') qu.textContent = [0.5, 1].includes(qtyRound(qtyOf(it))) ? 'Portion' : 'Portionen';
  const tot = mealTotals(d);
  const sums = document.querySelectorAll('.sum-grid b');
  sums[0].textContent = fmt(tot.k, 'kcal');
  sums[1].textContent = fmt(tot.pr, 'g');
  sums[2].textContent = fmt(tot.f, 'g');
  sums[3].textContent = fmt(tot.ch, 'g');
}

async function saveDraft() {
  const d = state.draft;
  if (!d || !d.items.length) return;
  const meal = {
    id: d.id,
    date: d.date,
    ts: d.ts,
    slot: d.slot,
    title: (d.title || '').trim(),
    items: d.items.map((i) => ({ ...i, amount: Number(i.amount) || 0 })),
    photo: d.photo || null,
    embedding: d.embedding || null,
    recogTop: d.recogTop || null,
    note: d.note || '',
    updated: new Date().toISOString(),
  };
  await mealStore.put(meal);
  state.photoURLs.delete(meal.id);
  requestPersistence();
  const wasNew = d.isNew;
  state.date = meal.date;
  closeSheet();
  state.tab = 'today';
  await render();
  toast(wasNew ? 'Gespeichert' : 'Änderungen gespeichert');
}

async function openMeal(id) {
  const m = await mealStore.get(id);
  if (!m) return;
  state.draft = { ...m, items: m.items.map((i) => ({ ...i })), isNew: false, photoURL: photoURL(m) };
  state.recog = { status: 'idle', progress: 0, text: '', result: null, error: null };
  state.ai = { status: 'idle' };
  openSheet();
}

// ---------------------------------------------------------------- Suche (Picker)
async function loadPickerContext() {
  const today = localDate();
  const recent = (await mealStore.range(shiftDate(today, -60), today)).sort((a, b) => b.ts.localeCompare(a.ts));
  const recentFoods = [];
  const seen = new Set();
  for (const m of recent) {
    for (const it of m.items) {
      const f = getFood(it.foodId);
      if (!f || it.cook || seen.has(it.foodId)) continue;
      seen.add(it.foodId);
      recentFoods.push({ food: f, amount: Number(it.amount) || f.p });
    }
  }
  const repeat = [];
  const sigs = new Set();
  for (const m of recent) {
    if (state.draft && m.id === state.draft.id) continue;
    const sig = m.items.map((i) => `${i.foodId}:${i.amount}`).sort().join('|');
    if (!m.items.length || sigs.has(sig)) continue;
    sigs.add(sig);
    repeat.push(m);
    if (repeat.length >= 5) break;
  }
  state.pickerCtx = { recentFoods: recentFoods.slice(0, 12), repeat };
}

async function openPicker(cb) {
  state.pickerCb = cb;
  $('#picker').hidden = false;
  const inp = $('#pickerInput');
  inp.value = '';
  state.pickerCtx = state.pickerCtx || { recentFoods: [], repeat: [] };
  renderPickerResults('');
  setTimeout(() => inp.focus(), 50);
  await loadPickerContext();
  if (!$('#picker').hidden && !inp.value.trim() && !customFormContext) renderPickerResults('');
}
function closePicker() {
  $('#picker').hidden = true;
  state.pickerCb = null;
}

function foodTags(f) {
  return `${f.src === 'REZ' ? '<span class="tag">REZEPT</span>' : ''}${f.src === 'EIGEN' ? '<span class="tag">EIGEN</span>' : ''}${f.src === 'OFF' ? '<span class="tag">PRODUKT</span>' : ''}`;
}

function offRowHTML(p) {
  const sub = [p.brand, p.quantity, p.complete ? '' : 'Angaben unvollständig', p.warn ? '⚠ Werte prüfen' : ''].filter(Boolean).join(' · ');
  return `<div class="res-row"><button class="res" data-action="pick-off" data-code="${esc(p.code)}">
    <span><div class="res-name">${esc(p.name)}<span class="tag">PRODUKT</span></div><div class="res-sub">${esc(sub)}</div></span>
    <span class="res-kcal">${fmt(p.per100.k, 'kcal')} kcal<br><span class="tiny">/100 ${p.unit}</span></span></button></div>`;
}

function offSectionHTML(q) {
  const o = state.off;
  const head = '<div class="pick-sec">Online: Open Food Facts</div>';
  if (o.q === q && o.status === 'loading') return `${head}<div class="row small" style="padding:8px 2px"><span class="spinner"></span> Suche online…</div>`;
  if (o.q === q && o.status === 'done') {
    const approx = o.results.length && o.results[0].approx;
    const none = isBarcode(q)
      ? `<div class="notice">Dieser Barcode ist (noch) nicht in Open Food Facts. Lege das Produkt mit den Werten von der Packung an – mit Barcode, dann findet der Scanner es beim nächsten Mal sofort, auch offline.<div style="margin-top:8px"><button class="btn small primary" data-action="custom-new-pick">＋ Produkt mit diesem Barcode anlegen</button></div></div>`
      : '<div class="notice">Online nichts gefunden. Versuche weniger oder andere Wörter (z. B. nur den Produktnamen) oder den Barcode.</div>';
    return `${head}${approx ? '<div class="tiny muted" style="margin:0 2px 4px">Keine exakten Treffer – ähnliche Produkte (auf Marke achten):</div>' : ''}${o.results.length ? o.results.map(offRowHTML).join('') : none}
      <p class="tiny muted" style="margin:4px 2px">Packungsangaben aus <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a> (ODbL), von Freiwilligen erfasst – nicht amtlich geprüft. Ausgewählte Produkte werden gespeichert und sind danach auch offline auffindbar.</p>`;
  }
  if (o.q === q && o.status === 'error') return `${head}<div class="notice warn">${esc(o.error)} <button class="btn small" data-action="off-search">Nochmal</button></div>`;
  const code = isBarcode(q);
  return `<button class="btn block" data-action="off-search">🌐 ${code ? 'Barcode' : 'Markenprodukt'} online suchen (Open Food Facts)</button>`;
}

// ---------- Barcode
const isBarcode = (q) => /^\d{8,14}$/.test(String(q || '').trim());
const stripZeros = (c) => String(c || '').replace(/^0+/, '');
/** Gespeichertes Produkt / eigenes Lebensmittel mit diesem Barcode (funktioniert offline). */
function findByBarcode(code) {
  return getFood(`off-${code}`) || allFoods().find((f) => f.code && stripZeros(f.code) === stripZeros(code)) || null;
}
function choose(f, amount) {
  const cb = state.pickerCb;
  closePicker();
  if (cb && f) cb(f, amount);
}

async function scanBarcode() {
  const r = await scanner.scan();
  const inp = $('#pickerInput');
  if (!r || $('#picker').hidden) return;
  if (r.type) {
    inp.setAttribute('inputmode', 'numeric');
    inp.addEventListener('blur', () => inp.removeAttribute('inputmode'), { once: true });
    inp.value = '';
    renderPickerResults('');
    return inp.focus();
  }
  const code = r.code;
  inp.value = code;
  const local = findByBarcode(code);
  if (local) {
    toast(`Gefunden: ${shortName(local.n)} – Menge prüfen`, 3000);
    return choose(local);
  }
  renderPickerResults(code);
  if (navigator.onLine === false) return toast('Offline – der Barcode kann erst mit Internet nachgeschlagen werden.', 4000);
  await runOffSearch(code);
  const o = state.off;
  // Genau ein vollständiges Produkt zu diesem Barcode -> direkt übernehmen
  if (!$('#picker').hidden && o.q === code && o.status === 'done' && o.results.length === 1) {
    const p = o.results[0];
    if (!p.approx && p.complete && stripZeros(p.code) === stripZeros(code)) {
      const f = await saveOffProduct(p);
      toast(`Gefunden: ${shortName(f.n)}${p.warn ? ' – ⚠ Werte prüfen' : ' – Menge prüfen'}`, 3500);
      return choose(f);
    }
  }
}

async function runOffSearch(q) {
  q = String(q || '').trim();
  if (q.length < 2) return;
  if (navigator.onLine === false) return toast('Keine Internetverbindung.');
  state.off.ctrl?.abort();
  const ctrl = new AbortController();
  state.off = { status: 'loading', q, results: [], ctrl };
  renderPickerResults($('#pickerInput').value);
  try {
    const results = await off.search(q, { signal: ctrl.signal, limit: 12 });
    if (state.off.ctrl !== ctrl) return;
    state.off = { status: 'done', q, results };
  } catch (e) {
    if (state.off.ctrl !== ctrl) return;
    console.error(e);
    state.off = ctrl.signal.aborted ? { status: 'idle', q: '', results: [] } : { status: 'error', q, results: [], error: e?.name === 'AbortError' ? 'Zeitüberschreitung – Open Food Facts antwortet nicht.' : `Online-Suche fehlgeschlagen (${e.message || e}).` };
  }
  if (!$('#picker').hidden) renderPickerResults($('#pickerInput').value);
}
function resRowHTML(f, opt = {}) {
  const fav = state.favs.has(f.id);
  return `<div class="res-row">
    <button class="res" data-action="pick" data-id="${f.id}"${opt.amount ? ` data-amount="${opt.amount}"` : ''}>
      <span><div class="res-name">${esc(f.n)}${foodTags(f)}</div><div class="res-sub">${esc(opt.sub || (f.c || '').split('/').pop())}</div></span>
      <span class="res-kcal">${fmt(f.k, 'kcal')} kcal<br><span class="tiny">/100 ${f.u}</span></span></button>
    <button class="star-btn" data-action="fav" data-id="${f.id}" aria-pressed="${fav}" aria-label="${fav ? 'Aus Favoriten entfernen' : 'Als Favorit merken'}: ${esc(f.n)}">${fav ? '★' : '☆'}</button>
  </div>`;
}

function renderPickerResults(q) {
  const box = $('#pickerResults');
  const query = q.trim();
  if (query) {
    const res = searchFoods(query);
    const byCode = isBarcode(query) ? findByBarcode(query) : null;
    if (byCode && !res.includes(byCode)) res.unshift(byCode);
    box.innerHTML = `${res.map((f) => resRowHTML(f)).join('')}
      ${!res.length && !isBarcode(query) ? '<div class="notice">Lokal nichts gefunden. Versuche ein allgemeineres Wort (z. B. „Kuchen“ statt „Sachertorte“), suche das Produkt online oder lege ein eigenes Lebensmittel an.</div>' : ''}
      ${offSectionHTML(query)}
      <button class="btn block" data-action="custom-new-pick">＋ Eigenes Lebensmittel anlegen</button>`;
    return;
  }
  const ctx = state.pickerCtx || { recentFoods: [], repeat: [] };
  const favFoods = [...state.favs].map((id) => getFood(id)).filter(Boolean);
  const recipes = allFoods().filter((f) => f.src === 'REZ' || f.src === 'EIGEN' || f.src === 'OFF').slice(0, 60);
  const sec = (title) => `<div class="pick-sec">${title}</div>`;
  box.innerHTML = `
    ${ctx.repeat.length ? sec('Ganze Mahlzeit wiederholen') + ctx.repeat.map((m) => {
      const t = mealTotals(m);
      const name = m.title || autoTitle(m.items);
      return `<button class="res repeat-meal" data-action="repeat-meal" data-id="${m.id}"><span style="min-width:0"><div class="res-name">${esc(name)}</div><div class="res-sub">${esc(dateLabel(m.date))} · ${esc(m.slot)} · ${m.items.length} Komponente${m.items.length === 1 ? '' : 'n'}</div></span><span class="res-kcal">${fmt(t.k, 'kcal')} kcal</span></button>`;
    }).join('') : ''}
    ${favFoods.length ? sec('Favoriten') + favFoods.map((f) => resRowHTML(f)).join('') : ''}
    ${ctx.recentFoods.length ? sec('Zuletzt gegessen') + ctx.recentFoods.map(({ food, amount }) => resRowHTML(food, { amount, sub: `zuletzt ${fmt(amount, food.u)} ${food.u}` })).join('') : ''}
    ${sec('Zusammengesetzte Gerichte, eigene Lebensmittel & gespeicherte Produkte')}
    ${!favFoods.length ? '<div class="tiny muted" style="margin:-2px 2px 4px">Tipp: Mit ☆ merkst du dir Lebensmittel als Favoriten.</div>' : ''}
    ${recipes.map((f) => resRowHTML(f)).join('')}
    <button class="btn block" data-action="custom-new-pick">＋ Eigenes Lebensmittel anlegen</button>`;
}

// ---------------------------------------------------------------- Nahrungsergänzung
function suppCardHTML() {
  const list = supps.loadSupps().filter((x) => !x.until);
  const ed = state.suppEdit;
  const rd = state.suppRead;
  const photoBox = ed ? `<div class="supp-photo">
      <button class="btn small" type="button" data-action="supp-photo" ${rd === 'busy' ? 'disabled' : ''}>📷 ${ed.fromPhoto ? 'Neues Foto vom Etikett' : 'Etikett fotografieren'}</button>
      <span class="tiny muted">${rd === 'busy' ? esc(state.suppReadText || 'Etikett wird gelesen…') : 'Gemini liest Name und Tagesdosis aus der Nährwerttabelle (kostenlos).'}</span>
      ${ed.fromPhoto ? `<div class="notice" style="margin-top:8px">Vom Etikett gelesen (${esc(ed.fromPhoto.modelLabel)}, Sicherheit ${esc(ed.fromPhoto.confidence)})${ed.fromPhoto.doseNote ? `: <b>${esc(ed.fromPhoto.doseNote)}</b>` : ''}. Bitte mit der Packung vergleichen und dann speichern.${ed.fromPhoto.notes ? `<br><span class="tiny">${esc(ed.fromPhoto.notes)}</span>` : ''}</div>` : ''}
    </div>` : '';
  const form = ed ? `<form id="suppForm" class="supp-form">
      ${photoBox}
      <div class="field"><label for="sName">Name</label><input id="sName" name="name" type="text" required maxlength="60" placeholder="z. B. Omega-3 Kapseln" value="${esc(ed.name || '')}"></div>
      <div class="field"><span class="lbl">Einnahme</span>${segHTML('suppper', [{ value: 'day', label: 'Täglich' }, { value: 'week', label: 'Wöchentlich' }], ed.per || 'day')}<input type="hidden" name="per" value="${ed.per || 'day'}"></div>
      <p class="tiny muted" style="margin:4px 0 6px">Gesamtmenge ${ed.per === 'week' ? 'pro Woche (wird auf 7 Tage verteilt)' : 'pro Tag'} laut Packung – z. B. 2 Kapseln à 250 mg EPA+DHA = 500 mg. Nur ausfüllen, was enthalten ist.</p>
      <table class="targets"><tbody>
        ${supps.SUPP_FIELDS.map((f) => `<tr><td><label for="s_${f.key}">${esc(f.label)}</label>${f.hint ? `<br><span class="tiny muted">${esc(f.hint)}</span>` : ''}</td>
          <td class="num"><input id="s_${f.key}" name="${f.key}" type="number" inputmode="decimal" step="any" min="0" value="${ed.amounts?.[f.key] ?? ''}"> ${f.unit}</td></tr>`).join('')}
      </tbody></table>
      <div class="row" style="margin-top:10px;gap:8px"><button class="btn primary" type="submit">Speichern</button><button class="btn" type="button" data-action="supp-cancel">Abbrechen</button>
        ${ed.id ? `<button class="btn danger" type="button" data-action="supp-delete" data-id="${esc(ed.id)}" style="margin-left:auto">Entfernen</button>` : ''}</div>
    </form>` : '';
  return `<div class="card" id="suppCard">
    <div class="row between"><h3 style="margin:0">Nahrungsergänzung</h3>${ed ? '' : '<span class="row" style="gap:6px"><button class="btn small" data-action="supp-photo">📷 Per Foto</button><button class="btn small" data-action="supp-new">＋ Neu</button></span>'}</div>
    <p class="tiny muted" style="margin:6px 0 8px">Einmal anlegen – wird ab dann jeden Tag bei den Mikronährstoffen mitgezählt, ohne Foto oder Eintrag. Einzelne Tage kannst du auf „Heute“ abwählen.</p>
    ${form || (list.length ? list.map((x) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--hair)"><span class="small"><b>${esc(x.name)}</b><br><span class="tiny muted">${esc(supps.suppSummary(x, fmt))}</span></span><button class="btn small" data-action="supp-edit" data-id="${esc(x.id)}">Bearbeiten</button></div>`).join('') : '<p class="small muted" style="margin:0">Noch keine.</p>')}
    ${ed ? '' : '<p class="tiny muted" style="margin:8px 0 0">Hinweis: Die App prüft keine Höchstmengen. Hochdosierte Präparate (v. a. Vitamin D, Zink, Jod, Eisen) bitte ärztlich abklären.</p>'}
  </div>`;
}

/** Aktuelle Eingaben des Formulars in state.suppEdit übernehmen (vor einem Neuzeichnen). */
function captureSuppForm() {
  const form = $('#suppForm');
  if (!form || !state.suppEdit) return;
  const fd = new FormData(form);
  state.suppEdit.name = String(fd.get('name') || '');
  state.suppEdit.amounts = Object.fromEntries(supps.SUPP_KEYS.map((k) => [k, fd.get(k)]).filter(([, v]) => v !== '' && v !== null));
}

async function readSuppPhoto(file) {
  if (!state.suppEdit) state.suppEdit = { per: 'day', amounts: {} };
  else captureSuppForm();
  state.suppRead = 'busy';
  state.suppReadText = '';
  await render();
  try {
    const r = await online.readSupplement(file, {
      onStatus: (t) => {
        state.suppReadText = t;
        const st = document.querySelector('.supp-photo .tiny');
        if (st) st.textContent = t;
      },
    });
    if (!r.isSupplement) {
      toast('Auf dem Foto ist kein Etikett eines Nahrungsergänzungsmittels zu erkennen.', 4000);
    } else if (!Object.keys(r.amounts).length) {
      toast('Keine Mengen lesbar – bitte die Nährwerttabelle näher und scharf fotografieren.', 4500);
      if (r.name && !state.suppEdit.name) state.suppEdit.name = r.name;
    } else {
      const ed = state.suppEdit;
      if (r.name && !String(ed.name || '').trim()) ed.name = r.name;
      ed.per = r.per;
      ed.amounts = { ...r.amounts };
      ed.fromPhoto = { doseNote: r.doseNote, confidence: r.confidence, notes: r.notes, modelLabel: r.modelLabel };
      toast('Etikett gelesen – bitte prüfen und speichern.', 3000);
    }
  } catch (e) {
    toast(e.name === 'SetupError' ? e.message : await online.explainError(e), 7000);
  } finally {
    state.suppRead = null;
    if (state.tab === 'profile') await render();
    document.getElementById('suppCard')?.scrollIntoView({ block: 'start' });
  }
}

function submitSuppForm(form) {
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  if (!name) return toast('Bitte einen Namen eingeben.');
  const amounts = {};
  for (const k of supps.SUPP_KEYS) {
    const v = Number(String(fd.get(k) ?? '').replace(',', '.'));
    if (Number.isFinite(v) && v > 0) amounts[k] = Math.round(v * 100) / 100;
  }
  if (!Object.keys(amounts).length) return toast('Bitte mindestens einen Inhaltsstoff mit Menge angeben.');
  const per = fd.get('per') === 'week' ? 'week' : 'day';
  const today = localDate();
  const list = supps.loadSupps();
  const old = state.suppEdit?.id ? list.find((x) => x.id === state.suppEdit.id) : null;
  if (old) {
    const changed = old.per !== per || JSON.stringify(old.amounts) !== JSON.stringify(amounts);
    if (changed && old.from < today) {
      // Vergangene Tage behalten die alte Dosis: alten Eintrag beenden, neuen ab heute anlegen
      old.until = today;
      list.push({ id: uid(), name, per, amounts, from: today, skip: (old.skip || []).filter((d) => d >= today) });
    } else Object.assign(old, { name, per, amounts });
  } else {
    list.push({ id: uid(), name, per, amounts, from: today, skip: [] });
  }
  supps.saveSupps(list);
  state.suppEdit = null;
  render();
  toast(old ? 'Gespeichert' : `${name} wird ab heute automatisch mitgezählt`);
}

// ---------------------------------------------------------------- Eigene Lebensmittel
function customFormHTML(f = {}) {
  const fields = [
    ['k', 'Energie (kcal)'], ['pr', 'Protein (g)'], ['f', 'Fett (g)'], ['sf', 'davon gesättigt (g)'],
    ['ch', 'Kohlenhydrate (g)'], ['su', 'davon Zucker (g)'], ['fi', 'Ballaststoffe (g)'], ['sa', 'Salz (g)'],
  ];
  return `<div class="card"><h3>${f.id ? 'Lebensmittel bearbeiten' : 'Eigenes Lebensmittel'}</h3>
    <form class="form" id="customForm" data-id="${esc(f.id || '')}">
      <div class="field full"><label for="cfName">Name</label><input id="cfName" type="text" required value="${esc(f.n || '')}" name="n" placeholder="z. B. Proteinriegel Marke X"></div>
      <div class="field"><label for="cfUnit">Bezug</label><select id="cfUnit" name="u"><option value="g" ${f.u !== 'ml' ? 'selected' : ''}>pro 100 g</option><option value="ml" ${f.u === 'ml' ? 'selected' : ''}>pro 100 ml</option></select></div>
      <div class="field"><label for="cfP">Portion (g/ml)</label><input id="cfP" type="number" inputmode="decimal" name="p" value="${f.p ?? 100}" min="1"></div>
      <div class="field full"><label for="cfCode">Barcode (optional)</label><input id="cfCode" type="text" inputmode="numeric" autocomplete="off" name="code" value="${esc(f.code || '')}" placeholder="8–14 Ziffern unter dem Strichcode"><span class="tiny muted">Mit Barcode findet der Scanner das Produkt beim nächsten Mal sofort.</span></div>
      ${fields.map(([k, l]) => `<div class="field"><label for="cf_${k}">${l}</label><input id="cf_${k}" type="number" inputmode="decimal" step="any" min="0" name="${k}" value="${f[k] ?? ''}" ${k === 'k' ? 'required' : ''}></div>`).join('')}
      <div class="full row" style="gap:8px">
        <button type="submit" class="btn primary">Speichern</button>
        ${f.id ? '<button type="button" class="btn danger" data-action="custom-delete">Löschen</button>' : ''}
        <button type="button" class="btn" data-action="custom-cancel">Abbrechen</button>
      </div>
      <p class="full tiny muted" style="margin:0">Werte von der Nährwerttabelle der Verpackung übernehmen (pro 100 g/ml).</p>
    </form></div>`;
}

let customFormContext = null; // 'picker' | 'profile'
function openCustomForm(food, context) {
  customFormContext = context;
  $('#picker').hidden = false;
  $('#pickerTitle').textContent = food?.id ? 'Lebensmittel bearbeiten' : 'Eigenes Lebensmittel';
  $('#pickerSearch').hidden = true;
  $('#pickerResults').innerHTML = customFormHTML(food || {});
  setTimeout(() => $('#cfName')?.focus(), 50);
}
function closeCustomForm() {
  $('#pickerSearch').hidden = false;
  $('#pickerTitle').textContent = 'Lebensmittel suchen';
  if (customFormContext === 'picker' && state.pickerCb) renderPickerResults($('#pickerInput').value);
  else closePicker();
  customFormContext = null;
}

async function submitCustomForm(form) {
  const fd = new FormData(form);
  const num = (k) => {
    const v = fd.get(k);
    return v === '' || v === null ? null : Number(String(v).replace(',', '.'));
  };
  const f = {
    id: form.dataset.id || 'c-' + uid(),
    n: String(fd.get('n')).trim(),
    u: fd.get('u'),
    p: num('p') || 100,
    c: 'Eigene Lebensmittel',
    k: num('k'), pr: num('pr'), f: num('f'), sf: num('sf'), ch: num('ch'), su: num('su'), fi: num('fi'), sa: num('sa'),
    rec: false,
  };
  if (!f.n || f.k === null) return toast('Name und Energie sind Pflicht.');
  const code = String(fd.get('code') || '').replace(/\s/g, '');
  if (code) {
    if (!isBarcode(code)) return toast('Der Barcode muss aus 8 bis 14 Ziffern bestehen.', 3500);
    if (!off.validBarcode(code) && !confirm('Die Prüfziffer dieses Barcodes stimmt nicht – vermutlich ein Tippfehler. Trotzdem speichern?')) return;
    f.code = code;
  }
  await customFoods.put(f);
  addCustomToIndex(f);
  const ctx = customFormContext;
  const cb = state.pickerCb;
  $('#pickerSearch').hidden = false;
  $('#pickerTitle').textContent = 'Lebensmittel suchen';
  customFormContext = null;
  if (ctx === 'picker' && cb) {
    closePicker();
    cb(getFood(f.id));
  } else {
    closePicker();
    render();
  }
  toast('Lebensmittel gespeichert');
}

// ---------------------------------------------------------------- Modell manuell laden
async function loadModelFromProfile() {
  const bar = $('#modelProgress');
  const status = $('#modelStatus');
  bar.hidden = false;
  try {
    await recognizer.load((p, text) => {
      bar.querySelector('i').style.width = `${Math.round(p * 100)}%`;
      status.textContent = text;
    });
    toast('Bilderkennung bereit – funktioniert jetzt auch offline.');
  } catch (e) {
    toast('Laden fehlgeschlagen: ' + (e.message || e), 5000);
  }
  render();
}

// ---------------------------------------------------------------- Events
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-action], [data-tab]');
  if (!el) return;
  if (el.dataset.tab && !el.dataset.action) return setTab(el.dataset.tab);
  const a = el.dataset.action;
  const d = state.draft;
  switch (a) {
    case 'day-prev': state.date = shiftDate(state.date, -1); return render();
    case 'day-next': state.date = shiftDate(state.date, 1); return render();
    case 'day-today': state.date = localDate(); return render();
    case 'goto-day': state.date = el.dataset.date; return setTab('today');
    case 'note': {
      const k = el.dataset.key;
      state.openNotes.has(k) ? state.openNotes.delete(k) : state.openNotes.add(k);
      if (k === 'k') return toast(targetNotes(state.profile).k, 8000);
      return render();
    }
    case 'capture': return $('#fileCamera').click();
    case 'manual':
      state.draft = newDraft();
      state.recog = { status: 'idle' };
      state.ai = { status: 'idle' };
      openSheet();
      return openPicker(addFoodToDraft);
    case 'open-meal': return openMeal(el.dataset.id);
    case 'sheet-close': return closeSheet();
    case 'meal-save': return saveDraft();
    case 'meal-delete':
      if (!confirm('Diese Mahlzeit wirklich löschen?')) return;
      await mealStore.delete(d.id);
      state.photoURLs.delete(d.id);
      closeSheet();
      render();
      return toast('Gelöscht');
    case 'add-cand': {
      const f = getFood(el.dataset.id);
      if (!f) return;
      const idx = d.items.findIndex((i) => i.foodId === f.id);
      if (idx >= 0) d.items.splice(idx, 1);
      else d.items.push(itemFromFood(f));
      return renderSheet();
    }
    case 'use-similar': {
      const m = await mealStore.get(el.dataset.id);
      if (!m) return;
      d.items = m.items.map((i) => ({ ...i }));
      if (m.title && !d.title) d.title = m.title;
      renderSheet();
      return toast('Komponenten übernommen – Menge prüfen');
    }
    case 'add-search': return openPicker(addFoodToDraft);
    case 'add-fat': {
      const c = COOK_FAT[el.dataset.kind];
      const f = c && getFood(c.id);
      if (!f) return;
      const idx = d.items.findIndex((i) => i.cook && i.foodId === c.id);
      if (idx >= 0) d.items[idx].amount = Math.round(Number(d.items[idx].amount) + c.add);
      else d.items.push({ ...itemFromFood(f, c.add), name: c.name, portion: c.portion, cook: true });
      renderSheet();
      return toast(`${c.label} ergänzt`, 1500);
    }
    case 'item-remove': d.items.splice(Number(el.dataset.idx), 1); return renderSheet();
    case 'qty-mode': {
      const it = d.items[Number(el.dataset.idx)];
      if (el.dataset.mode === 'piece') {
        if (!(it.piece > 0)) {
          const g = pieceGuess(it.name);
          // ohne bekanntes Stückgewicht: aktuelle Menge = 1 Stück (z. B. eine fotografierte Erdbeere)
          it.piece = g ?? it.amount;
          it.pieceSrc = g ? 'guess' : 'amount';
          if (g) it.amount = Math.round(g * Math.max(1, Math.round(it.amount / g)));
        }
        it.mode = 'piece';
      } else it.mode = 'portion';
      return renderSheet();
    }
    case 'qty-step': {
      const idx = Number(el.dataset.idx);
      const it = d.items[idx];
      const dir = Number(el.dataset.d);
      if (it.mode === 'piece' && it.piece > 0) {
        const q = qtyOf(it);
        let n = dir > 0 ? Math.floor(q + 1e-6) + 1 : Math.ceil(q - 1e-6) - 1;
        if (n < 1) n = dir > 0 ? 1 : 0.5;
        it.amount = Math.round(it.piece * n * 10) / 10;
      } else {
        const q = qtyOf(it);
        let n = dir > 0 ? Math.floor(q * 2 + 1e-6) / 2 + 0.5 : Math.ceil(q * 2 - 1e-6) / 2 - 0.5;
        if (n < 0.5) n = dir > 0 ? 0.5 : 0.25;
        it.amount = Math.round(it.portion * n);
      }
      return updateItemDisplay(idx);
    }
    case 'portion': {
      const it = d.items[Number(el.dataset.idx)];
      it.amount = Math.round(it.portion * Number(el.dataset.f));
      return updateItemDisplay(Number(el.dataset.idx));
    }
    case 'split': {
      const idx = Number(el.dataset.idx);
      const it = d.items[idx];
      const food = getFood(it.foodId);
      const factor = it.amount / (food.p || it.portion);
      const parts = food.items.map((x) => itemFromFood(getFood(x.id), x.g * factor));
      d.items.splice(idx, 1, ...parts);
      if (!d.title) d.title = shortName(food.n);
      renderSheet();
      return toast('Zutaten einzeln anpassbar');
    }
    case 'seg': {
      if (el.dataset.name === 'slot') {
        d.slot = el.dataset.value;
        return renderSheet();
      }
      if (el.dataset.name === 'aimode') {
        const s = online.loadSettings();
        if (el.dataset.value === 'online' && !online.activeKey(s)) return toast('Zuerst unten einen API-Schlüssel speichern.', 3000);
        online.saveSettings({ ...s, mode: el.dataset.value });
        return render();
      }
      if (el.dataset.name === 'aiprov') {
        const s = online.loadSettings();
        online.saveSettings({ ...s, provider: el.dataset.value });
        await render();
        if (el.dataset.value === 'claude') toast('Achtung: Claude ist kostenpflichtig (Abrechnung über dein Guthaben).', 4000);
        return;
      }
      if (el.dataset.name === 'suppper' && state.suppEdit) {
        // eingegebene Werte behalten, dann neu zeichnen
        captureSuppForm();
        state.suppEdit.per = el.dataset.value;
        return render();
      }
      if (el.dataset.name === 'sex') {
        state.profile.sex = el.dataset.value;
        persistProfile();
        return render();
      }
      return;
    }
    case 'draft-photo': return $(el.dataset.src === 'camera' ? '#fileCamera' : '#fileGallery').click();
    case 'picker-close':
      if (customFormContext) return closeCustomForm();
      return closePicker();
    case 'pick-off': {
      const p = state.off.results.find((x) => x.code === el.dataset.code);
      if (!p) return;
      return choose(await saveOffProduct(p));
    }
    case 'off-search': return runOffSearch($('#pickerInput').value);
    case 'scan': return scanBarcode();
    case 'ai-cancel':
      state.ai.abort?.abort();
      state.ai = { status: 'idle' };
      return renderSheet();
    case 'ai-retry': {
      if (!d) return;
      const hint = $('#aiHint')?.value ?? state.ai.hint ?? '';
      return runOnline(state.ai.src || d.photo, hint.trim());
    }
    case 'ai-run': return d?.photo && runOnline(d.photo);
    case 'ai-offline': {
      if (!d?.photo) return;
      const src = state.ai.src || d.photo;
      state.ai = { status: 'idle' };
      const bmp = src instanceof Blob ? await createImageBitmap(src) : src;
      return runOffline(bmp);
    }
    case 'ai-key-save': {
      const key = ($('#aiKey')?.value || '').trim();
      if (!key) return toast('Bitte den Schlüssel einfügen.');
      const s = online.loadSettings();
      if (s.provider === 'claude') {
        if (!/^sk-ant-/.test(key)) return toast('Das sieht nicht nach einem Anthropic-API-Schlüssel aus (beginnt mit „sk-ant-“).', 4000);
        online.saveSettings({ ...s, key, mode: 'online' });
      } else {
        if (/^sk-ant-/.test(key)) return toast('Das ist ein Claude-Schlüssel (kostenpflichtig). Für Gemini brauchst du einen Schlüssel aus Google AI Studio.', 5000);
        if (/\s/.test(key) || key.length < 20) return toast('Das sieht nicht nach einem Gemini-API-Schlüssel aus.', 4000);
        // Neuer Schlüssel: Modellliste neu laden
        online.saveSettings({ ...s, gkey: key, gmodels: [], gworking: '', mode: 'online' });
      }
      await render();
      return testAIKey();
    }
    case 'ai-key-test': return testAIKey();
    case 'ai-key-delete': {
      const s = online.loadSettings();
      const where = s.provider === 'claude' ? 'In der Claude Console' : 'In Google AI Studio';
      if (!confirm(`API-Schlüssel von diesem Gerät entfernen? (${where} bleibt er bestehen – dort kannst du ihn bei Bedarf löschen.)`)) return;
      online.saveSettings(s.provider === 'claude' ? { ...s, key: '', mode: s.gkey ? s.mode : 'offline' } : { ...s, gkey: '', gmodels: [], gworking: '', mode: 'offline' });
      render();
      return toast('Schlüssel entfernt');
    }
    case 'pick': return choose(getFood(el.dataset.id), el.dataset.amount ? Number(el.dataset.amount) : undefined);
    case 'fav': {
      const id = el.dataset.id;
      if (state.favs.has(id)) state.favs.delete(id);
      else state.favs.add(id);
      saveFavs(state.favs);
      const fav = state.favs.has(id);
      document.querySelectorAll(`[data-action="fav"][data-id="${CSS.escape(id)}"]`).forEach((b) => {
        b.setAttribute('aria-pressed', String(fav));
        b.textContent = fav ? '★' : '☆';
      });
      return toast(fav ? 'Als Favorit gemerkt' : 'Aus Favoriten entfernt', 1500);
    }
    case 'repeat-meal': {
      const m = await mealStore.get(el.dataset.id);
      closePicker();
      if (!m || !d) return;
      d.items.push(...m.items.map((i) => ({ ...i })));
      if (m.title && !d.title) d.title = m.title;
      renderSheet();
      return toast('Mahlzeit übernommen – Mengen prüfen');
    }
    case 'meal-copy': {
      state.ai.abort?.abort();
      state.ai = { status: 'idle' };
      const now = new Date();
      const copy = newDraft({
        date: localDate(now), ts: now.toISOString(), slot: d.slot, title: d.title || '',
        items: d.items.map((i) => ({ ...i })),
      });
      state.draft = copy;
      state.recog = { status: 'idle', progress: 0, text: '', result: null, error: null };
      renderSheet();
      $('#sheetBody').scrollTop = 0;
      return toast('Kopie für heute – prüfen und speichern');
    }
    case 'custom-new-pick': {
      const v = $('#pickerInput').value.trim();
      return openCustomForm(isBarcode(v) ? { code: v } : { n: v }, 'picker');
    }
    case 'custom-new': return openCustomForm({}, 'profile');
    case 'custom-edit': return openCustomForm(getFood(el.dataset.id), 'profile');
    case 'custom-cancel': return closeCustomForm();
    case 'custom-delete': {
      const id = $('#customForm').dataset.id;
      if (!confirm('Eigenes Lebensmittel löschen? Bereits gespeicherte Mahlzeiten behalten ihre Werte.')) return;
      await customFoods.delete(id);
      removeCustomFromIndex(id);
      closeCustomForm();
      return render();
    }
    case 'water': return addWater(Number(el.dataset.ml));
    case 'breakdown':
      if (ev.target.closest('.breakdown, .info-btn')) return; // Klick in die Liste schließt nicht
      state.openBreak = state.openBreak === el.dataset.key ? null : el.dataset.key;
      return render();
    case 'goto-supp': return setTab('profile', 'suppCard');
    case 'supp-photo': return $('#fileSupp').click();
    case 'supp-new': state.suppEdit = { per: 'day', amounts: {} }; return render();
    case 'supp-edit': {
      const x = supps.loadSupps().find((y) => y.id === el.dataset.id);
      if (x) state.suppEdit = JSON.parse(JSON.stringify(x));
      return render();
    }
    case 'supp-cancel': state.suppEdit = null; return render();
    case 'supp-delete': {
      const today = localDate();
      let list = supps.loadSupps();
      const x = list.find((y) => y.id === el.dataset.id);
      if (!x || !confirm(`„${x.name}“ entfernen? Vergangene Tage behalten die Werte.`)) return;
      if (!x.from || x.from >= today) list = list.filter((y) => y !== x);
      else x.until = today;
      supps.saveSupps(list);
      state.suppEdit = null;
      render();
      return toast('Entfernt');
    }
    case 'supp-toggle': {
      const list = supps.loadSupps();
      const x = list.find((y) => y.id === el.dataset.id);
      if (!x) return;
      const skip = new Set(x.skip || []);
      if (skip.has(state.date)) skip.delete(state.date);
      else skip.add(state.date);
      x.skip = [...skip].sort();
      supps.saveSupps(list);
      return render();
    }
    case 'weigh-later':
      localStorage.setItem(WEIGH_SNOOZE_KEY, localDate());
      return render();
    case 'body-delete': {
      if (!confirm('Diese Messung löschen?')) return;
      await bodyStore.delete(el.dataset.date);
      await render();
      return toast('Messung gelöscht');
    }
    case 'model-load': return loadModelFromProfile();
    case 'export': {
      const data = await exportAll();
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const aEl = Object.assign(document.createElement('a'), { href: url, download: `teller-sicherung-${localDate()}.json` });
      document.body.appendChild(aEl);
      aEl.click();
      aEl.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      return toast(`${data.meals.length} Mahlzeiten exportiert`);
    }
    case 'import': return $('#fileImport').click();
    case 'wipe':
      if (!confirm('Wirklich ALLE Mahlzeiten löschen? Das kann nicht rückgängig gemacht werden.')) return;
      await mealStore.clear();
      state.photoURLs.clear();
      render();
      return toast('Alle Einträge gelöscht');
  }
});

function addFoodToDraft(food, amount) {
  if (!state.draft) return;
  state.draft.items.push(itemFromFood(food, amount));
  renderSheet();
  if (!$('#sheet').hidden) {
    const body = $('#sheetBody');
    setTimeout(() => {
      const last = body.querySelectorAll('.item');
      last[last.length - 1]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 30);
  }
}

document.addEventListener('input', (ev) => {
  const el = ev.target;
  const d = state.draft;
  if (el.id === 'pickerInput') {
    renderPickerResults(el.value);
    const q = el.value.trim();
    if (/^\d{8,14}$/.test(q) && off.validBarcode(q) && state.off.q !== q) runOffSearch(q); // vollständiger Barcode
    return;
  }
  if (el.dataset.action === 'meal-title' && d) {
    d.title = el.value;
    d.titleFromAI = false;
    return;
  }
  if ((el.dataset.action === 'qty' || el.dataset.action === 'piece-g') && d) {
    const idx = Number(el.dataset.idx);
    const it = d.items[idx];
    const v = Number(String(el.value).replace(',', '.'));
    if (!Number.isFinite(v) || v <= 0) return;
    if (el.dataset.action === 'piece-g') {
      const n = qtyOf(it);
      it.piece = v;
      it.pieceSrc = 'user';
      const lbl = el.parentElement.querySelector('.piece-src');
      if (lbl) lbl.textContent = '(änderbar)';
      it.amount = Math.round(v * n * 10) / 10;
    } else {
      it.amount = Math.round((it.mode === 'piece' && it.piece > 0 ? it.piece : it.portion) * v * 10) / 10;
    }
    return updateItemDisplay(idx);
  }
  if (el.dataset.action === 'amount' && d) {
    const idx = Number(el.dataset.idx);
    const v = Math.max(0, Math.round(Number(el.value) || 0));
    d.items[idx].amount = v;
    return updateItemDisplay(idx);
  }
  if (el.dataset.field || el.dataset.override) {
    clearTimeout(document._pt);
    document._pt = setTimeout(() => {
      if (el.dataset.field) {
        const f = el.dataset.field;
        const val = ['goal'].includes(f) ? el.value : Number(String(el.value).replace(',', '.'));
        if (f !== 'goal' && (!val || Number.isNaN(val))) return;
        state.profile[f] = val;
      } else {
        const k = el.dataset.override;
        state.profile.overrides = { ...(state.profile.overrides || {}) };
        if (el.value === '') delete state.profile.overrides[k];
        else state.profile.overrides[k] = Number(String(el.value).replace(',', '.'));
      }
      persistProfile();
      if (el.tagName === 'SELECT') render();
    }, 350);
  }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  const d = state.draft;
  if (el.id === 'fileSupp') {
    const file = el.files?.[0];
    el.value = '';
    if (file) readSuppPhoto(file);
    return;
  }
  if (el.id === 'fileCamera' || el.id === 'fileGallery') {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    if (d && !d.photo && !$('#sheet').hidden) {
      // Foto zu bestehendem Entwurf hinzufügen
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
      d.photo = await makeThumb(bitmap);
      d.photoURL = URL.createObjectURL(d.photo);
      state.recog = { status: 'idle' };
      renderSheet();
      return runRecognition(bitmap);
    }
    return startFromFile(file);
  }
  if (el.dataset.action === 'body-date' && el.value) {
    const e = await bodyStore.get(el.value);
    $('#bWeight').value = e?.weight ?? '';
    $('#bWaist').value = e?.waist ?? '';
    return;
  }
  if (el.id === 'fileImport') {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    try {
      const n = await importAll(JSON.parse(await file.text()));
      state.profile = loadProfile() || state.profile;
      state.hasProfile = !!loadProfile();
      state.favs = loadFavs();
      await loadFoods();
      render();
      toast(`${n} Mahlzeiten importiert`);
    } catch (e) {
      toast('Import fehlgeschlagen: ' + e.message, 5000);
    }
    return;
  }
  if (el.dataset.action === 'ai-model') {
    const s = online.loadSettings();
    online.saveSettings(s.provider === 'claude' ? { ...s, model: el.value } : { ...s, gmodel: el.value });
    render();
    return toast(`Modell: ${online.activeLabel()}`, 1500);
  }
  if (el.dataset.action === 'variant' && d && el.value) {
    const idx = Number(el.dataset.idx);
    const f = getFood(el.value);
    const amount = d.items[idx].amount;
    d.items[idx] = itemFromFood(f, amount);
    return renderSheet();
  }
  if (el.dataset.action === 'amount' && d) return renderSheet();
  if (el.dataset.action === 'meal-date' && d && el.value) {
    const t = new Date(d.ts);
    const nd = new Date(el.value + 'T' + t.toTimeString().slice(0, 8));
    d.date = el.value;
    d.ts = nd.toISOString();
    return;
  }
  if (el.dataset.action === 'meal-time' && d && el.value) {
    const nd = new Date(d.date + 'T' + el.value + ':00');
    d.ts = nd.toISOString();
    return;
  }
  if (el.dataset.field || el.dataset.override) {
    // sofort übernehmen (Blur/Enter) und neu zeichnen
    clearTimeout(document._pt);
    if (el.dataset.field) {
      const f = el.dataset.field;
      const val = f === 'goal' ? el.value : Number(String(el.value).replace(',', '.'));
      if (f === 'goal' || (val && !Number.isNaN(val))) state.profile[f] = val;
    } else {
      const k = el.dataset.override;
      state.profile.overrides = { ...(state.profile.overrides || {}) };
      if (el.value === '') delete state.profile.overrides[k];
      else state.profile.overrides[k] = Number(String(el.value).replace(',', '.'));
    }
    persistProfile();
    render();
  }
});

// Auf-/Zuklappen des Mikronährstoff-Bereichs merken ('toggle' blubbert nicht -> Capture)
document.addEventListener('toggle', (ev) => {
  if (ev.target.id === 'microsCard') localStorage.setItem(MICRO_OPEN_KEY, ev.target.open ? '1' : '0');
}, true);

document.addEventListener('submit', (ev) => {
  if (ev.target.id === 'customForm') {
    ev.preventDefault();
    submitCustomForm(ev.target);
  }
  if (ev.target.id === 'suppForm') {
    ev.preventDefault();
    submitSuppForm(ev.target);
  }
  if (ev.target.id === 'bodyForm' || ev.target.id === 'weighForm') {
    ev.preventDefault();
    saveBodyForm(ev.target);
  }
});

document.addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('.meter.tappable')) {
    ev.preventDefault();
    return ev.target.click();
  }
  if (ev.key === 'Enter' && ev.target.id === 'pickerInput') {
    ev.preventDefault();
    return runOffSearch(ev.target.value);
  }
  if (ev.key === 'Enter' && ev.target.id === 'aiHint') {
    ev.preventDefault();
    return document.querySelector('[data-action="ai-retry"]')?.click();
  }
  if (ev.key === 'Enter' && ev.target.id === 'aiKey') {
    ev.preventDefault();
    return document.querySelector('[data-action="ai-key-save"]')?.click();
  }
  if (ev.key !== 'Escape') return;
  if (!$('#picker').hidden) return customFormContext ? closeCustomForm() : closePicker();
  if (!$('#sheet').hidden) closeSheet();
});

async function testAIKey() {
  const s = online.loadSettings();
  if (!online.activeKey(s)) return;
  toast('Prüfe Schlüssel…', 8000);
  try {
    const r = await online.testKey();
    if (state.tab === 'profile') await render();
    toast(s.provider === 'claude'
      ? `Schlüssel funktioniert ✓ – Fotos werden jetzt mit ${r.label} analysiert (kostenpflichtig).`
      : `Schlüssel funktioniert ✓ – Gratis-Kontingent aktiv. Fotos werden jetzt kostenlos mit ${r.label} analysiert.`, 5000);
  } catch (e) {
    toast(await online.explainError(e), 8000);
  }
}

function persistProfile() {
  saveProfile(state.profile);
  state.hasProfile = true;
}

// ---------------------------------------------------------------- Start
async function init() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW nicht registriert', e));
    // Nach einem App-Update übernimmt der neue Service Worker -> einmal neu laden, damit alle Dateien
    // aus derselben Version stammen. Nicht mitten in einer Eingabe.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      if (state.draft || !$('#picker').hidden) {
        toast('Neue App-Version geladen – sie ist beim nächsten Öffnen aktiv.', 4000);
        return;
      }
      reloading = true;
      location.reload();
    });
  }
  try {
    await loadFoods();
  } catch (e) {
    console.error(e);
    toast('Lebensmittel-Datenbank konnte nicht geladen werden.', 6000);
  }
  await render();
  // Modell im Hintergrund vorwärmen, wenn es schon im Cache liegt
  if (await recognizer.modelCached()) {
    setTimeout(() => recognizer.load().catch(() => {}), 1500);
  }
}

init();

// Für Tests/Debugging
window.__teller = { state, recognizer, online, off, render };
