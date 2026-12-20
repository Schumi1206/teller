// Berechnet die CLIP-Text-Embeddings für alle erkennbaren Gerichte (einmalig, am PC).
// Voraussetzung: cd tools && npm install   (lädt @huggingface/transformers)
// Aufruf:        node tools/build_embeddings.mjs
// Ergebnis:      data/clip-labels.json, data/clip-text.bin (Float32, N×512, L2-normalisiert)
//
// Das Text-Modell wird nur hier gebraucht. In der App läuft nur der Bild-Encoder.
import { AutoTokenizer, CLIPTextModelWithProjection, env } from '@huggingface/transformers';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const MODEL = process.env.CLIP_MODEL || 'Xenova/clip-vit-base-patch16';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
env.cacheDir = path.join(root, 'tools', '.cache');
// Optional: Modelldateien vorher selbst laden (z. B. per curl) nach tools/.cache/local/<MODEL>/
const localDir = path.join(root, 'tools', '.cache', 'local');
if (existsSync(path.join(localDir, MODEL, 'onnx', 'text_model.onnx'))) {
  env.localModelPath = localDir;
  env.allowRemoteModels = false;
  console.log('Nutze lokale Modelldateien in', localDir);
}

const { labels } = JSON.parse(await readFile(path.join(root, 'tools/clip-prompts.json'), 'utf8'));
console.log(`${labels.length} Labels, Modell ${MODEL}`);

const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
const model = await CLIPTextModelWithProjection.from_pretrained(MODEL, { dtype: 'fp32' });

function normalize(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return v.map((x) => x / s);
}

let dim = 0;
const rows = [];
const B = 64;
const allPrompts = labels.flatMap((l, i) => l.prompts.map((p) => ({ i, p })));
const sums = new Map();
for (let s = 0; s < allPrompts.length; s += B) {
  const batch = allPrompts.slice(s, s + B);
  const inputs = tokenizer(batch.map((b) => b.p), { padding: true, truncation: true });
  const { text_embeds } = await model(inputs);
  dim = text_embeds.dims[1];
  const data = text_embeds.data;
  batch.forEach((b, k) => {
    const v = normalize(Array.from(data.slice(k * dim, (k + 1) * dim)));
    if (!sums.has(b.i)) sums.set(b.i, new Float64Array(dim));
    const acc = sums.get(b.i);
    for (let d = 0; d < dim; d++) acc[d] += v[d];
  });
  process.stdout.write(`\r${Math.min(s + B, allPrompts.length)}/${allPrompts.length}`);
}
console.log();
const out = new Float32Array(labels.length * dim);
labels.forEach((l, i) => {
  const v = normalize(Array.from(sums.get(i)));
  out.set(v, i * dim);
  rows.push({ label: l.label, ids: l.ids });
});

await writeFile(path.join(root, 'data/clip-text.bin'), Buffer.from(out.buffer));
await writeFile(
  path.join(root, 'data/clip-labels.json'),
  JSON.stringify({ model: MODEL, dim, templates: labels[0]?.prompts.length, labels: rows })
);
console.log(`data/clip-text.bin (${(out.byteLength / 1024).toFixed(0)} KB) + data/clip-labels.json geschrieben`);
