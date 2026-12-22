// Lebensmittel-Datenbank: Laden, Suche (mit AT/DE/CH-Synonymen), eigene Einträge.
import { customFoods } from './store.js';

let foods = [];
let byId = new Map();
let meta = null;

// Regionale Begriffe -> Schweizer Begriffe der Datenbank (und umgekehrt).
const SYNONYM_GROUPS = [
  ['poulet', 'hähnchen', 'haehnchen', 'hühnchen', 'hendl', 'henderl', 'chicken', 'hühnerbrust', 'hühnerfleisch'],
  ['rahm', 'sahne', 'obers', 'schlagobers', 'schlagsahne'],
  ['sauerrahm', 'saure sahne', 'sauerrahm', 'schmand'],
  ['thon', 'thunfisch', 'tuna'],
  ['zucchetti', 'zucchini'],
  ['kartoffelstock', 'kartoffelpüree', 'kartoffelpueree', 'erdäpfelpüree', 'püree', 'kartoffelbrei'],
  ['kartoffel', 'erdapfel', 'erdäpfel', 'kartoffeln'],
  ['tomate', 'paradeiser', 'tomaten'],
  ['quark', 'topfen'],
  ['gehacktes', 'hackfleisch', 'faschiertes', 'hack'],
  ['hackplätzli', 'frikadelle', 'fleischlaberl', 'laibchen', 'bulette', 'burger patty'],
  ['plätzli', 'schnitzel'],
  ['glace', 'eis', 'speiseeis', 'eiscreme'],
  ['rahmglace', 'sahneeis', 'milcheis'],
  ['guetzli', 'kekse', 'keks', 'plätzchen', 'kekserl'],
  ['gipfeli', 'croissant', 'kipferl', 'hörnchen'],
  ['weggli', 'brötchen', 'semmel', 'semmeli', 'schrippe', 'weckerl', 'bürli'],
  ['rüebli', 'karotte', 'möhre', 'karotten', 'möhren'],
  ['peperoni', 'paprika'],
  ['baumnuss', 'walnuss'],
  ['crevetten', 'garnelen', 'shrimps', 'krabben'],
  ['nüsslisalat', 'feldsalat', 'vogerlsalat', 'rapunzel'],
  ['blumenkohl', 'karfiol'],
  ['bohne, grün', 'fisolen', 'grüne bohnen'],
  ['aprikose', 'marille'],
  ['zwetschge', 'zwetschke', 'pflaume'],
  ['rande', 'rote bete', 'rote rübe', 'rote beete'],
  ['kabis', 'weisskohl', 'weißkraut', 'kraut'],
  ['rotkohl', 'blaukraut', 'rotkraut'],
  ['wirz', 'wirsing', 'kohl'],
  ['lauch', 'porree'],
  ['kefe', 'zuckerschote', 'zuckererbse'],
  ['wähe', 'blechkuchen', 'kuchen'],
  ['voressen', 'ragout', 'gulasch'],
  ['siedfleisch', 'tafelspitz', 'suppenfleisch', 'rindfleisch gekocht'],
  ['frites', 'pommes', 'pommes frites', 'fritten'],
  ['fotzelschnitte', 'arme ritter', 'pofesen'],
  ['omeletten', 'pfannkuchen', 'palatschinken', 'eierkuchen'],
  ['eieromeletten', 'omelett', 'omelette'],
  ['wienerli', 'wiener würstchen', 'frankfurter', 'würstel', 'wiener'],
  ['cervelat', 'cervelatwurst', 'knackwurst'],
  ['fleischkäse', 'leberkäse', 'leberkäs'],
  ['konfitüre', 'marmelade'],
  ['müesli', 'müsli'],
  ['bouillon', 'brühe', 'suppe', 'klare suppe'],
  ['teigwaren', 'nudeln', 'pasta', 'spaghetti', 'penne', 'makkaroni'],
  ['reis poliert', 'weißer reis', 'weisser reis'],
  ['reis unpoliert', 'vollkornreis', 'naturreis'],
  ['rösti', 'kartoffelpuffer', 'reibekuchen', 'erdäpfelpuffer'],
  ['halbhartkäse', 'gouda', 'edamer', 'bergkäse'],
  ['zucker, weiss', 'zucker', 'kristallzucker'],
  ['birchermüesli', 'overnight oats', 'bircher'],
  ['haferbrei', 'porridge', 'haferschleim', 'oatmeal'],
  ['griessbrei', 'grießbrei', 'griesskoch', 'grießkoch'],
  ['vollmilch', 'milch'],
  ['ruchbrot', 'mischbrot', 'graubrot'],
  ['laugenbrötli', 'laugenbrötchen', 'laugenstange', 'brezel'],
  ['chips', 'kartoffelchips'],
  ['kaffeerahm', 'kaffeesahne', 'kaffeeobers'],
  ['frischkäse', 'philadelphia'],
  ['hüttenkäse', 'cottage cheese', 'körniger frischkäse'],
  ['eisbergsalat', 'eissalat'],
  ['kopfsalat', 'häuptelsalat', 'grüner salat'],
  ['mais', 'kukuruz'],
  ['johannisbeere', 'ribisel'],
  ['heidelbeere', 'blaubeere', 'schwarzbeere'],
  ['preiselbeere', 'cranberry'],
  ['kebab', 'döner', 'doner', 'dönerkebab'],
  ['flammenkuchen', 'flammkuchen'],
  ['hühnerei', 'ei', 'eier'],
];

function norm(s) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Umlaute -> Basisbuchstabe
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9%,.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const synIndex = new Map(); // normalisierter Begriff -> Set normalisierter Alternativen
for (const group of SYNONYM_GROUPS) {
  const g = group.map(norm);
  for (const term of g) {
    if (!synIndex.has(term)) synIndex.set(term, new Set());
    for (const o of g) synIndex.get(term).add(o);
  }
}

function buildHaystack(f) {
  return norm([f.n, f.syn || '', f.en || '', f.c || ''].join(' | '));
}

export async function loadFoods() {
  const res = await fetch('data/foods.json');
  const data = await res.json();
  meta = data.meta;
  const custom = await customFoods.all().catch(() => []);
  foods = [...data.foods, ...custom.map((c) => ({ ...c, src: c.src === 'OFF' ? 'OFF' : 'EIGEN' }))];
  byId = new Map(foods.map((f) => [f.id, f]));
  for (const f of foods) {
    f._h = buildHaystack(f);
    f._n = norm(f.n);
  }
  return foods;
}

export function addCustomToIndex(f) {
  const e = { ...f, src: f.src === 'OFF' ? 'OFF' : 'EIGEN' };
  e._h = buildHaystack(e);
  e._n = norm(e.n);
  const idx = foods.findIndex((x) => x.id === e.id);
  if (idx >= 0) foods[idx] = e;
  else foods.push(e);
  byId.set(e.id, e);
}

export function removeCustomFromIndex(id) {
  foods = foods.filter((f) => f.id !== id);
  byId.delete(id);
}

export function getFood(id) {
  return byId.get(id);
}

export function foodsMeta() {
  return meta;
}

export function allFoods() {
  return foods;
}

/** Suche: jedes Wort (oder eines seiner Synonyme) muss vorkommen. */
export function searchFoods(query, limit = 40) {
  const q = norm(query);
  if (!q) return [];
  // Mehrwort-Synonyme zuerst als Ganzes prüfen
  const groups = [];
  let rest = q;
  for (const [term, alts] of synIndex) {
    if (term.includes(' ') && rest.includes(term)) {
      groups.push([...alts]);
      rest = rest.replace(term, ' ');
    }
  }
  for (const w of rest.split(' ').filter(Boolean)) {
    const alts = new Set([w]);
    for (const [term, s] of synIndex) {
      if (term === w || (w.length >= 4 && term.startsWith(w))) s.forEach((x) => alts.add(x));
    }
    groups.push([...alts]);
  }
  const scored = [];
  for (const f of foods) {
    let score = 0;
    let ok = true;
    for (const alts of groups) {
      let best = 0;
      for (const a of alts) {
        const i = f._h.indexOf(a);
        if (i < 0) continue;
        let s = 1;
        if (f._n.startsWith(a)) s = 4;
        else if (f._n.includes(a)) s = 2.5;
        // ganzes Wort (z. B. "Rahm" statt "Rahmkaramellen") bevorzugen
        const j = f._n.indexOf(a);
        if (j >= 0 && /[^a-z0-9]|^$/.test(f._n.charAt(j + a.length) || '') && (j === 0 || /[^a-z0-9]/.test(f._n.charAt(j - 1)))) s += 1.5;
        if (a === alts[0]) s += 0.5; // Originalwort leicht bevorzugen
        best = Math.max(best, s);
      }
      if (!best) {
        ok = false;
        break;
      }
      score += best;
    }
    if (!ok) continue;
    if (f.src === 'EIGEN') score += 1.5;
    if (f.src === 'OFF') score += 1;
    if (f.src === 'REZ') score += 0.5;
    if (/zubereitet|gekocht|gebraten|gebacken|gedämpft/.test(f.n)) score += 0.3;
    if (/, roh|trocken|ungebacken/.test(f.n)) score -= 0.3;
    score -= f.n.length / 400; // kürzere Namen leicht bevorzugen
    scored.push([score, f]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map((x) => x[1]);
}

/** Varianten mit gleichem Grundnamen (z. B. Kuchen mit Blätterteig/Kuchenteig). */
export function variantsOf(food) {
  const base = food.n.split(/[,(]/)[0].trim();
  if (base.length < 3) return [];
  return foods.filter((f) => f.id !== food.id && f.n.split(/[,(]/)[0].trim() === base).slice(0, 12);
}

export function per100Of(food) {
  const o = {};
  for (const k of ['k', 'pr', 'f', 'sf', 'ch', 'su', 'fi', 'sa', 'wa', 'mg', 'zn', 'vd', 'ca', 'fe', 'io', 'b12', 'fo']) o[k] = food[k] ?? null;
  return o;
}

export function sourceLabel(food) {
  if (food.src === 'REZ') return 'Rezept-Schätzung aus Datenbank-Zutaten';
  if (food.src === 'EIGEN') return 'Eigenes Lebensmittel';
  if (food.src === 'OFF') return 'Open Food Facts (Packungsangaben, ODbL)';
  return 'Schweizer Nährwertdatenbank';
}
