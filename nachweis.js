// Leistungsnachweis (CR 12): Speicher auf dem Handy, Fotos verkleinern, Unterschrift mit dem Finger.
// Fotos und Unterschrift liegen in der IndexedDB, nicht im kleinen localStorage. Sie bleiben dort auch nach dem
// Übertragen noch einige Wochen, damit sich ein Nachweis am selben oder nächsten Tag noch bearbeiten lässt.

const DB_NAME = 'stempelzettel-nachweise';
const STORE = 'nachweise';
const AUFHEBEN_TAGE = 45;

let dbVersprechen = null;
function db() {
  if (!dbVersprechen) {
    dbVersprechen = new Promise((ok, fehler) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fehler(r.error);
    });
  }
  return dbVersprechen;
}

async function anfrage(modus, tun) {
  const d = await db();
  return new Promise((ok, fehler) => {
    const t = d.transaction(STORE, modus);
    const r = tun(t.objectStore(STORE));
    t.oncomplete = () => ok(r?.result);
    t.onerror = () => fehler(t.error);
    t.onabort = () => fehler(t.error ?? new Error('Speichern auf dem Handy abgebrochen. Ist der Speicher voll?'));
  });
}

export const lesen = (id) => anfrage('readonly', (s) => s.get(id));
export const alle = () => anfrage('readonly', (s) => s.getAll());
export const schreiben = (n) => anfrage('readwrite', (s) => s.put(n));
export const loeschen = (id) => anfrage('readwrite', (s) => s.delete(id));

/** Übertragene Nachweise nach einigen Wochen vom Handy entfernen. */
export async function aufraeumen(heute) {
  const grenze = new Date(`${heute}T12:00:00`);
  grenze.setDate(grenze.getDate() - AUFHEBEN_TAGE);
  const g = grenze.toISOString().slice(0, 10);
  for (const n of await alle()) if (n.status === 'gespeichert' && n.datum < g) await loeschen(n.id);
}

// ---------------------------------------------------------------- Fotos

function bildLaden(datei) {
  return new Promise((ok, fehler) => {
    const url = URL.createObjectURL(datei);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      ok(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      fehler(new Error('Das Bild lässt sich nicht öffnen.'));
    };
    img.src = url;
  });
}

const alsBlob = (canvas, qualitaet) => new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', qualitaet));
const base64 = (blob) => new Promise((ok) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1]);
  r.readAsDataURL(blob);
});

/** Auf höchstens 1600 px und etwa 300 KB verkleinern. Ergebnis: JPEG als Base64 ohne Präfix. */
export async function verkleinern(datei, maxPx = 1600, zielBytes = 300 * 1024) {
  const bild = await bildLaden(datei);
  let faktor = Math.min(1, maxPx / Math.max(bild.naturalWidth, bild.naturalHeight));
  for (let versuch = 0; versuch < 6; versuch++) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bild.naturalWidth * faktor));
    c.height = Math.max(1, Math.round(bild.naturalHeight * faktor));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bild, 0, 0, c.width, c.height);
    for (const q of [0.82, 0.7, 0.6, 0.5]) {
      const blob = await alsBlob(c, q);
      if (blob.size <= zielBytes) return base64(blob);
    }
    faktor *= 0.75;
  }
  throw new Error('Das Foto ließ sich nicht verkleinern.');
}

// ---------------------------------------------------------------- Unterschrift

/**
 * Macht aus einem <canvas> ein Unterschriftsfeld. Gibt { leer(), loeschen(), png() } zurück.
 * [geaendert] wird nach jedem Strich aufgerufen.
 */
export function unterschriftsfeld(canvas, geaendert, vorher) {
  const g = canvas.getContext('2d');
  let striche = 0;
  let zeichnet = false;
  let letzter = null;
  function groesse() {
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const alt = striche ? canvas.toDataURL() : null;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.lineWidth = 2.4;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#0b1f4d';
    if (alt) bildEinsetzen(alt);
  }
  function bildEinsetzen(src) {
    const img = new Image();
    img.onload = () => {
      const r = canvas.getBoundingClientRect();
      g.drawImage(img, 0, 0, r.width, r.height);
    };
    img.src = src;
  }
  const punkt = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch { /* manche Stifte und Testumgebungen erlauben das nicht */ }
    zeichnet = true;
    letzter = punkt(e);
    g.beginPath();
    g.arc(letzter[0], letzter[1], 1.1, 0, Math.PI * 2);
    g.fillStyle = g.strokeStyle;
    g.fill();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!zeichnet) return;
    e.preventDefault();
    const p = punkt(e);
    g.beginPath();
    g.moveTo(letzter[0], letzter[1]);
    g.lineTo(p[0], p[1]);
    g.stroke();
    letzter = p;
  });
  const ende = () => {
    if (!zeichnet) return;
    zeichnet = false;
    striche++;
    geaendert();
  };
  canvas.addEventListener('pointerup', ende);
  canvas.addEventListener('pointercancel', ende);
  canvas.style.touchAction = 'none';
  groesse();
  if (vorher) {
    bildEinsetzen(`data:image/png;base64,${vorher}`);
    striche = 1;
  }
  return {
    leer: () => striche === 0,
    loeschen() {
      g.clearRect(0, 0, canvas.width, canvas.height);
      striche = 0;
      geaendert();
    },
    png: () => (striche ? canvas.toDataURL('image/png').split(',')[1] : ''),
  };
}
