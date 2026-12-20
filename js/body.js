// Gewichtsverlauf: Trend, gleitender Schnitt, Zielkorridor je Ziel.
// Reine Funktionen (ohne DOM) – in Node testbar.
import { goalOf } from './nutrition.js';

const DAY = 86400000;
const toDay = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY);
export const dayToISO = (d) => new Date(d * DAY).toISOString().slice(0, 10);

/** Einträge mit Gewicht, aufsteigend nach Datum. */
export function weightEntries(entries) {
  return entries.filter((e) => Number(e.weight) > 0).sort((a, b) => a.date.localeCompare(b.date));
}

/** Gleitender Mittelwert über die letzten `days` Kalendertage (inkl. Tag selbst), je Eintrag. */
export function movingAvg(entries, days = 7) {
  const w = weightEntries(entries);
  return w.map((e, i) => {
    const d = toDay(e.date);
    let sum = 0;
    let n = 0;
    for (let j = i; j >= 0 && d - toDay(w[j].date) < days; j--) {
      sum += Number(w[j].weight);
      n++;
    }
    return { date: e.date, avg: sum / n, n };
  });
}

/**
 * Trend per linearer Regression über die letzten `windowDays` Tage bis `today`.
 * Braucht mind. 4 Messungen über mind. 7 Tage – sonst null.
 */
export function trend(entries, today, windowDays = 21) {
  const end = toDay(today);
  const pts = weightEntries(entries)
    .map((e) => ({ x: toDay(e.date), y: Number(e.weight) }))
    .filter((p) => p.x <= end && end - p.x < windowDays);
  if (pts.length < 4) return null;
  const span = pts[pts.length - 1].x - pts[0].x;
  if (span < 7) return null;
  const mx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
  const my = pts.reduce((a, p) => a + p.y, 0) / pts.length;
  let sxy = 0;
  let sxx = 0;
  for (const p of pts) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
  }
  const slope = sxy / sxx; // kg pro Tag
  const at = (x) => my + slope * (x - mx);
  return {
    kgPerWeek: slope * 7,
    pctPerWeek: ((slope * 7) / my) * 100,
    n: pts.length,
    spanDays: span,
    from: dayToISO(pts[0].x),
    to: dayToISO(pts[pts.length - 1].x),
    startValue: at(pts[0].x),
    meanWeight: my,
  };
}

/** Zielkorridor des aktuellen Ziels in % und kg pro Woche (bei Gewicht `weight`). */
export function corridorOf(profile, weight = profile.weight) {
  const g = goalOf(profile);
  let lo;
  let hi;
  if (g.rateKg) {
    lo = (g.rateKg[0] / weight) * 100;
    hi = (g.rateKg[1] / weight) * 100;
  } else {
    [lo, hi] = g.rate || [-0.25, 0.25];
  }
  return { lo, hi, loKg: (lo / 100) * weight, hiKg: (hi / 100) * weight, note: g.rateNote || '', goal: g };
}

/**
 * Bewertung des Trends gegen den Korridor.
 * state: good (im Korridor) | info (richtige Richtung, nur langsamer – kein Problem) | warn (zu schnell / falsche Richtung)
 */
export function assess(tr, corr) {
  if (!tr) return null;
  const r = tr.pctPerWeek;
  const eps = 1e-9;
  if (r >= corr.lo - eps && r <= corr.hi + eps) return { state: 'good', icon: '✓', label: 'im Zielbereich' };
  if (corr.lo < 0 && corr.hi > 0) {
    // Halten
    return { state: 'warn', icon: '!', label: r > corr.hi ? 'Gewicht steigt' : 'Gewicht sinkt' };
  }
  if (corr.hi <= 0) {
    // Abnehmen bzw. 0 bis −x
    if (r < corr.lo) return { state: 'warn', icon: '!', label: 'schneller als der Zielbereich' };
    if (r > 0) {
      return corr.hi === 0
        ? { state: 'info', icon: 'i', label: 'Gewicht steigt leicht – Bauchumfang prüfen' }
        : { state: 'warn', icon: '!', label: 'Gewicht steigt statt zu sinken' };
    }
    return { state: 'info', icon: 'i', label: 'langsamer als der Zielbereich' };
  }
  // Zunehmen
  if (r > corr.hi) return { state: 'warn', icon: '!', label: 'schneller als der Zielbereich' };
  if (r < 0) return { state: 'warn', icon: '!', label: 'Gewicht sinkt statt zu steigen' };
  return { state: 'info', icon: 'i', label: 'langsamer als der Zielbereich' };
}

/** Bauchumfang: letzter Wert und Veränderung gegenüber einem Wert mind. 14 Tage davor (bis ~5 Wochen). */
export function waistChange(entries) {
  const w = entries.filter((e) => Number(e.waist) > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (!w.length) return null;
  const last = w[w.length - 1];
  const lastDay = toDay(last.date);
  let ref = null;
  for (let i = w.length - 2; i >= 0; i--) {
    const diff = lastDay - toDay(w[i].date);
    if (diff >= 14) {
      ref = w[i];
      if (diff >= 28) break;
    }
  }
  return { last, ref, delta: ref ? Number(last.waist) - Number(ref.waist) : null };
}
