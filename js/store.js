// Lokale Datenhaltung: IndexedDB (Mahlzeiten inkl. Foto, eigene Lebensmittel),
// localStorage (Profil). Es verlässt nichts das Gerät.
import { DEFAULT_PROFILE } from './nutrition.js';

const DB_NAME = 'teller';
const DB_VERSION = 2; // v2: Körperwerte (Gewicht, Bauchumfang)
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meals')) {
        const s = db.createObjectStore('meals', { keyPath: 'id' });
        s.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains('customFoods')) {
        db.createObjectStore('customFoods', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('body')) {
        db.createObjectStore('body', { keyPath: 'date' }); // ein Eintrag pro Tag
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Ein anderer Tab mit neuerer Version will upgraden -> Verbindung freigeben.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB-Upgrade wartet: bitte andere Teller-Tabs schließen.');
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let result;
        Promise.resolve(fn(s)).then((r) => (result = r));
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function localDate(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

// ---------- Mahlzeiten ----------
export const meals = {
  async put(meal) {
    return tx('meals', 'readwrite', (s) => reqP(s.put(meal)));
  },
  async get(id) {
    return tx('meals', 'readonly', (s) => reqP(s.get(id)));
  },
  async delete(id) {
    return tx('meals', 'readwrite', (s) => reqP(s.delete(id)));
  },
  async byDate(date) {
    const list = await tx('meals', 'readonly', (s) => reqP(s.index('date').getAll(date)));
    return list.sort((a, b) => a.ts.localeCompare(b.ts));
  },
  async range(fromDate, toDate) {
    return tx('meals', 'readonly', (s) => reqP(s.index('date').getAll(IDBKeyRange.bound(fromDate, toDate))));
  },
  async all() {
    return tx('meals', 'readonly', (s) => reqP(s.getAll()));
  },
  async clear() {
    return tx('meals', 'readwrite', (s) => reqP(s.clear()));
  },
};

// ---------- eigene Lebensmittel ----------
export const customFoods = {
  async all() {
    return tx('customFoods', 'readonly', (s) => reqP(s.getAll()));
  },
  async put(f) {
    return tx('customFoods', 'readwrite', (s) => reqP(s.put(f)));
  },
  async delete(id) {
    return tx('customFoods', 'readwrite', (s) => reqP(s.delete(id)));
  },
};

// ---------- Körperwerte (Gewicht, Bauchumfang) ----------
export const body = {
  async all() {
    const list = await tx('body', 'readonly', (s) => reqP(s.getAll()));
    return list.sort((a, b) => a.date.localeCompare(b.date));
  },
  async get(date) {
    return tx('body', 'readonly', (s) => reqP(s.get(date)));
  },
  async put(e) {
    return tx('body', 'readwrite', (s) => reqP(s.put(e)));
  },
  async delete(date) {
    return tx('body', 'readwrite', (s) => reqP(s.delete(date)));
  },
};

// ---------- Favoriten (Lebensmittel-IDs) ----------
const FAV_KEY = 'teller.favs';
export function loadFavs() {
  try {
    return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]'));
  } catch {
    return new Set();
  }
}
export function saveFavs(set) {
  localStorage.setItem(FAV_KEY, JSON.stringify([...set]));
}

// ---------- Profil ----------
const PROFILE_KEY = 'teller.profile';
export function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return null;
    return { ...DEFAULT_PROFILE, ...JSON.parse(raw) };
  } catch {
    return null;
  }
}
export function saveProfile(p) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
}

// ---------- Backup ----------
function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function exportAll() {
  const all = await meals.all();
  const out = [];
  for (const m of all) {
    const copy = { ...m };
    if (m.photo instanceof Blob) copy.photo = await blobToDataURL(m.photo);
    if (m.embedding instanceof Float32Array) copy.embedding = Array.from(m.embedding);
    out.push(copy);
  }
  return {
    app: 'teller',
    version: 1,
    exported: new Date().toISOString(),
    profile: loadProfile(),
    customFoods: await customFoods.all(),
    body: await body.all(),
    favs: [...loadFavs()],
    supps: JSON.parse(localStorage.getItem('teller.supps') || '[]'),
    meals: out,
  };
}

export async function importAll(data) {
  if (!data || data.app !== 'teller') throw new Error('Keine gültige Teller-Sicherung');
  if (data.profile) saveProfile(data.profile);
  for (const f of data.customFoods || []) await customFoods.put(f);
  for (const e of data.body || []) if (e?.date) await body.put(e);
  if (Array.isArray(data.favs)) saveFavs(new Set([...loadFavs(), ...data.favs]));
  if (Array.isArray(data.supps) && data.supps.length) localStorage.setItem('teller.supps', JSON.stringify(data.supps));
  let n = 0;
  for (const m of data.meals || []) {
    const copy = { ...m };
    if (typeof m.photo === 'string' && m.photo.startsWith('data:')) {
      copy.photo = await (await fetch(m.photo)).blob();
    }
    if (Array.isArray(m.embedding)) copy.embedding = new Float32Array(m.embedding);
    await meals.put(copy);
    n++;
  }
  return n;
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    /* ignore */
  }
  return false;
}
