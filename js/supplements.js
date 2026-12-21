// Tägliche Nahrungsergänzung: einmal anlegen, wird jeden Tag automatisch mitgezählt.
// Gespeichert in localStorage (verlässt das Gerät nicht). Reine Funktionen + Speicher, ohne DOM.
import { MICROS } from './nutrition.js';

const KEY = 'teller.supps';

/** Zusätzliche Werte, die es (fast) nur über Präparate gibt – ohne Balken, weil Essen dafür nicht erfasst ist. */
export const SUPP_EXTRAS = [
  { key: 'om3', label: 'Omega-3 (EPA + DHA)', unit: 'mg', note: 'EFSA-Richtwert 250 mg/Tag; Fisch aus deinen Mahlzeiten ist hier nicht mitgezählt' },
  { key: 'k2', label: 'Vitamin K2', unit: 'µg', note: 'kein eigener Referenzwert (EFSA 2017)' },
];

/** Eingabefelder im Formular (Reihenfolge = Anzeige). */
export const SUPP_FIELDS = [
  ...SUPP_EXTRAS.map((x) => ({ key: x.key, label: x.label, unit: x.unit })),
  ...MICROS.map((m) => ({
    key: m.key,
    label: m.key === 'fo' ? 'Folsäure/Folat' : m.label,
    unit: m.unit,
    hint: m.key === 'vd' ? '1 µg = 40 I.E.' : m.key === 'fo' ? 'wie auf der Packung (µg)' : '',
  })),
];
export const SUPP_KEYS = SUPP_FIELDS.map((f) => f.key);

export function loadSupps() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveSupps(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

/** Präparat ist an diesem Tag Teil des Plans (unabhängig davon, ob für diesen Tag abgehakt). */
export function scheduledOn(s, date) {
  return (!s.from || date >= s.from) && (!s.until || date < s.until);
}

/** Präparat zählt an diesem Tag (im Plan und nicht für diesen Tag abgewählt). */
export function takenOn(s, date) {
  return scheduledOn(s, date) && !(s.skip || []).includes(date);
}

/** Menge pro Tag: Wochenpräparate (z. B. Vitamin D 1× pro Woche) werden auf 7 Tage verteilt. */
export function dailyAmount(s, key) {
  const v = Number(s.amounts?.[key]);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return s.per === 'week' ? v / 7 : v;
}

/** Summe aller an diesem Tag eingenommenen Präparate je Nährstoff. */
export function suppTotals(list, date) {
  const sum = Object.fromEntries(SUPP_KEYS.map((k) => [k, 0]));
  for (const s of list) {
    if (!takenOn(s, date)) continue;
    for (const k of SUPP_KEYS) sum[k] += dailyAmount(s, k);
  }
  return sum;
}

/** Kurztext der Inhaltsstoffe, z. B. "Vitamin D 20 µg · Omega-3 (EPA + DHA) 500 mg". */
export function suppSummary(s, fmt) {
  const parts = SUPP_FIELDS.filter((f) => Number(s.amounts?.[f.key]) > 0).map((f) => `${f.label} ${fmt(Number(s.amounts[f.key]), f.unit)} ${f.unit}`);
  return (parts.join(' · ') || 'keine Inhaltsstoffe angegeben') + (s.per === 'week' ? ' – pro Woche' : '');
}
