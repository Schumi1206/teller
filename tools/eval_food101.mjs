// Misst, wie oft die Erkennung auf echten Fotos ein passendes Gericht vorschlägt.
// Testbilder: Food-101 (Bossard et al. 2014), Unterordner je Klasse: <dir>/<klasse>/*.jpg
// Aufruf: node tools/eval_food101.mjs <bildordner>
// Es werden nur Klassen bewertet, für die es in der Datenbank ein passendes Gericht gibt.
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-node');
const sharp = require('sharp');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imgDir = process.argv[2];
const PER_CLASS = Number(process.env.PER_CLASS || 40);

// Food-101-Klasse -> Regex auf passende Labels (was ein Mensch als "richtig" gelten lassen würde)
const ACCEPT = {
  apple_pie: /^Apple pie$/i,
  carrot_cake: /Cake with carrots/i,
  chocolate_cake: /Chocolate ring cake|Black forest cake/i,
  chocolate_mousse: /Pudding, chocolate|Chocolate sauce/i,
  fried_rice: /Nasi Goreng/i,
  pad_thai: /Bami Goreng/i,
  hamburger: /hamburger|cheeseburger|burger with french fries/i,
  hot_dog: /Hot Dog/i,
  lasagna: /lasagne/i,
  pancakes: /pancake|omelette/i,
  pizza: /pizza/i,
  pork_chop: /Pork, chop|Pork, filet|cutlet|schnitzel/i,
  prime_rib: /Beef, shoulder.*roast|Beef, entr|Beef, Filet|steak/i,
  steak: /steak|Beef, entr|Beef, Filet/i,
  risotto: /risotto/i,
  beet_salad: /Beetroot/i,
  caesar_salad: /lettuce|green salad/i,
  greek_salad: /green salad|Tomato|Cucumber|Feta|cheese in brine/i,
  chicken_wings: /Chicken, (leg|whole)/i,
  guacamole: /Avocado/i,
  hummus: /Chickpea/i,
  miso_soup: /Bouillon|soup/i,
  beignets: /Berliner/i,
  fish_and_chips: /Fish fingers|French fries/i,
};

const lj = JSON.parse(await readFile(path.join(root, 'data/clip-labels.json'), 'utf8'));
const text = new Float32Array((await readFile(path.join(root, 'data/clip-text.bin'))).buffer.slice(0));
const D = lj.dim;
const session = await ort.InferenceSession.create(path.join(root, 'models/clip-vision.onnx'));
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

async function embed(file) {
  const { data } = await sharp(file).rotate().resize(224, 224, { fit: 'cover', kernel: 'cubic' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const plane = 224 * 224;
  const x = new Float32Array(3 * plane);
  for (let p = 0, i = 0; p < plane; p++, i += 3) {
    for (let c = 0; c < 3; c++) x[c * plane + p] = (data[i + c] / 255 - MEAN[c]) / STD[c];
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 224, 224]) });
  const e = out.image_embeds.data;
  let s = 0;
  for (const v of e) s += v * v;
  s = Math.sqrt(s);
  return Float32Array.from(e, (v) => v / s);
}

function rank(e) {
  const n = lj.labels.length;
  const scores = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let d = 0; d < D; d++) s += e[d] * text[j * D + d];
    scores[j] = s;
  }
  return Array.from({ length: n }, (_, j) => j).sort((a, b) => scores[b] - scores[a]);
}

const rows = [];
let t1 = 0, t5 = 0, total = 0;
const t0 = Date.now();
for (const cls of Object.keys(ACCEPT).sort()) {
  let files;
  try {
    files = (await readdir(path.join(imgDir, cls))).filter((f) => f.endsWith('.jpg')).slice(0, PER_CLASS);
  } catch {
    continue;
  }
  let c1 = 0, c5 = 0;
  const wrong = new Map();
  for (const f of files) {
    const order = rank(await embed(path.join(imgDir, cls, f)));
    const top = order.slice(0, 5).map((j) => lj.labels[j].label);
    if (ACCEPT[cls].test(top[0])) c1++;
    else wrong.set(top[0], (wrong.get(top[0]) || 0) + 1);
    if (top.some((l) => ACCEPT[cls].test(l))) c5++;
  }
  t1 += c1; t5 += c5; total += files.length;
  const worst = [...wrong.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([l, n]) => `${l} (${n})`).join(', ');
  rows.push(`${cls.padEnd(17)} top1 ${String(Math.round((100 * c1) / files.length)).padStart(3)} %  top5 ${String(Math.round((100 * c5) / files.length)).padStart(3)} %   häufigster Fehler: ${worst}`);
}
console.log(rows.join('\n'));
console.log(`\nGESAMT (${total} Bilder, ${rows.length} Klassen): top1 ${((100 * t1) / total).toFixed(1)} %, top5 ${((100 * t5) / total).toFixed(1)} %  (${((Date.now() - t0) / total).toFixed(0)} ms/Bild in Node)`);
