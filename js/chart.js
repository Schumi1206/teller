// Gewichtsdiagramm als SVG: Tageswerte (Punkte), 7-Tage-Schnitt (Linie), Zielkorridor (Keil).
// Gestaltung nach den Dataviz-Regeln der App: dünne Marken, Haarlinien-Raster, Referenz gestrichelt
// in Sekundärfarbe, Werte-Text nie in Datenfarbe, Tooltip mit Fadenkreuz (Maus, Touch, Tastatur).

const DAY = 86400000;
const toDay = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY);
const dayLabel = (d, opts = { day: 'numeric', month: 'short' }) =>
  new Date(d * DAY).toLocaleDateString('de-AT', { ...opts, timeZone: 'UTC' });
const kg = (v) => v.toLocaleString('de-AT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function niceStep(range) {
  const raw = range / 4;
  for (const s of [0.2, 0.5, 1, 2, 5, 10]) if (s >= raw) return s;
  return 20;
}

/**
 * @param {HTMLElement} host  Container (wird befüllt)
 * @param {object} o
 *   points: [{date, weight}] aufsteigend; avg: [{date, avg}]; today: ISO
 *   corridor: {from: ISO, start: kg, loKgWeek, hiKgWeek} | null
 */
export function drawWeightChart(host, o) {
  const W = Math.max(280, Math.round(host.clientWidth || 340));
  const H = 190;
  const m = { l: 40, r: 44, t: 10, b: 26 };
  const end = toDay(o.today);
  const first = o.points.length ? toDay(o.points[0].date) : end;
  const start = Math.min(end - 13, Math.max(first, end - 55));
  const inRange = (d) => d >= start && d <= end;
  const pts = o.points.map((p) => ({ d: toDay(p.date), v: Number(p.weight) })).filter((p) => inRange(p.d));
  const avg = o.avg.map((p) => ({ d: toDay(p.date), v: p.avg })).filter((p) => inRange(p.d));

  let cor = null;
  if (o.corridor) {
    const c0 = Math.max(start, toDay(o.corridor.from));
    const wk = (d) => (d - toDay(o.corridor.from)) / 7;
    cor = {
      d0: c0,
      d1: end,
      lo: (d) => o.corridor.start + o.corridor.loKgWeek * wk(d),
      hi: (d) => o.corridor.start + o.corridor.hiKgWeek * wk(d),
    };
  }

  const vals = [...pts.map((p) => p.v), ...avg.map((p) => p.v)];
  if (cor) vals.push(cor.lo(cor.d0), cor.hi(cor.d0), cor.lo(cor.d1), cor.hi(cor.d1));
  let yMin = Math.min(...vals) - 0.3;
  let yMax = Math.max(...vals) + 0.3;
  if (yMax - yMin < 2) {
    const mid = (yMax + yMin) / 2;
    yMin = mid - 1;
    yMax = mid + 1;
  }
  const step = niceStep(yMax - yMin);
  yMin = Math.floor(yMin / step) * step;
  yMax = Math.ceil(yMax / step) * step;

  const x = (d) => m.l + ((d - start) / (end - start)) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - (v - yMin) / (yMax - yMin)) * (H - m.t - m.b);

  const grid = [];
  for (let v = yMin; v <= yMax + 1e-9; v += step) {
    grid.push(`<line class="wc-grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`);
    grid.push(`<text class="wc-tick" x="${m.l - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v.toLocaleString('de-AT', { maximumFractionDigits: 1 })}</text>`);
  }
  const span = end - start;
  const xt = [];
  const nX = 4;
  for (let i = 0; i < nX; i++) {
    const d = Math.round(start + (span * i) / (nX - 1));
    xt.push(`<text class="wc-tick" x="${x(d).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === nX - 1 ? 'end' : 'middle'}">${dayLabel(d)}</text>`);
  }

  let corSVG = '';
  if (cor && cor.d1 > cor.d0) {
    const poly = [
      [x(cor.d0), y(cor.hi(cor.d0))], [x(cor.d1), y(cor.hi(cor.d1))],
      [x(cor.d1), y(cor.lo(cor.d1))], [x(cor.d0), y(cor.lo(cor.d0))],
    ].map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
    corSVG = `<polygon class="wc-band" points="${poly}"/>
      <line class="wc-ref" x1="${x(cor.d0).toFixed(1)}" y1="${y(cor.hi(cor.d0)).toFixed(1)}" x2="${x(cor.d1).toFixed(1)}" y2="${y(cor.hi(cor.d1)).toFixed(1)}"/>
      <line class="wc-ref" x1="${x(cor.d0).toFixed(1)}" y1="${y(cor.lo(cor.d0)).toFixed(1)}" x2="${x(cor.d1).toFixed(1)}" y2="${y(cor.lo(cor.d1)).toFixed(1)}"/>`;
  }

  const line = avg.length > 1 ? `<polyline class="wc-line" points="${avg.map((p) => `${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}"/>` : '';
  const dots = pts.map((p) => `<circle class="wc-dot" cx="${x(p.d).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="4"/>`).join('');
  const lastAvg = avg[avg.length - 1];
  const endLabel = lastAvg
    ? `<circle class="wc-end" cx="${x(lastAvg.d).toFixed(1)}" cy="${y(lastAvg.v).toFixed(1)}" r="4"/>
       <text class="wc-endlabel" x="${(x(lastAvg.d) + 8).toFixed(1)}" y="${(y(lastAvg.v) + 4).toFixed(1)}">${kg(lastAvg.v)}</text>`
    : '';

  const last = pts[pts.length - 1];
  const aria = last
    ? `Gewichtsverlauf seit ${dayLabel(start)}: letzter Wert ${kg(last.v)} kg${lastAvg ? `, 7-Tage-Schnitt ${kg(lastAvg.v)} kg` : ''}. Alle Werte in der Liste darunter.`
    : 'Gewichtsverlauf: noch keine Werte';

  host.innerHTML = `<div class="wc-wrap">
    <svg class="wc" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${aria}">
      ${grid.join('')}${xt.join('')}${corSVG}${line}${dots}${endLabel}
      <line class="wc-cross" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
    </svg>
    <div class="wc-tip" hidden></div>
  </div>`;

  // ---------- Hover / Touch / Tastatur ----------
  const svg = host.querySelector('svg');
  const cross = host.querySelector('.wc-cross');
  const tip = host.querySelector('.wc-tip');
  const days = [...new Set([...pts.map((p) => p.d), ...avg.map((p) => p.d)])].sort((a, b) => a - b);
  if (!days.length) return;
  let cur = days.length - 1;

  function show(i) {
    cur = i;
    const d = days[i];
    const px = x(d);
    cross.setAttribute('x1', px);
    cross.setAttribute('x2', px);
    cross.setAttribute('visibility', 'visible');
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'wc-tip-head';
    head.textContent = dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' });
    tip.append(head);
    const row = (val, label, key) => {
      const r = document.createElement('div');
      r.className = 'wc-tip-row';
      const k = document.createElement('span');
      k.className = `wc-key ${key}`;
      const b = document.createElement('b');
      b.textContent = val;
      const s = document.createElement('span');
      s.textContent = label;
      r.append(k, b, s);
      tip.append(r);
    };
    const p = pts.find((q) => q.d === d);
    const a = avg.find((q) => q.d === d);
    if (p) row(`${kg(p.v)} kg`, 'Tageswert', 'dot');
    if (a) row(`${kg(a.v)} kg`, '7-Tage-Schnitt', 'line');
    if (cor && d >= cor.d0 && d <= cor.d1) {
      const lo = Math.min(cor.lo(d), cor.hi(d));
      const hi = Math.max(cor.lo(d), cor.hi(d));
      row(`${kg(lo)}–${kg(hi)} kg`, 'Zielkorridor', 'band');
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(0, px - tw / 2), W - tw)}px`;
  }
  function hide() {
    cross.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  }
  function nearest(clientX) {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < days.length; i++) if (Math.abs(x(days[i]) - px) < Math.abs(x(days[best]) - px)) best = i;
    return best;
  }
  svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
  svg.addEventListener('pointerdown', (e) => show(nearest(e.clientX)));
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  svg.addEventListener('focus', () => show(cur));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(Math.max(0, cur - 1)); }
    if (e.key === 'ArrowRight') { e.preventDefault(); show(Math.min(days.length - 1, cur + 1)); }
    if (e.key === 'Escape') hide();
  });
}
