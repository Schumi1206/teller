// Barcode-Scanner über die Kamera (EAN-13, EAN-8, UPC-A, UPC-E).
//
// Erkennung: die eingebaute Barcode-Erkennung des Browsers, wo vorhanden (Chrome auf Android),
// sonst ZXing als WebAssembly (iPhone/Safari, Firefox) – liegt in js/vendor und läuft auf dem Gerät.
// Das Kamerabild verlässt das Gerät nicht.
//
// scan() öffnet eine Vollbild-Ansicht und liefert:
//   { code }        – erkannter Barcode (zweimal hintereinander gleich gelesen)
//   { type: true }  – Nutzer will die Nummer lieber eintippen
//   null            – abgebrochen

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const VENDOR = new URL('./vendor/barcode-detector.mjs', import.meta.url).href;
const WASM = new URL('./vendor/zxing_reader.wasm', import.meta.url).href;
const INTERVAL = 150; // ms zwischen zwei Erkennungsversuchen

let detectorP = null;

/** Liefert { detector, native } – einmal erzeugt, danach wiederverwendet. */
export function getDetector() {
  if (!detectorP) {
    detectorP = (async () => {
      if ('BarcodeDetector' in window) {
        try {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const formats = FORMATS.filter((f) => supported.includes(f));
          if (formats.length) return { detector: new window.BarcodeDetector({ formats }), native: true };
        } catch {
          /* eingebaute Erkennung unbrauchbar -> ZXing */
        }
      }
      const m = await import(VENDOR);
      m.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? WASM : prefix + path) } });
      return { detector: new m.BarcodeDetector({ formats: FORMATS }), native: false };
    })().catch((e) => {
      detectorP = null;
      throw e;
    });
  }
  return detectorP;
}

export function cameraSupported() {
  return !!navigator.mediaDevices?.getUserMedia && window.isSecureContext !== false;
}

function digitsOf(results) {
  for (const r of results || []) {
    const code = String(r?.rawValue || '').replace(/\D/g, '');
    if (code.length >= 8 && code.length <= 14) return code;
  }
  return '';
}

/** Barcode in einem Standbild suchen (Foto vom Barcode). */
export async function detectInImage(blob) {
  const { detector } = await getDetector();
  const bmp = await createImageBitmap(blob);
  try {
    // Große Fotos verkleinern: schneller und für Strichcodes meist genauso gut
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return digitsOf(await detector.detect(c));
  } finally {
    bmp.close?.();
  }
}

function cameraError(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Kamerazugriff nicht erlaubt. Erlaube die Kamera für diese Seite in den Browser- bzw. Handy-Einstellungen – oder fotografiere den Barcode.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Keine Kamera gefunden.';
  if (n === 'NotReadableError') return 'Die Kamera wird gerade von einer anderen App verwendet.';
  return `Kamera konnte nicht gestartet werden (${e?.message || n || e}).`;
}

/** Öffnet den Scanner. Siehe Kopfkommentar für das Ergebnis. */
export function scan() {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'scan';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Barcode scannen');
    el.innerHTML = `
      <video playsinline muted autoplay aria-hidden="true"></video>
      <div class="scan-frame" aria-hidden="true"><i></i></div>
      <div class="scan-top"><b>Barcode scannen</b><button type="button" class="scan-x" data-scan="close" aria-label="Schließen">✕</button></div>
      <div class="scan-bottom">
        <p class="scan-msg" aria-live="polite">Kamera wird gestartet…</p>
        <div class="scan-btns">
          <button type="button" data-scan="torch" hidden>💡 Licht</button>
          <button type="button" data-scan="photo">Foto vom Barcode</button>
          <button type="button" data-scan="type">Nummer eintippen</button>
        </div>
        <input type="file" accept="image/*" capture="environment" hidden>
      </div>`;
    document.body.appendChild(el);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const video = el.querySelector('video');
    const msg = el.querySelector('.scan-msg');
    const file = el.querySelector('input[type=file]');
    const torchBtn = el.querySelector('[data-scan="torch"]');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stream = null;
    let timer = 0;
    let done = false;
    let busy = false;
    let last = '';
    let torch = false;
    let detector = null;
    const say = (t) => (msg.textContent = t);

    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      document.removeEventListener('visibilitychange', onHide);
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prevOverflow;
      el.remove();
      resolve(result);
    }
    function found(code) {
      navigator.vibrate?.(60);
      finish({ code });
    }
    const onHide = () => document.hidden && finish(null);
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        finish(null);
      }
    };
    document.addEventListener('visibilitychange', onHide);
    document.addEventListener('keydown', onKey, true);

    el.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-scan]');
      if (!b) return;
      const a = b.dataset.scan;
      if (a === 'close') return finish(null);
      if (a === 'type') return finish({ type: true });
      if (a === 'photo') return file.click();
      if (a === 'torch') {
        const track = stream?.getVideoTracks()[0];
        try {
          torch = !torch;
          await track.applyConstraints({ advanced: [{ torch }] });
          b.setAttribute('aria-pressed', String(torch));
        } catch {
          torch = false;
          b.hidden = true;
        }
      }
    });

    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      say('Suche Barcode im Foto…');
      try {
        const code = await detectInImage(f);
        if (code) return found(code);
        say('Im Foto kein Barcode erkannt. Näher ran, gerade halten, scharf und ohne Spiegelung fotografieren.');
      } catch (e) {
        console.error(e);
        say(`Barcode-Erkennung nicht verfügbar (${e?.message || e}).`);
      }
    });

    // Nur den Bereich um den Rahmen auswerten (Mitte, 90 % breit, 50 % hoch – etwas größer als der sichtbare
    // Rahmen, weil das Video je nach Seitenverhältnis beschnitten angezeigt wird): schneller, weniger Fehlgriffe
    async function tick() {
      if (done) return;
      if (!busy && detector && video.readyState >= 2 && video.videoWidth) {
        busy = true;
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const sw = Math.round(vw * 0.9);
          const sh = Math.round(vh * 0.5);
          const scale = Math.min(1, 960 / sw);
          canvas.width = Math.round(sw * scale);
          canvas.height = Math.round(sh * scale);
          ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
          const code = digitsOf(await detector.detect(canvas));
          if (code && code === last) return found(code);
          last = code || last;
        } catch (e) {
          console.warn('Barcode', e);
        } finally {
          busy = false;
        }
      }
      if (!done) timer = setTimeout(tick, INTERVAL);
    }

    (async () => {
      if (!cameraSupported()) {
        say('Live-Kamera wird hier nicht unterstützt. Fotografiere den Barcode oder tippe die Nummer ein.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch (e) {
        if (!done) say(cameraError(e));
        return;
      }
      if (done) return stream.getTracks().forEach((t) => t.stop());
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        /* autoplay startet trotzdem, sobald Daten da sind */
      }
      const track = stream.getVideoTracks()[0];
      try {
        if (track?.getCapabilities?.().torch) torchBtn.hidden = false;
      } catch {
        /* keine Taschenlampe */
      }
      // Kontinuierlicher Autofokus, wo der Browser das anbietet
      try {
        if (track?.getCapabilities?.().focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      } catch {
        /* egal */
      }
      say('Lade Barcode-Erkennung…');
      try {
        ({ detector } = await getDetector());
      } catch (e) {
        console.error(e);
        if (!done) say(`Barcode-Erkennung konnte nicht geladen werden (${e?.message || e}). Tippe die Nummer ein.`);
        return;
      }
      if (done) return;
      say('Barcode in den Rahmen halten – ca. 10–20 cm Abstand.');
      tick();
    })();
  });
}
