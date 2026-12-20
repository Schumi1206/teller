// Teller – App-Logik (Vanilla JS, keine Build-Schritte nötig).
import {
  NUTRIENTS, NUTRIENT_KEYS, PAL_LEVELS, GOALS, DEFAULT_PROFILE, targetNotes, goalOf,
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

// ---------------------------------------------------------------- Zustand
const state = {
  profile: loadProfile(),
  hasProfile: !!loadProfile(),
  date: localDate(),
  tab: 'today',
  openNotes: new Set(),
  draft: null,
  recog: { status: 'idle', progress: 0, text: '', result: null, error: null },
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
function meterHTML(n, value, target, unknown, opts = {}) {
  const st = meterState(n.kind, value, target);
  const scaleMax = Math.max(1, st.ratio);
  const fillPct = Math.min(100, (st.ratio / scaleMax) * 100);
  const targetPct = (1 / scaleMax) * 100;
  const kindWord = n.kind === 'max' ? 'max.' : n.kind === 'min' ? 'mind.' : 'Ziel';
  let rest = '';
  if (n.kind === 'max') rest = value <= target ? `noch ${fmt(target - value, n.unit)} ${n.unit} bis zur Grenze` : `${fmt(value - target, n.unit)} ${n.unit} über der Grenze`;
  else if (value < target) rest = `noch ${fmt(target - value, n.unit)} ${n.unit}`;
  else rest = n.kind === 'min' ? `+${fmt(value - target, n.unit)} ${n.unit}` : `${fmt(value - target, n.unit)} ${n.unit} über Ziel`;
  const open = state.openNotes.has(n.key);
  const label = `${n.label}: ${fmt(value, n.unit)} von ${kindWord} ${fmt(target, n.unit)} ${n.unit}, ${st.label}`;
  return `
  <div class="meter kind-${n.kind} state-${st.state}" role="meter" aria-valuemin="0" aria-valuemax="${Math.round(target)}" aria-valuenow="${Math.round(value)}" aria-label="${esc(label)}">
    ${opts.compact ? '' : `<div class="meter-name">${esc(n.label)}
      <button class="info-btn" data-action="note" data-key="${n.key}" aria-expanded="${open}" aria-label="Erklärung zu ${esc(n.label)}">ⓘ</button>
    </div>
    <div class="meter-val"><b>${fmt(value, n.unit)}</b> / ${kindWord} ${fmt(target, n.unit)} ${esc(n.unit)}</div>`}
    <div class="meter-track"><div class="meter-fill" style="width:${fillPct.toFixed(1)}%"></div>${st.ratio > 1 ? `<div class="meter-target" style="left:calc(${targetPct.toFixed(1)}% - 1px)" title="Zielwert"></div>` : ''}</div>
    <div class="meter-status">${st.icon ? `<span class="badge" aria-hidden="true">${st.icon}</span>` : ''}<span>${esc(st.icon ? st.label + ' · ' : '')}${esc(rest)}</span>
      ${unknown ? `<span class="unknown-hint">· Werte teils unbekannt</span>` : ''}</div>
    ${open && !opts.compact ? `<div class="meter-note">${esc(targetNotes(state.profile)[n.key])}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- Heute
async function renderToday() {
  const view = $('#view-today');
  const list = await mealStore.byDate(state.date);
  const tot = dayTotals(list);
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

  view.innerHTML = `
    ${welcome}
    <div class="card">
      <div class="row between"><h3 style="margin:0">Energie</h3><button class="info-btn" data-action="note" data-key="k" aria-label="Erklärung zu Energie">ⓘ</button></div>
      <div class="hero" style="margin-top:8px"><span class="hero-value">${fmt(kcal, 'kcal')}</span><span class="hero-unit">kcal</span></div>
      <div class="hero-sub">${remaining >= 0 ? `noch <b>${fmt(remaining, 'kcal')} kcal</b> von ${fmt(t.k, 'kcal')}` : `<b>${fmt(-remaining, 'kcal')} kcal</b> über dem Ziel von ${fmt(t.k, 'kcal')}`}</div>
      ${meterHTML(energy, kcal, t.k, tot.unknown.has('k'), { compact: true })}
    </div>
    <div class="card">
      <h3>Nährstoffe</h3>
      <div class="meters">
        ${NUTRIENTS.slice(1).map((n) => meterHTML(n, tot[n.key], t[n.key], tot.unknown.has(n.key))).join('')}
      </div>
    </div>
    ${mealsHTML}
    <p class="foot">Alle Werte sind Schätzungen auf Basis von Standardrezepten und deiner Mengenangabe – keine medizinische Beratung.</p>
  `;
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
    const scaleMax = Math.max(1, st.ratio);
    rows.push(`<button class="day-row" data-action="goto-day" data-date="${d}" aria-label="${esc(dateLabel(d))}: ${fmt(tot.k, 'kcal')} kcal">
      <span class="small"><b>${esc(dateLabel(d))}</b><br><span class="muted tiny">${ms.length} Mahlz.</span></span>
      <span class="meter kind-target state-${ms.length ? st.state : 'progress'}" style="display:block"><span class="meter-track" style="display:block"><span class="meter-fill" style="width:${Math.min(100, (st.ratio / scaleMax) * 100).toFixed(1)}%"></span>${st.ratio > 1 ? `<span class="meter-target" style="left:calc(${(100 / scaleMax).toFixed(1)}% - 1px)"></span>` : ''}</span></span>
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
  const customs = allFoods().filter((f) => f.src === 'EIGEN');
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
      ${NUTRIENTS.map((n) => `<tr>
        <td>${esc(n.label)}<br><span class="tiny muted">${n.kind === 'max' ? 'Obergrenze' : n.kind === 'min' ? 'Mindestmenge' : 'Richtwert'}${n.key === 'pr' ? ` · ${proteinPerKg(p).toFixed(1).replace('.', ',')} g/kg` : ''}${n.key === 'ch' && goal.sport ? ' · Rest der Energie' : ''}${n.key === 'f' && goal.fatShare ? ` · ${Math.round(goal.fatShare * 100)} % der Energie` : ''}</span></td>
        <td class="num">${fmt(auto[n.key], n.unit)} ${n.unit}</td>
        <td class="num"><input type="number" inputmode="decimal" step="any" min="0" placeholder="auto" value="${p.overrides?.[n.key] ?? ''}" data-override="${n.key}" aria-label="Eigener Wert ${esc(n.label)}"></td></tr>`).join('')}
      </tbody>
    </table>
    <p class="tiny muted" style="margin:8px 0 0">Aktiv: ${fmt(t.k, 'kcal')} kcal · Protein ${fmt(t.pr, 'g')} g · Fett ${fmt(t.f, 'g')} g · KH ${fmt(t.ch, 'g')} g</p>
  </div>

  <div class="card">
    <h3>Bilderkennung (offline)</h3>
    <p class="small muted" style="margin:0 0 10px">${esc(recognizer.MODEL_INFO.name)}. Läuft komplett auf deinem Gerät; Fotos werden nirgends hochgeladen. Einmaliger Download von ca. 100 MB (Modell 84 MB + Laufzeit 15 MB), danach offline nutzbar.</p>
    <div class="row between"><span class="small">Status: <b id="modelStatus">${recognizer.isReady() ? 'geladen ✓' : cached ? 'heruntergeladen ✓' : 'noch nicht geladen'}</b></span>
      <button class="btn small" data-action="model-load" ${recognizer.isReady() ? 'disabled' : ''}>${cached ? 'Initialisieren' : 'Jetzt laden'}</button></div>
    <div class="progress" id="modelProgress" hidden style="margin-top:10px"><i></i></div>
  </div>

  <div class="card">
    <div class="row between"><h3 style="margin:0">Eigene Lebensmittel</h3><button class="btn small" data-action="custom-new">＋ Neu</button></div>
    <p class="tiny muted" style="margin:6px 0 8px">Z. B. Produkte mit Nährwerttabelle auf der Verpackung.</p>
    ${customs.length ? customs.map((f) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--hair)"><span class="small">${esc(f.n)} <span class="muted">· ${fmt(f.k, 'kcal')} kcal/100 ${f.u}</span></span><span><button class="btn small" data-action="custom-edit" data-id="${f.id}">Bearbeiten</button></span></div>`).join('') : '<p class="small muted" style="margin:0">Noch keine.</p>'}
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
      <p class="muted">${esc(meta?.source || '')}. ${meta?.count || ''} Einträge pro 100 g bzw. 100 ml. Einträge mit „Rezept“ sind von dieser App aus Datenbank-Zutaten zusammengesetzt (Schätzung, ohne Garverluste und ohne zugesetztes Salz). Standardportionen sind Schätzwerte.</p></details>
    <details><summary>Wie genau ist die Foto-Erkennung?</summary>
      <p class="muted">Das Modell erkennt, <em>was</em> wahrscheinlich auf dem Teller liegt – nicht wie viel und nicht, wie viel Öl, Butter oder Sahne verwendet wurde. Diese beiden Punkte machen in der Praxis den größten Fehler aus. Prüfe deshalb immer den Vorschlag und passe die Menge an.</p>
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

function setTab(tab) {
  state.tab = tab;
  window.scrollTo({ top: 0 });
  render();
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

async function runRecognition(bitmap) {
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
  $('#sheet').hidden = true;
  document.body.style.overflow = '';
  if (state.draft?.photoURL && state.draft.isNew) URL.revokeObjectURL(state.draft.photoURL);
  state.draft = null;
}

function recogHTML() {
  const d = state.draft;
  if (!d.photo) return '';
  const r = state.recog;
  if (r.status === 'idle') return '';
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
  const chipsFactors = [0.5, 1, 1.5, 2];
  return `<div class="item" data-idx="${idx}">
    <div class="item-head">
      <div class="grow"><div class="item-name">${esc(shortName(it.name))}${it.src === 'REZ' ? '<span class="tag">REZEPT</span>' : ''}${it.src === 'EIGEN' ? '<span class="tag">EIGEN</span>' : ''}</div>
        <div class="item-src">${esc(food ? sourceLabel(food) : 'gespeicherte Werte')} · ${esc(it.name)}</div></div>
      ${food ? `<button class="icon-btn" data-action="fav" data-id="${food.id}" aria-pressed="${state.favs.has(food.id)}" aria-label="${state.favs.has(food.id) ? 'Aus Favoriten entfernen' : 'Als Favorit merken'}" style="font-size:20px">${state.favs.has(food.id) ? '★' : '☆'}</button>` : ''}
      <button class="icon-btn" data-action="item-remove" data-idx="${idx}" aria-label="Entfernen" style="font-size:18px">🗑</button>
    </div>
    <div class="amount">
      <input type="number" inputmode="numeric" min="0" step="5" value="${it.amount}" data-action="amount" data-idx="${idx}" aria-label="Menge in ${it.unit}">
      <span class="small muted">${esc(it.unit)}</span>
      <input type="range" min="0" max="${Math.round(maxAmt)}" step="5" value="${it.amount}" data-action="amount" data-idx="${idx}" aria-label="Menge">
    </div>
    <div class="chips">${chipsFactors.map((f) => `<button class="chip ${Math.abs(it.amount - it.portion * f) < 1 ? 'on' : ''}" data-action="portion" data-idx="${idx}" data-f="${f}">${f === 0.5 ? '½' : f === 1.5 ? '1½' : f}× Portion</button>`).join('')}</div>
    <div class="item-nutr">
      <span><b>${fmt(n.k, 'kcal')}</b>kcal</span><span><b>${fmt(n.pr, 'g')} g</b>Protein</span><span><b>${fmt(n.f, 'g')} g</b>Fett</span><span><b>${fmt(n.ch, 'g')} g</b>KH</span>
    </div>
    ${variants.length ? `<select data-action="variant" data-idx="${idx}" aria-label="Variante wählen"><option value="">Variante wählen…</option>${variants.map((v) => `<option value="${v.id}">${esc(v.n)}</option>`).join('')}</select>` : ''}
    ${food?.items ? `<button class="btn small" data-action="split" data-idx="${idx}">In Zutaten aufteilen (anpassen)</button>` : ''}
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
  el.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', Math.abs(it.amount - it.portion * Number(c.dataset.f)) < 1));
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
  return `${f.src === 'REZ' ? '<span class="tag">REZEPT</span>' : ''}${f.src === 'EIGEN' ? '<span class="tag">EIGEN</span>' : ''}`;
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
    box.innerHTML = `${res.map((f) => resRowHTML(f)).join('')}
      ${!res.length ? '<div class="notice">Nichts gefunden. Versuche ein allgemeineres Wort (z. B. „Kuchen“ statt „Sachertorte“) oder lege ein eigenes Lebensmittel an.</div>' : ''}
      <button class="btn block" data-action="custom-new-pick">＋ Eigenes Lebensmittel anlegen</button>`;
    return;
  }
  const ctx = state.pickerCtx || { recentFoods: [], repeat: [] };
  const favFoods = [...state.favs].map((id) => getFood(id)).filter(Boolean);
  const recipes = allFoods().filter((f) => f.src === 'REZ' || f.src === 'EIGEN').slice(0, 40);
  const sec = (title) => `<div class="pick-sec">${title}</div>`;
  box.innerHTML = `
    ${ctx.repeat.length ? sec('Ganze Mahlzeit wiederholen') + ctx.repeat.map((m) => {
      const t = mealTotals(m);
      const name = m.title || autoTitle(m.items);
      return `<button class="res repeat-meal" data-action="repeat-meal" data-id="${m.id}"><span style="min-width:0"><div class="res-name">${esc(name)}</div><div class="res-sub">${esc(dateLabel(m.date))} · ${esc(m.slot)} · ${m.items.length} Komponente${m.items.length === 1 ? '' : 'n'}</div></span><span class="res-kcal">${fmt(t.k, 'kcal')} kcal</span></button>`;
    }).join('') : ''}
    ${favFoods.length ? sec('Favoriten') + favFoods.map((f) => resRowHTML(f)).join('') : ''}
    ${ctx.recentFoods.length ? sec('Zuletzt gegessen') + ctx.recentFoods.map(({ food, amount }) => resRowHTML(food, { amount, sub: `zuletzt ${fmt(amount, food.u)} ${food.u}` })).join('') : ''}
    ${sec('Zusammengesetzte Gerichte & eigene Lebensmittel')}
    ${!favFoods.length ? '<div class="tiny muted" style="margin:-2px 2px 4px">Tipp: Mit ☆ merkst du dir Lebensmittel als Favoriten.</div>' : ''}
    ${recipes.map((f) => resRowHTML(f)).join('')}
    <button class="btn block" data-action="custom-new-pick">＋ Eigenes Lebensmittel anlegen</button>`;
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
  $('#pickerInput').hidden = true;
  $('#pickerResults').innerHTML = customFormHTML(food || {});
  setTimeout(() => $('#cfName')?.focus(), 50);
}
function closeCustomForm() {
  $('#pickerInput').hidden = false;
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
  await customFoods.put(f);
  addCustomToIndex(f);
  const ctx = customFormContext;
  const cb = state.pickerCb;
  $('#pickerInput').hidden = false;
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
    case 'pick': {
      const f = getFood(el.dataset.id);
      const cb = state.pickerCb;
      closePicker();
      if (cb && f) cb(f, el.dataset.amount ? Number(el.dataset.amount) : undefined);
      return;
    }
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
    case 'custom-new-pick': return openCustomForm({ n: $('#pickerInput').value }, 'picker');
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
  if (el.id === 'pickerInput') return renderPickerResults(el.value);
  if (el.dataset.action === 'meal-title' && d) {
    d.title = el.value;
    return;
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

document.addEventListener('submit', (ev) => {
  if (ev.target.id === 'customForm') {
    ev.preventDefault();
    submitCustomForm(ev.target);
  }
  if (ev.target.id === 'bodyForm') {
    ev.preventDefault();
    saveBodyForm(ev.target);
  }
});

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (!$('#picker').hidden) return customFormContext ? closeCustomForm() : closePicker();
  if (!$('#sheet').hidden) closeSheet();
});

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
window.__teller = { state, recognizer, render };
