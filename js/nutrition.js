// Tagesbedarf & Nährwert-Berechnungen.
//
// Quellen (geprüft Dez. 2026, siehe README):
//  - Grundumsatz: Mifflin-St Jeor (1990); laut Review Frankenfield et al. 2005
//    die genaueste der gängigen Formeln, individuell aber ±10 % und mehr möglich.
//  - PAL-Stufen: DGE/ÖGE-Referenzwerte.
//  - Protein: DGE/ÖGE 0,8 g/kg KG (19–<65 J.), 1,0 g/kg (ab 65, Schätzwert).
//  - Fett: Richtwert 30 % der Energie (DGE: 30–35 % je nach PAL), ges. FS max. 10 %.
//  - Kohlenhydrate: Richtwert > 50 % der Energie.
//  - Ballaststoffe: mind. 30 g/Tag.
//  - Speisesalz: Orientierungswert bis 6 g/Tag.
//  - Freie Zucker: < 10 % der Energie (DAG/DDG/DGE-Konsensus 2018, WHO 2015).

export const NUTRIENTS = [
  // key, Label, Einheit, Art: target = Richtwert erreichen, min = mindestens, max = höchstens
  { key: 'k', label: 'Energie', unit: 'kcal', kind: 'target' },
  { key: 'pr', label: 'Protein', unit: 'g', kind: 'min' },
  { key: 'ch', label: 'Kohlenhydrate', unit: 'g', kind: 'target' },
  { key: 'f', label: 'Fett', unit: 'g', kind: 'target' },
  { key: 'fi', label: 'Ballaststoffe', unit: 'g', kind: 'min' },
  { key: 'sf', label: 'Gesättigte Fettsäuren', unit: 'g', kind: 'max' },
  { key: 'su', label: 'Zucker (gesamt)', unit: 'g', kind: 'max' },
  { key: 'sa', label: 'Salz', unit: 'g', kind: 'max' },
];

export const NUTRIENT_KEYS = NUTRIENTS.map((n) => n.key);

export const PAL_LEVELS = [
  { value: 1.3, label: 'Sehr wenig Bewegung', hint: 'überwiegend sitzend oder liegend (PAL 1,2–1,3)' },
  { value: 1.45, label: 'Sitzend', hint: 'Bürojob, kaum Freizeitbewegung (PAL 1,4–1,5)' },
  { value: 1.65, label: 'Überwiegend sitzend, etwas Bewegung', hint: 'zeitweise gehend/stehend, z. B. Studium, Busfahrer (PAL 1,6–1,7)' },
  { value: 1.85, label: 'Überwiegend gehend/stehend', hint: 'z. B. Verkauf, Gastronomie, Handwerk (PAL 1,8–1,9)' },
  { value: 2.2, label: 'Körperlich anstrengend', hint: 'z. B. Bau, Landwirtschaft, Leistungssport (PAL 2,0–2,4)' },
];

export const GOALS = [
  { value: 'lose', label: 'Abnehmen', delta: -500, hint: 'ca. −500 kcal/Tag (grobe Faustregel)' },
  { value: 'keep', label: 'Gewicht halten', delta: 0, hint: '' },
  { value: 'gain', label: 'Zunehmen', delta: 300, hint: 'ca. +300 kcal/Tag (grobe Faustregel)' },
];

export const DEFAULT_PROFILE = {
  name: '',
  sex: 'm',
  age: 35,
  height: 178,
  weight: 78,
  pal: 1.45,
  goal: 'keep',
  proteinPerKg: null, // null = DGE/ÖGE-Standard je nach Alter
  overrides: {}, // manuell gesetzte Ziele, z. B. { k: 2200 }
};

export function bmr(p) {
  // Mifflin-St Jeor: 10·kg + 6,25·cm − 5·Jahre + 5 (m) bzw. −161 (w)
  const base = 10 * p.weight + 6.25 * p.height - 5 * p.age;
  if (p.sex === 'm') return base + 5;
  if (p.sex === 'w') return base - 161;
  return base - 78; // divers/keine Angabe: Mittelwert beider Konstanten
}

export function proteinPerKg(p) {
  if (p.proteinPerKg) return p.proteinPerKg;
  return p.age >= 65 ? 1.0 : 0.8;
}

export function computeTargets(p) {
  const b = bmr(p);
  const tdee = b * p.pal;
  const goal = GOALS.find((g) => g.value === p.goal) || GOALS[1];
  const kcal = Math.max(1200, Math.round((tdee + goal.delta) / 10) * 10);
  const t = {
    k: kcal,
    pr: Math.round(proteinPerKg(p) * p.weight),
    f: Math.round((kcal * 0.3) / 9),
    ch: Math.round((kcal * 0.5) / 4),
    fi: 30,
    sf: Math.round((kcal * 0.1) / 9),
    su: Math.round((kcal * 0.1) / 4),
    sa: 6,
  };
  const auto = { ...t };
  for (const [k, v] of Object.entries(p.overrides || {})) {
    if (v !== null && v !== '' && !Number.isNaN(Number(v))) t[k] = Number(v);
  }
  return { targets: t, auto, bmr: Math.round(b), tdee: Math.round(tdee), floorApplied: kcal === 1200 && tdee + goal.delta < 1200 };
}

export const TARGET_NOTES = {
  k: 'Grundumsatz (Mifflin-St Jeor) × PAL ± Ziel. Individuelle Abweichung von ±10 % und mehr ist normal.',
  pr: 'DGE/ÖGE: 0,8 g je kg Körpergewicht (ab 65 J.: 1,0 g/kg, Schätzwert). Wer viel Kraftsport macht, kann einen eigenen Wert setzen.',
  ch: 'Richtwert: mehr als 50 % der Energie. Der Balken zeigt 50 %.',
  f: 'Richtwert: 30 % der Energie (DGE: 30–35 % je nach Aktivität).',
  fi: 'DGE/ÖGE: mindestens 30 g pro Tag.',
  sf: 'Höchstens 10 % der Energie.',
  su: 'Grenze < 10 % der Energie gilt für FREIE Zucker. Die Datenbank kennt nur Gesamtzucker (inkl. Obst/Milch) – der Balken überzeichnet daher eher.',
  sa: 'DGE: Orientierungswert bis 6 g Speisesalz pro Tag.',
};

// ---------- Rechnen mit Einträgen ----------

export function emptyTotals() {
  const o = {};
  for (const k of NUTRIENT_KEYS) o[k] = 0;
  o.unknown = new Set(); // Nährstoffe, bei denen mind. ein Wert fehlt
  return o;
}

export function itemNutrients(item) {
  const factor = item.amount / 100;
  const o = {};
  for (const k of NUTRIENT_KEYS) {
    const v = item.per100?.[k];
    o[k] = v === null || v === undefined ? null : v * factor;
  }
  return o;
}

export function addInto(totals, item) {
  const n = itemNutrients(item);
  for (const k of NUTRIENT_KEYS) {
    if (n[k] === null) totals.unknown.add(k);
    else totals[k] += n[k];
  }
  return totals;
}

export function mealTotals(meal) {
  const t = emptyTotals();
  for (const it of meal.items || []) addInto(t, it);
  return t;
}

export function dayTotals(meals) {
  const t = emptyTotals();
  for (const m of meals) for (const it of m.items || []) addInto(t, it);
  return t;
}

// ---------- Darstellung ----------

const nf0 = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 1 });

export function fmt(v, unit) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  if (unit === 'kcal') return nf0.format(v);
  if (Math.abs(v) >= 100) return nf0.format(v);
  return nf1.format(v);
}

/**
 * Status eines Balkens.
 * Rückgabe: { ratio, state: 'progress'|'good'|'warn'|'over', label, icon }
 */
export function meterState(kind, value, target) {
  const ratio = target > 0 ? value / target : 0;
  if (kind === 'max') {
    if (ratio > 1) return { ratio, state: 'over', icon: '!', label: 'über Grenze' };
    if (ratio >= 0.8) return { ratio, state: 'warn', icon: '•', label: 'fast erreicht' };
    return { ratio, state: 'progress', icon: '', label: 'unter Grenze' };
  }
  if (kind === 'min') {
    if (ratio >= 1) return { ratio, state: 'good', icon: '✓', label: 'erreicht' };
    return { ratio, state: 'progress', icon: '', label: 'noch offen' };
  }
  // target (Energie, Fett, KH)
  if (ratio > 1.1) return { ratio, state: 'over', icon: '!', label: 'deutlich darüber' };
  if (ratio >= 0.9) return { ratio, state: 'good', icon: '✓', label: 'im Zielbereich' };
  return { ratio, state: 'progress', icon: '', label: 'noch offen' };
}
