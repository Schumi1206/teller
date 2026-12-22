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
//  - Sportziele (Muskelaufbau, Fett ab & Muskeln auf, Definieren): siehe Kommentar bei GOALS.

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

// Mikronährstoffe (einklappbarer Bereich). Daten: Schweizer Nährwertdatenbank V6.1.
// Referenzwerte für Erwachsene: DGE/ÖGE (geprüft Dez. 2026):
//  - Magnesium: Schätzwert 350 mg (m) / 300 mg (w), 25–<51 J. (Fassung 2021); hier für alle Erwachsenen.
//  - Zink: 14 mg (m) / 8 mg (w) bei mittlerer Phytatzufuhr (2019; niedrig 11/7, hoch 16/10).
//  - Vitamin D: Schätzwert 20 µg bei FEHLENDER Eigensynthese (Sonne) – über Essen kaum erreichbar.
//  - Calcium: 1000 mg (19+ J.).
//  - Eisen: 11 mg (m); Frauen 16 mg bis 50 J. (mit Menstruation), 14 mg ab 51 J. (Neufassung 2023).
//  - Jod: 150 µg (Neufassung 2025, vorher 200/180 µg).
//  - Vitamin B12: Schätzwert 4,0 µg.  - Folat: 300 µg Folat-Äquivalente.
export const MICROS = [
  { key: 'mg', label: 'Magnesium', unit: 'mg', kind: 'min' },
  { key: 'zn', label: 'Zink', unit: 'mg', kind: 'min' },
  { key: 'vd', label: 'Vitamin D', unit: 'µg', kind: 'min' },
  { key: 'ca', label: 'Calcium', unit: 'mg', kind: 'min' },
  { key: 'fe', label: 'Eisen', unit: 'mg', kind: 'min' },
  { key: 'io', label: 'Jod', unit: 'µg', kind: 'min' },
  { key: 'b12', label: 'Vitamin B12', unit: 'µg', kind: 'min' },
  { key: 'fo', label: 'Folat', unit: 'µg', kind: 'min' },
];
export const MICRO_KEYS = MICROS.map((n) => n.key);

// Flüssigkeit = Wasser aus Getränken UND Speisen (Spalte "Wasser" der Datenbank, g ≈ ml).
// Sollwert: EFSA 2010, angemessene Gesamtwasserzufuhr (Getränke + Lebensmittel) 2,5 l (Männer) bzw. 2,0 l (Frauen)
// bei gemäßigter Temperatur und mittlerer Aktivität (PAL 1,6). Ohne das im Stoffwechsel gebildete Oxidationswasser.
export const FLUID = { key: 'wa', label: 'Flüssigkeit', unit: 'ml', kind: 'min' };

/** Alle Nährstoffe, die pro Lebensmittel gespeichert und summiert werden. */
export const NUTRIENT_KEYS = [...NUTRIENTS.map((n) => n.key), FLUID.key, ...MICRO_KEYS];

/** Mikronährstoff-Referenzwerte nach Geschlecht/Alter (divers: Mittel aus m und w). */
export function microTargets(p) {
  const by = (m, w) => (p.sex === 'm' ? m : p.sex === 'w' ? w : (m + w) / 2);
  return {
    mg: by(350, 300),
    zn: by(14, 8),
    vd: 20,
    ca: 1000,
    fe: by(11, p.age >= 51 ? 14 : 16),
    io: 150,
    b12: 4,
    fo: 300,
  };
}

export const PAL_LEVELS = [
  { value: 1.3, label: 'Sehr wenig Bewegung', hint: 'überwiegend sitzend oder liegend (PAL 1,2–1,3)' },
  { value: 1.45, label: 'Sitzend', hint: 'Bürojob, kaum Freizeitbewegung (PAL 1,4–1,5)' },
  { value: 1.65, label: 'Überwiegend sitzend, etwas Bewegung', hint: 'zeitweise gehend/stehend, z. B. Studium, Busfahrer (PAL 1,6–1,7)' },
  { value: 1.85, label: 'Überwiegend gehend/stehend', hint: 'z. B. Verkauf, Gastronomie, Handwerk (PAL 1,8–1,9)' },
  { value: 2.2, label: 'Körperlich anstrengend', hint: 'z. B. Bau, Landwirtschaft, Leistungssport (PAL 2,0–2,4)' },
];

// Sportliche Ziele (nur sinnvoll mit regelmäßigem Krafttraining):
//  - Muskelaufbau: Überschuss 10–20 % (Iraki et al. 2019, Ziel +0,25–0,5 % KG/Woche) -> hier +10 %;
//    Protein 1,6 g/kg (Morton et al. 2018: darüber kein weiterer Zuwachs an fettfreier Masse;
//    ISSN 2017: 1,4–2,0 g/kg).
//  - Fett ab & Muskeln auf (Rekomposition): kleines Defizit, deutlich unter ~500 kcal/Tag
//    (Murphy & Koehler: größere Defizite bremsen den Muskelzuwachs; Garthe et al. 2011: bei 0,7 %/Woche
//    noch Zuwachs, bei 1,4 % nicht) -> hier −10 %, Korridor 0 bis −0,5 %/Woche (eigene Ableitung).
//  - Definieren (Fett verlieren, Muskeln halten): −0,5 bis −1 % KG/Woche (Helms et al. 2014) -> hier −15 %
//    (≈ unteres Ende); Protein 2,3–3,1 g/kg fettfreie Masse (Helms 2014, ISSN 2017) ≈ 2,0 g/kg
//    Körpergewicht bei üblichem Körperfettanteil (eigene Umrechnung); Fett 15–30 % -> 25 %.
//  Kohlenhydrate bei allen drei: Rest der Energie.
//
// rate / rateKg: Zielkorridor für die Gewichtsveränderung pro Woche (Trend), [untere, obere Grenze]
//  in % des Körpergewichts bzw. kg. Quelle bzw. Annahme steht in rateNote.
export const GOALS = [
  {
    value: 'lose', label: 'Abnehmen', delta: -500, hint: 'ca. −500 kcal/Tag (grobe Faustregel)',
    rateKg: [-1, -0.5], rateNote: 'NHS/NICE: 0,5–1 kg pro Woche',
  },
  {
    value: 'keep', label: 'Gewicht halten', delta: 0, hint: '',
    rate: [-0.25, 0.25], rateNote: 'App-Annahme: bis ±0,25 % pro Woche gilt als stabil',
  },
  {
    value: 'gain', label: 'Zunehmen', delta: 300, hint: 'ca. +300 kcal/Tag (grobe Faustregel)',
    rate: [0.25, 0.5], rateNote: 'Orientierung wie Muskelaufbau (Iraki et al. 2019)',
  },
  {
    value: 'muscle', label: 'Muskelaufbau', factor: 0.1, proteinPerKg: 1.6, fatShare: 0.3, sport: true,
    hint: '+10 % Energie, Protein 1,6 g/kg – nur mit regelmäßigem Krafttraining sinnvoll',
    rate: [0.25, 0.5], rateNote: 'Iraki et al. 2019: +0,25–0,5 % pro Woche',
  },
  {
    value: 'recomp', label: 'Fett ab & Muskeln auf', factor: -0.1, proteinPerKg: 2.0, fatShare: 0.25, sport: true,
    hint: '−10 % Energie, Protein 2,0 g/kg, Fett 25 % – nur mit Krafttraining; Bauchumfang mitbeobachten',
    rate: [-0.5, 0], rateNote: 'abgeleitet aus Studien (Murphy & Koehler, Garthe 2011, Helms 2014) – keine offizielle Empfehlung',
  },
  {
    value: 'cut', label: 'Muskeln definieren', factor: -0.15, proteinPerKg: 2.0, fatShare: 0.25, sport: true,
    hint: '−15 % Energie, Protein 2,0 g/kg, Fett 25 % – mit Krafttraining, um Muskeln zu halten',
    rate: [-1, -0.5], rateNote: 'Helms et al. 2014: −0,5 bis −1 % pro Woche',
  },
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

export function goalOf(p) {
  return GOALS.find((g) => g.value === p.goal) || GOALS[1];
}

export function proteinPerKg(p) {
  if (p.proteinPerKg) return p.proteinPerKg;
  const g = goalOf(p);
  if (g.proteinPerKg) return g.proteinPerKg;
  return p.age >= 65 ? 1.0 : 0.8;
}

export function computeTargets(p) {
  const b = bmr(p);
  const tdee = b * p.pal;
  const goal = goalOf(p);
  const raw = goal.factor !== undefined ? tdee * (1 + goal.factor) : tdee + goal.delta;
  const kcal = Math.max(1200, Math.round(raw / 10) * 10);
  const protein = Math.round(proteinPerKg(p) * p.weight);
  const fatShare = goal.fatShare ?? 0.3;
  const fat = Math.round((kcal * fatShare) / 9);
  // Sportziele: Kohlenhydrate = Rest der Energie; sonst DGE-Richtwert 50 %
  const carbs = goal.sport ? Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4)) : Math.round((kcal * 0.5) / 4);
  const t = {
    k: kcal,
    pr: protein,
    f: fat,
    ch: carbs,
    fi: 30,
    sf: Math.round((kcal * 0.1) / 9),
    su: Math.round((kcal * 0.1) / 4),
    sa: 6,
    wa: p.sex === 'm' ? 2500 : p.sex === 'w' ? 2000 : 2250,
    ...microTargets(p),
  };
  const auto = { ...t };
  for (const [k, v] of Object.entries(p.overrides || {})) {
    if (v !== null && v !== '' && !Number.isNaN(Number(v))) t[k] = Number(v);
  }
  return { targets: t, auto, bmr: Math.round(b), tdee: Math.round(tdee), floorApplied: kcal === 1200 && raw < 1200 };
}

/** Erklärtexte je nach Ziel (Sportziele haben andere Protein-/Fett-/KH-Logik). */
export function targetNotes(p) {
  const g = goalOf(p);
  if (!g.sport) return TARGET_NOTES;
  const notes = { ...TARGET_NOTES };
  if (g.value === 'muscle') {
    notes.k = 'Bedarf (Mifflin-St Jeor × PAL) + 10 %. Empfehlung für Muskelaufbau: 10–20 % Überschuss, Gewichtszunahme ca. 0,25–0,5 % des Körpergewichts pro Woche (Iraki et al. 2019). Nimmst du schneller zu, Ziel senken.';
    notes.pr = 'Muskelaufbau: 1,6 g je kg Körpergewicht. Darüber wurde im Mittel kein zusätzlicher Muskelzuwachs gemessen (Morton et al. 2018); ISSN empfiehlt 1,4–2,0 g/kg. Wirkt nur zusammen mit Krafttraining.';
  } else if (g.value === 'recomp') {
    notes.k = 'Bedarf (Mifflin-St Jeor × PAL) − 10 %. Ein kleines Defizit: Größere Defizite (um 500 kcal/Tag und mehr) bremsen den Muskelzuwachs deutlich (Meta-Analyse Murphy & Koehler). Zielkorridor: Gewicht 0 bis −0,5 % pro Woche.';
    notes.pr = 'Fett ab & Muskeln auf: 2,0 g je kg Körpergewicht – im Defizit wird mehr Protein empfohlen (2,3–3,1 g je kg fettfreie Masse, Helms et al. 2014). Bei deutlichem Übergewicht zu hoch gerechnet; dann eigenen Wert eintragen.';
    notes.f = 'Fett ab & Muskeln auf: 25 % der Energie (Empfehlung 15–30 %, Helms et al. 2014).';
  } else {
    notes.k = 'Bedarf (Mifflin-St Jeor × PAL) − 15 %. Empfehlung zum Definieren: 0,5–1 % des Körpergewichts pro Woche abnehmen, damit möglichst wenig Muskulatur verloren geht (Helms et al. 2014). Die −15 % liegen grob am unteren Ende.';
    notes.pr = 'Definieren: 2,0 g je kg Körpergewicht. Studien nennen 2,3–3,1 g je kg fettfreie Masse (Helms et al. 2014, ISSN 2017) – bei üblichem Körperfettanteil sind das ungefähr 2 g je kg Körpergewicht (Näherung). Bei deutlichem Übergewicht ist das zu hoch gerechnet; dann lieber einen eigenen Wert eintragen.';
    notes.f = 'Definieren: 25 % der Energie (Empfehlung 15–30 %, Helms et al. 2014), damit mehr Platz für Kohlenhydrate bleibt.';
  }
  notes.ch = 'Sportziel: Kohlenhydrate sind der Rest der Energie nach Protein und Fett. Sie liefern die Energie fürs Training.';
  return notes;
}

export const TARGET_NOTES = {
  k: 'Grundumsatz (Mifflin-St Jeor) × PAL ± Ziel. Individuelle Abweichung von ±10 % und mehr ist normal.',
  pr: 'DGE/ÖGE: 0,8 g je kg Körpergewicht (ab 65 J.: 1,0 g/kg, Schätzwert). Wer regelmäßig Krafttraining macht, wählt besser eines der Sportziele (Muskelaufbau, Fett ab & Muskeln auf, Definieren).',
  ch: 'Richtwert: mehr als 50 % der Energie. Der Balken zeigt 50 %.',
  f: 'Richtwert: 30 % der Energie (DGE: 30–35 % je nach Aktivität).',
  fi: 'DGE/ÖGE: mindestens 30 g pro Tag.',
  sf: 'Höchstens 10 % der Energie.',
  su: 'Grenze < 10 % der Energie gilt für FREIE Zucker. Die Datenbank kennt nur Gesamtzucker (inkl. Obst/Milch) – der Balken überzeichnet daher eher.',
  sa: 'DGE: Orientierungswert bis 6 g Speisesalz pro Tag.',
  wa: 'EFSA: angemessene Gesamtwasserzufuhr 2,5 l (Männer) bzw. 2,0 l (Frauen) pro Tag – aus Getränken UND Speisen, bei gemäßigter Temperatur und mittlerer Aktivität. Bei Hitze, Sport oder Fieber mehr. Gezählt wird der Wassergehalt laut Datenbank (z. B. Gurke 96 %, Nudeln gekocht ca. 65 %). Bei Getränken ohne Angabe schätzt die App: 100 ml minus Nährstoffe.',
  mg: 'DGE/ÖGE-Schätzwert: 350 mg (Männer) bzw. 300 mg (Frauen). Phytat aus Vollkorn und Hülsenfrüchten kann die Aufnahme senken.',
  zn: 'DGE/ÖGE: 14 mg (Männer) bzw. 8 mg (Frauen) bei mittlerer Phytatzufuhr. Viel Vollkorn/Hülsenfrüchte und wenig Fleisch: eher 16 bzw. 10 mg; wenig davon: 11 bzw. 7 mg – bei Bedarf eigenen Wert im Profil eintragen.',
  vd: 'DGE/ÖGE-Schätzwert 20 µg gilt, wenn der Körper KEIN Vitamin D selbst bildet. Normalerweise stammt der Großteil aus Sonnenlicht auf der Haut – über Essen allein erreicht man den Wert kaum. Ob du genug hast, zeigt nur eine Blutmessung (25-OH-D).',
  ca: 'DGE/ÖGE: 1000 mg pro Tag für Erwachsene.',
  fe: 'DGE/ÖGE (2023): 11 mg (Männer), 16 mg (Frauen mit Menstruation), 14 mg (Frauen nach den Wechseljahren). Die App nimmt bei Frauen bis 50 Jahre 16 mg an.',
  io: 'DGE/ÖGE (2025): 150 µg pro Tag. Die Datenbank kennt Jodsalz in Fertiggerichten nur teilweise – zu Hause mit Jodsalz gesalzenes Essen ist eher unterschätzt.',
  b12: 'DGE/ÖGE-Schätzwert: 4,0 µg pro Tag. Kommt fast nur in tierischen Lebensmitteln vor; bei veganer Ernährung ist ein Präparat nötig.',
  fo: 'DGE/ÖGE: 300 µg Folat-Äquivalente pro Tag. Wer schwanger werden möchte, braucht zusätzlich 400 µg Folsäure als Präparat.',
};

// ---------- Rechnen mit Einträgen ----------

export function emptyTotals() {
  const o = {};
  for (const k of NUTRIENT_KEYS) o[k] = 0;
  o.unknown = new Set(); // Nährstoffe, bei denen mind. ein Wert fehlt
  return o;
}

/** Wasser pro 100: aus der Datenbank, sonst bei Getränken (ml) geschätzt als 100 minus Nährstoffe. */
export function waterPer100(item) {
  const p = item.per100 || {};
  if (p.wa !== null && p.wa !== undefined) return p.wa;
  if (item.unit !== 'ml') return null;
  const dry = ['pr', 'f', 'ch', 'fi', 'sa'].reduce((a, k) => a + (Number(p[k]) || 0), 0) + (Number(p.al) || 0);
  return Math.max(0, Math.min(100, 100 - dry));
}

export function itemNutrients(item) {
  const factor = item.amount / 100;
  const o = {};
  for (const k of NUTRIENT_KEYS) {
    const v = k === 'wa' ? waterPer100(item) : item.per100?.[k];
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
