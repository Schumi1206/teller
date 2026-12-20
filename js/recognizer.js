// On-Device-Erkennung von Gerichten mit CLIP (Zero-Shot) über ONNX Runtime Web.
//
// Ablauf:
//  1. Foto -> 224×224, CLIP-Normalisierung -> Vision-Encoder -> 512-d Bild-Embedding
//  2. Kosinus-Ähnlichkeit mit vorab berechneten Text-Embeddings aller
//     erkennbaren Gerichte (data/clip-labels.json + data/clip-text.bin)
//  3. Zusätzlich: Ähnlichkeit zu eigenen, früher bestätigten Fotos ("lernt mit").
//
// Alles läuft lokal im Browser. Das Modell wird einmalig geladen und vom
// Service Worker im Cache gehalten; danach funktioniert die Erkennung offline.

const ORT_URL = new URL('./vendor/ort/ort.wasm.min.mjs', import.meta.url).href;
const ORT_DIR = new URL('./vendor/ort/', import.meta.url).href;

// Reihenfolge: lokale Kopie zuerst, sonst Hugging Face (nur beim ersten Laden nötig).
export const MODEL_INFO = {
  name: 'CLIP ViT-B/16 (OpenAI, MIT-Lizenz), int8-quantisiert',
  urls: [
    new URL('../models/clip-vision.onnx', import.meta.url).href,
    'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model_quantized.onnx',
  ],
  size: 224,
  mean: [0.48145466, 0.4578275, 0.40821073],
  std: [0.26862954, 0.26130258, 0.27577711],
  logitScale: 100,
};

const MODEL_CACHE = 'teller-model-v1';

let ort = null;
let session = null;
let labels = null; // [{ ids: [foodId...], label }]
let textEmb = null; // Float32Array N*D
let dim = 512;
let loading = null;

export function isReady() {
  return !!session && !!textEmb;
}

export async function modelCached() {
  try {
    const c = await caches.open(MODEL_CACHE);
    for (const u of MODEL_INFO.urls) if (await c.match(u)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

async function fetchWithProgress(url, onProgress) {
  // Erst Cache, dann Netz; Ergebnis wird im Cache abgelegt.
  let cache = null;
  try {
    cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(url);
    if (hit) {
      onProgress?.(1, 'aus Cache');
      return new Uint8Array(await hit.arrayBuffer());
    }
  } catch {
    cache = null;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} für ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(total ? got / total : 0, `${(got / 1e6).toFixed(0)} MB`);
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  if (buf.length < 1e6) throw new Error(`Datei zu klein (${buf.length} B) – kein Modell unter ${url}`);
  if (cache) {
    try {
      await cache.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
    } catch (e) {
      console.warn('Modell konnte nicht gecacht werden', e);
    }
  }
  return buf;
}

async function loadLabels() {
  const [lj, bin] = await Promise.all([
    fetch(new URL('../data/clip-labels.json', import.meta.url)).then((r) => {
      if (!r.ok) throw new Error('clip-labels.json fehlt');
      return r.json();
    }),
    fetch(new URL('../data/clip-text.bin', import.meta.url)).then((r) => {
      if (!r.ok) throw new Error('clip-text.bin fehlt');
      return r.arrayBuffer();
    }),
  ]);
  labels = lj.labels;
  dim = lj.dim;
  textEmb = new Float32Array(bin);
  if (textEmb.length !== labels.length * dim) throw new Error('Embedding-Datei passt nicht zu den Labels');
  if (lj.model && !MODEL_INFO.urls.some((u) => u.includes(lj.model))) {
    console.warn('Text-Embeddings wurden mit anderem Modell erzeugt:', lj.model);
  }
}

/** Lädt Laufzeit, Labels und Modell. onProgress(anteil 0..1, text) */
export function load(onProgress) {
  if (session && textEmb) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    onProgress?.(0, 'Laufzeit laden');
    ort = await import(ORT_URL);
    ort.env.wasm.wasmPaths = ORT_DIR;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    await loadLabels();
    let lastErr = null;
    let bytes = null;
    for (const url of MODEL_INFO.urls) {
      try {
        bytes = await fetchWithProgress(url, onProgress);
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!bytes) throw lastErr || new Error('Modell nicht gefunden');
    onProgress?.(1, 'Modell initialisieren');
    session = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

// ---------- Bildvorverarbeitung (wie CLIPImageProcessor) ----------
// Kürzere Seite auf 224 skalieren, mittig 224×224 zuschneiden, auf [0,1], dann normalisieren.
function preprocess(bitmap) {
  const S = MODEL_INFO.size;
  const w = bitmap.width;
  const h = bitmap.height;
  const scale = S / Math.min(w, h);
  const sw = S / scale;
  const sx = (w - sw) / 2;
  const sy = (h - sw) / 2;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(S, S) : Object.assign(document.createElement('canvas'), { width: S, height: S });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, sw, sw, 0, 0, S, S);
  const { data } = ctx.getImageData(0, 0, S, S);
  const out = new Float32Array(3 * S * S);
  const [m0, m1, m2] = MODEL_INFO.mean;
  const [s0, s1, s2] = MODEL_INFO.std;
  const plane = S * S;
  for (let i = 0, p = 0; p < plane; i += 4, p++) {
    out[p] = (data[i] / 255 - m0) / s0;
    out[plane + p] = (data[i + 1] / 255 - m1) / s1;
    out[2 * plane + p] = (data[i + 2] / 255 - m2) / s2;
  }
  return out;
}

function l2normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) o[i] = v[i] / s;
  return o;
}

export async function embedImage(bitmap) {
  if (!session) throw new Error('Modell nicht geladen');
  const S = MODEL_INFO.size;
  const input = new ort.Tensor('float32', preprocess(bitmap), [1, 3, S, S]);
  const feeds = { [session.inputNames[0]]: input };
  const out = await session.run(feeds);
  const name = session.outputNames.includes('image_embeds') ? 'image_embeds' : session.outputNames[0];
  return l2normalize(out[name].data);
}

/**
 * Klassifiziert ein Bild.
 * @param bitmap ImageBitmap
 * @param history [{ embedding: Float32Array, items:[{foodId, amount}], date, id }]
 * @returns { embedding, candidates:[{ids, label, prob}], similar:[{meal, sim}] , ms }
 */
export async function classify(bitmap, history = [], topK = 8) {
  const t0 = performance.now();
  const emb = await embedImage(bitmap);
  const n = labels.length;
  const logits = new Float32Array(n);
  let max = -Infinity;
  for (let j = 0; j < n; j++) {
    let s = 0;
    const off = j * dim;
    for (let i = 0; i < dim; i++) s += emb[i] * textEmb[off + i];
    const l = s * MODEL_INFO.logitScale;
    logits[j] = l;
    if (l > max) max = l;
  }
  let sum = 0;
  const probs = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    probs[j] = Math.exp(logits[j] - max);
    sum += probs[j];
  }
  const order = Array.from({ length: n }, (_, j) => j).sort((a, b) => probs[b] - probs[a]);
  const candidates = order.slice(0, topK).map((j) => ({ ids: labels[j].ids, label: labels[j].label, prob: probs[j] / sum }));

  // Eigene frühere Fotos: Kosinus-Ähnlichkeit der Bild-Embeddings.
  const similar = [];
  for (const m of history) {
    if (!(m.embedding instanceof Float32Array) || m.embedding.length !== emb.length) continue;
    let s = 0;
    for (let i = 0; i < emb.length; i++) s += emb[i] * m.embedding[i];
    // Schwelle 0,80: auf Food-101-Testfotos (CLIP B/16) ca. 33 % Treffer bei gleichem Gericht,
    // ca. 0,3 % Fehlalarm bei verschiedenen Gerichten. Eigene Fotos (gleicher Teller,
    // gleiche Küche) sind meist ähnlicher.
    if (s >= 0.8) similar.push({ meal: m, sim: s });
  }
  similar.sort((a, b) => b.sim - a.sim);
  // pro Gericht-Kombination nur den ähnlichsten Eintrag zeigen
  const seen = new Set();
  const uniq = [];
  for (const x of similar) {
    const key = x.meal.items.map((i) => i.foodId).sort().join('+');
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(x);
    if (uniq.length === 3) break;
  }
  return { embedding: emb, candidates, similar: uniq, ms: Math.round(performance.now() - t0) };
}
