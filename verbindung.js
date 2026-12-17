// Verbindung zum Google-Skript, gemeinsam für App und Büro-Seite.
import firma from './firma.js';

/** Kein Netz oder Google gerade nicht erreichbar. Später noch einmal versuchen. */
export class Offline extends Error {}

export async function senden(nutzlast) {
  if (window.STEMPEL_SERVER) { // Testumgebung
    try {
      return await window.STEMPEL_SERVER(nutzlast);
    } catch {
      throw new Offline();
    }
  }
  const abbruch = new AbortController();
  const zeitlimit = setTimeout(() => abbruch.abort(), 45000);
  let antwort;
  try {
    // text/plain: Bei JSON würde der Browser erst nachfragen, und darauf antwortet Google nicht.
    antwort = await fetch(firma.skriptUrl, {
      method: 'POST',
      body: JSON.stringify(nutzlast),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      signal: abbruch.signal,
    });
  } catch {
    throw new Offline();
  } finally {
    clearTimeout(zeitlimit);
  }
  if (antwort.status >= 500 || antwort.status === 429) throw new Offline();
  try {
    return await antwort.json();
  } catch {
    // Meist eine Google-Anmeldeseite, weil die Bereitstellung nicht für alle offen ist.
    return { ok: false, fehler: 'Das Google-Skript ist nicht richtig erreichbar.' };
  }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
