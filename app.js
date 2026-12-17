// Stempelzettel als Web-App. Jeder Klick wird sofort auf dem Gerät gespeichert und ans Google-Skript
// geschickt. Ohne Netz wartet er und geht von selbst raus, sobald wieder Verbindung da ist.
import firma from './firma.js';
import * as R from './regeln.js';

// ---------------------------------------------------------------- Zustand

const SPEICHER = 'stempelzettel.v1';

/**
 * Dauerhaft auf dem Gerät:
 *  anmeldung: { token, person: { name, personalnummer, buero } } oder null
 *  besitzer:  Name|Personalnummer der Person, der die Tage gehören
 *  tage:      alle bekannten Tage, nach Datum sortiert
 *  warten:    { datum: [Ereignisse fürs Protokoll] }; jeder Schlüssel = Tag noch nicht übertragen
 *  gps:       Standort beim Arbeitsbeginn mitspeichern
 */
let S = Object.assign({ anmeldung: null, besitzer: null, tage: [], warten: {}, gps: true }, lesen());

/** Nur für diese Sitzung. */
const L = {
  ansicht: 'heute', tagDatum: null, wochenVersatz: 0,
  laeuft: false, offline: false, fehler: null,
  live: null, liveFehler: null, liveLaedt: false,
  ortung: false, meldung: null, dialog: null, anmeldeFehler: null, anmelden: false, anmeldeName: null,
};

function lesen() {
  try {
    return JSON.parse(localStorage.getItem(SPEICHER)) || {};
  } catch {
    return {};
  }
}

function sichern() {
  localStorage.setItem(SPEICHER, JSON.stringify(S));
}

const wartend = () => Object.keys(S.warten).length;
const personKennung = (p) => `${p.name}|${p.personalnummer}`;
const tagVon = (datum) => S.tage.find((t) => t.datum === datum) ?? null;
const heute = () => R.datumVon(Date.now());

/** Der offene Tag, auch wenn er von gestern ist, sonst der heutige. */
const aktuellerTag = () => [...S.tage].reverse().find(R.istOffen) ?? tagVon(heute());

const neueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------------------------------------------------------------- Verbindung zum Google-Skript

class Offline extends Error {}

async function senden(nutzlast) {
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

/** Überträgt alle wartenden Tage, einen nach dem anderen. */
async function uebertragen() {
  if (L.laeuft || !S.anmeldung?.token) return;
  L.laeuft = true;
  let nochmal = false;
  try {
    for (const datum of Object.keys(S.warten)) {
      const tag = tagVon(datum);
      if (!tag) {
        delete S.warten[datum];
        continue;
      }
      const ereignisse = S.warten[datum];
      const anzahl = ereignisse.length;
      const version = tag.version;
      let antwort;
      try {
        antwort = await senden({
          aktion: 'speichern',
          token: S.anmeldung.token,
          tag: { ...tag, imBuero: null },
          ereignisse,
          abschluss: R.istOffen(tag) ? null : R.bericht(tag, S.anmeldung.person, firma),
        });
      } catch (e) {
        if (!(e instanceof Offline)) throw e;
        L.offline = true;
        return;
      }
      L.offline = false;
      if (!antwort.ok) {
        if (antwort.abgemeldet) abgemeldet();
        else L.fehler = antwort.fehler || 'Unbekannter Fehler';
        return;
      }
      L.fehler = null;
      // Was während der Übertragung dazukam, bleibt für die nächste Runde stehen.
      const rest = (S.warten[datum] ?? []).slice(anzahl);
      const aktuell = tagVon(datum);
      if (aktuell && aktuell.version === version) {
        aktuell.imBuero = antwort.imBuero ?? null;
        if (rest.length) S.warten[datum] = rest;
        else delete S.warten[datum];
      } else {
        S.warten[datum] = rest;
        nochmal = true;
      }
      sichern();
    }
  } finally {
    L.laeuft = false;
    zeichnen();
  }
  if (nochmal) uebertragen();
}

/** Holt die Tage vom Büro, z. B. nach einem Gerätewechsel. Wartende eigene Änderungen gehen vor. */
async function abgleichen() {
  if (!S.anmeldung?.token) return;
  let antwort;
  try {
    antwort = await senden({ aktion: 'laden', token: S.anmeldung.token });
  } catch (e) {
    if (e instanceof Offline) return;
    throw e;
  }
  if (!antwort.ok) {
    if (antwort.abgemeldet) abgemeldet();
    return;
  }
  S.anmeldung.person = antwort.person;
  for (const tag of antwort.tage) {
    if (S.warten[tag.datum]) continue;
    const lokal = tagVon(tag.datum);
    if (!lokal || lokal.version <= tag.version) {
      S.tage = [...S.tage.filter((t) => t.datum !== tag.datum), tag].sort((a, b) => (a.datum < b.datum ? -1 : 1));
    }
  }
  sichern();
  zeichnen();
}

function abgemeldet() {
  // Die Tage bleiben, damit nach dem neuen Anmelden nichts verloren ist.
  if (S.anmeldung) S.anmeldung.token = null;
  sichern();
  zeichnen();
}

async function anmelden(name, pin) {
  L.anmeldeName = name;
  L.anmelden = true;
  L.anmeldeFehler = null;
  zeichnen(true);
  try {
    const antwort = await senden({ aktion: 'anmelden', name, pin });
    if (!antwort.ok) {
      L.anmeldeFehler = antwort.fehler;
      return;
    }
    const neu = personKennung(antwort.person);
    if (S.besitzer && S.besitzer !== neu) {
      if (wartend()) {
        const alt = S.besitzer.split('|')[0];
        L.anmeldeFehler = `Auf diesem Gerät warten noch Stempel von ${alt}. Bitte zuerst als ${alt} anmelden, damit sie übertragen werden.`;
        senden({ aktion: 'abmelden', token: antwort.token }).catch(() => {});
        return;
      }
      S.tage = [];
      S.warten = {};
    }
    S.anmeldung = { token: antwort.token, person: antwort.person };
    S.besitzer = neu;
    sichern();
    L.ansicht = 'heute';
    navigator.storage?.persist?.();
    await abgleichen();
    uebertragen();
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    L.anmeldeFehler = 'Keine Verbindung. Zum Anmelden wird Internet gebraucht.';
  } finally {
    L.anmelden = false;
    zeichnen(true);
  }
}

async function abmelden() {
  if (wartend() && !confirm('Es sind noch nicht alle Stempel übertragen. Wenn du dich jetzt abmeldest, bleiben sie auf diesem Gerät, bis du dich wieder anmeldest. Trotzdem abmelden?')) return;
  const token = S.anmeldung?.token;
  if (token) senden({ aktion: 'abmelden', token }).catch(() => {});
  S.anmeldung = S.anmeldung ? { token: null, person: S.anmeldung.person } : null;
  if (!wartend()) {
    S.tage = [];
    S.besitzer = null;
  }
  sichern();
  zeichnen(true);
}

async function liveLaden() {
  if (L.liveLaedt || !S.anmeldung?.token) return;
  L.liveLaedt = true;
  zeichnen();
  try {
    const antwort = await senden({ aktion: 'live', token: S.anmeldung.token });
    if (antwort.ok) {
      L.live = antwort;
      L.liveFehler = null;
    } else if (antwort.abgemeldet) {
      abgemeldet();
    } else {
      L.liveFehler = antwort.fehler;
    }
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    L.liveFehler = 'Keine Verbindung.';
  } finally {
    L.liveLaedt = false;
    zeichnen();
  }
}

// ---------------------------------------------------------------- Stempeln

/** Ändert einen Tag, merkt ihn zum Übertragen vor und schickt ihn gleich los. */
function aendern(datum, aenderung, ereignis) {
  const alt = tagVon(datum);
  const neu = aenderung(alt);
  if (!neu) return;
  neu.version = Math.max(Date.now(), (alt?.version ?? 0) + 1);
  neu.imBuero = null;
  S.tage = [...S.tage.filter((t) => t.datum !== datum), neu].sort((a, b) => (a.datum < b.datum ? -1 : 1));
  S.warten[datum] = S.warten[datum] ?? [];
  if (ereignis) S.warten[datum].push({ zeit: Date.now(), text: ereignis });
  sichern();
  zeichnen();
  uebertragen();
}

const jetztGestempelt = () => R.stempel(Date.now());

function tagBeginnen() {
  const datum = heute();
  if (S.tage.some((t) => R.istOffen(t) || t.datum === datum)) return;
  aendern(datum, () => leererTag(datum, jetztGestempelt(), false), 'Arbeit begonnen');
  if (firma.gpsAnbieten && S.gps) standortErgaenzen(datum);
}

const leererTag = (datum, beginn, nachgetragen) => ({
  datum, beginn, ende: null, bemerkung: '', ort: null, korrigiert: false, nachgetragen, eintraege: [],
});

/** Arbeitsbeginn im Nachhinein. Ohne Standort, denn der wäre nicht der vom Arbeitsbeginn. */
function tagNachtragen(datum, beginn) {
  aendern(datum, (alt) => (alt || S.tage.some(R.istOffen) ? null : leererTag(datum, beginn, true)),
    `Arbeitsbeginn nachgetragen: ${R.hm(beginn)} Uhr`);
}

/** Ergänzt die Position nachträglich, damit das Einstempeln nie auf GPS warten muss. */
function standortErgaenzen(datum) {
  if (!navigator.geolocation) return;
  L.ortung = true;
  zeichnen();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      L.ortung = false;
      aendern(datum, (t) => (t && R.istOffen(t) && !t.ort ? {
        ...t, ort: { breite: pos.coords.latitude, laenge: pos.coords.longitude, genauigkeit: pos.coords.accuracy },
      } : null));
    },
    () => {
      L.ortung = false;
      melden('Eingestempelt, aber kein Standort verfügbar.');
    },
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 60000 },
  );
}

/**
 * Startet einen Auftrag oder eine Pause und beendet dabei, was gerade läuft.
 * [seit] ist gesetzt, wenn der Beginn nachgetragen wird.
 */
function eintragStarten(art, kunde = '', taetigkeit = '', seit = null) {
  const offen = [...S.tage].reverse().find(R.istOffen);
  if (!offen) return;
  const name = art === 'pause' ? 'Pause begonnen' : `Auftrag begonnen: ${kunde.trim()}`;
  aendern(offen.datum, (tag) => {
    if (art === 'pause' && R.laufend(tag)?.art === 'pause') return null;
    const jetzt = jetztGestempelt();
    const gestoppt = R.laufendesBeenden(tag, seit ?? jetzt, seit != null);
    const letztesEnde = Math.max(gestoppt.beginn, ...gestoppt.eintraege.map((e) => e.ende ?? 0));
    return {
      ...gestoppt,
      eintraege: [...gestoppt.eintraege, {
        id: neueId(), art, kunde: kunde.trim(), taetigkeit: taetigkeit.trim(),
        beginn: Math.max(seit ?? jetzt, letztesEnde), ende: null, korrigiert: false, nachgetragen: seit != null,
      }],
    };
  }, seit != null ? `${name} (nachgetragen ab ${R.hm(seit)} Uhr)` : name);
}

function eintragStoppen() {
  const offen = [...S.tage].reverse().find(R.istOffen);
  const laeuft = offen && R.laufend(offen);
  if (!laeuft) return;
  aendern(offen.datum, (tag) => R.laufendesBeenden(tag, jetztGestempelt()),
    laeuft.art === 'pause' ? 'Pause beendet' : `Auftrag beendet: ${laeuft.kunde}`);
}

/** [spaeter]: Das Ende wurde von Hand eingetragen statt gestempelt. */
function tagAbschliessen(datum, ende, bemerkung, spaeter) {
  aendern(datum, (tag) => (tag && R.istOffen(tag) ? {
    ...R.laufendesBeenden(tag, ende, spaeter),
    ende, bemerkung: bemerkung.trim(), nachgetragen: tag.nachgetragen || spaeter,
  } : null), `Tag abgeschlossen, Arbeitsende ${R.hm(ende)} Uhr${spaeter ? ' (nachgetragen)' : ''}`);
}

function tagFortsetzen(datum) {
  aendern(datum, (tag) => (tag && !R.istOffen(tag) ? { ...tag, ende: null } : null), 'Tag fortgesetzt');
}

function tagKorrigieren(datum, beginn, ende, bemerkung) {
  aendern(datum, (tag) => ({
    ...tag, beginn, ende, bemerkung: bemerkung.trim(),
    korrigiert: tag.korrigiert || beginn !== tag.beginn || ende !== tag.ende,
  }), `Arbeitstag korrigiert: ${R.hm(beginn)}${ende != null ? ` – ${R.hm(ende)}` : ''} Uhr`);
}

function eintragSichern(datum, eintrag) {
  const sauber = { ...eintrag, kunde: eintrag.kunde.trim(), taetigkeit: eintrag.taetigkeit.trim() };
  aendern(datum, (tag) => {
    const alt = tag.eintraege.find((e) => e.id === sauber.id);
    const geaendert = alt && (alt.beginn !== sauber.beginn || alt.ende !== sauber.ende);
    return {
      ...tag,
      eintraege: [...tag.eintraege.filter((e) => e.id !== sauber.id), {
        ...sauber, korrigiert: sauber.korrigiert || !!geaendert, nachgetragen: sauber.nachgetragen || !alt,
      }].sort((a, b) => a.beginn - b.beginn),
    };
  }, `${tagVon(datum).eintraege.some((e) => e.id === sauber.id) ? 'Eintrag korrigiert' : 'Eintrag nachgetragen'}: `
    + `${sauber.art === 'pause' ? 'Pause' : sauber.kunde} ${R.hm(sauber.beginn)}${sauber.ende != null ? ` – ${R.hm(sauber.ende)}` : ''} Uhr`);
}

function eintragLoeschen(datum, id) {
  const e = tagVon(datum)?.eintraege.find((x) => x.id === id);
  if (!e) return;
  aendern(datum, (tag) => ({ ...tag, eintraege: tag.eintraege.filter((x) => x.id !== id), korrigiert: true }),
    `Eintrag gelöscht: ${e.art === 'pause' ? 'Pause' : e.kunde} ab ${R.hm(e.beginn)} Uhr`);
}

/** Zuletzt Verwendetes zuerst, danach die festen Vorgaben. */
function vorschlaege() {
  const zuletzt = [...S.tage].reverse().flatMap((t) => [...t.eintraege].reverse());
  const mischen = (benutzt, fest) => {
    const gesehen = new Set();
    return [...benutzt, ...fest].filter((x) => {
      const k = x.trim().toLowerCase();
      if (!k || gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    });
  };
  return {
    kunde: mischen(zuletzt.map((e) => e.kunde), firma.kunden),
    taetigkeit: mischen(zuletzt.map((e) => e.taetigkeit), firma.taetigkeiten),
  };
}

// ---------------------------------------------------------------- Anzeige

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function melden(text) {
  L.meldung = text;
  zeichnen();
  clearTimeout(melden.zeit);
  melden.zeit = setTimeout(() => {
    L.meldung = null;
    zeichnen();
  }, 4000);
}

const knopf = (text, aktion, art = 'fuellung', daten = '') =>
  `<button type="button" class="gross ${art}" data-a="${aktion}" ${daten}>${esc(text)}</button>`;
const nachtragMarke = (text = 'Nachgetragen') => `<span class="marke">${esc(text)}</span>`;
const spanne = (von, bis) => (bis == null ? `seit ${R.hm(von)} Uhr` : `${R.hm(von)} – ${R.hm(bis)} Uhr`);

/** Zeichnet alles neu. Das Anmeldeformular nur, wenn [auchFormular], sonst ginge die Eingabe verloren. */
function zeichnen(auchFormular = false) {
  const app = $('#app');
  if (!S.anmeldung?.token) {
    if (auchFormular || !$('#anmelden')) app.innerHTML = anmeldeHtml();
    return;
  }
  const jetzt = Date.now();
  const titel = firma.firmenname || firma.appName;
  const tag = aktuellerTag();
  const buero = S.anmeldung.person.buero;
  let inhalt;
  let fuss = '';
  if (L.ansicht === 'woche') inhalt = wocheHtml(jetzt);
  else if (L.ansicht === 'tag' && tagVon(L.tagDatum)) inhalt = tagAnsichtHtml(tagVon(L.tagDatum), jetzt);
  else if (L.ansicht === 'buero' && buero) inhalt = bueroHtml(jetzt);
  else if (L.ansicht === 'konto') inhalt = kontoHtml();
  else {
    inhalt = heuteHtml(tag, jetzt);
    // Außerhalb des Scrollbereichs, damit der Tagesabschluss immer sichtbar ist.
    if (tag && R.istOffen(tag)) {
      fuss = `<div class="fuss">${knopf('Tag abschließen', 'abschliessen', R.vergessen(tag, jetzt) ? 'fuellung' : 'rahmen')}</div>`;
    }
  }
  const reiter = [['heute', 'Heute'], ['woche', 'Woche'], ...(buero ? [['buero', 'Büro']] : []), ['konto', 'Konto']];
  const aktiv = L.ansicht === 'tag' ? 'woche' : L.ansicht;
  const scroll = window.scrollY;
  app.innerHTML = `
    <header class="kopf"><h1>${esc(titel)}</h1>${syncHtml()}</header>
    <main>${inhalt}</main>
    ${fuss}
    ${L.meldung ? `<div class="meldung" role="status">${esc(L.meldung)}</div>` : ''}
    <nav class="reiter">${reiter.map(([id, name]) =>
      `<button type="button" data-a="ansicht" data-ansicht="${id}" class="${aktiv === id ? 'aktiv' : ''}">${name}</button>`).join('')}</nav>`;
  window.scrollTo(0, scroll);
}

function syncHtml() {
  const n = wartend();
  if (!n) return '<span class="sync ok">✓ Gespeichert</span>';
  if (L.fehler) return '<span class="sync fehler">Fehler beim Übertragen</span>';
  return `<span class="sync warten">Noch nicht übertragen${L.offline ? ' (kein Netz)' : ''}</span>`;
}

function anmeldeHtml() {
  const name = L.anmeldeName ?? S.anmeldung?.person?.name ?? '';
  return `
    <form id="anmelden" class="anmelden">
      <h1>${esc(firma.firmenname || firma.appName)}</h1>
      <p class="leise">Bitte mit deinem Namen und der PIN vom Büro anmelden. Das ist nur einmal pro Gerät nötig.</p>
      <label class="feld"><span>Name</span><input name="name" autocomplete="username" autocapitalize="words" value="${esc(name)}" required></label>
      <label class="feld"><span>PIN</span><input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required></label>
      ${L.anmeldeFehler ? `<p class="fehler">${esc(L.anmeldeFehler)}</p>` : ''}
      <button class="gross fuellung" ${L.anmelden ? 'disabled' : ''}>${L.anmelden ? 'Einen Moment …' : 'Anmelden'}</button>
    </form>`;
}

function heuteHtml(tag, jetzt) {
  const person = S.anmeldung.person;
  if (!tag) {
    return `
      <div class="block"><h2>Hallo ${esc(person.name)}</h2><p class="leise">${esc(R.datumLang(heute()))}</p></div>
      ${knopf('Arbeit beginnen', 'beginnen')}
      ${knopf('Arbeitsbeginn nachtragen', 'beginnNachtragen', 'ton', `data-datum="${heute()}"`)}
      ${firma.gpsAnbieten ? `
        <label class="schalter">
          <span><b>Standort mitspeichern</b><small>Einmalig beim Arbeitsbeginn, freiwillig</small></span>
          <input type="checkbox" data-a="gps" ${S.gps ? 'checked' : ''}>
        </label>` : ''}`;
  }
  if (R.istOffen(tag)) {
    const vergessen = R.vergessen(tag, jetzt);
    return `
      ${vergessen
        ? `<div class="karte warnung">${esc(R.datumLang(tag.datum))} ist noch offen. Trage fehlende Aufträge nach und schließe den Tag dann mit dem richtigen Arbeitsende ab.</div>`
        : uhrHtml(tag, jetzt) + aktionenHtml(tag)}
      ${eintraegeHtml(tag, jetzt)}
      ${firma.gpsAnbieten && S.gps && (L.ortung || tag.ort)
        ? `<p class="leise klein">${L.ortung ? 'Standort wird ermittelt …' : 'Standort beim Arbeitsbeginn gespeichert'}</p>` : ''}`;
  }
  return `
    <h2>Feierabend</h2>
    ${tagInhaltHtml(tag, jetzt)}
    <button type="button" class="text breit" data-a="fortsetzen" data-datum="${tag.datum}">Versehentlich abgeschlossen? Tag fortsetzen</button>`;
}

function uhrHtml(tag, jetzt) {
  const l = R.laufend(tag);
  return `
    <div class="karte uhr">
      <div class="titel">${l == null ? 'Kein Auftrag aktiv' : l.art === 'pause' ? 'Pause' : esc(l.kunde)}</div>
      ${l ? `${l.taetigkeit ? `<div>${esc(l.taetigkeit)}</div>` : ''}
        <div class="dauer">${R.uhr(R.eintragDauer(l, jetzt))} h</div>
        <div>seit ${R.hm(l.beginn)} Uhr</div>` : ''}
      <div>Arbeitszeit heute ${R.uhr(R.arbeitszeit(tag, jetzt))} h, Beginn ${R.hm(tag.beginn)} Uhr</div>
    </div>`;
}

function aktionenHtml(tag) {
  const l = R.laufend(tag);
  const letzterAuftrag = [...tag.eintraege].reverse().find((e) => e.art === 'auftrag');
  let html = '';
  if (l?.art === 'auftrag') {
    html += knopf('Auftrag stoppen', 'stoppen') + knopf('Auftrag wechseln', 'auftragWaehlen', 'ton');
  } else if (l?.art === 'pause') {
    if (letzterAuftrag) html += knopf(`Weiter mit ${letzterAuftrag.kunde}`, 'weiter');
    html += knopf('Anderen Auftrag starten', 'auftragWaehlen', 'ton') + knopf('Pause beenden', 'stoppen', 'ton');
  } else {
    html += knopf('Auftrag starten', 'auftragWaehlen');
  }
  if (firma.pausenErfassen && l?.art !== 'pause') html += knopf('Pause', 'pause', 'ton');
  return `<div class="stapel">${html}</div>`;
}

/** Arbeitszeit, Einträge und Summen eines Tages. Antippen öffnet die Korrektur. */
function eintraegeHtml(tag, jetzt) {
  const zeile = (titel, unter, ms, aktion, daten, nachgetragen, fett = false) => `
    <button type="button" class="zeile ${fett ? 'fett' : ''}" data-a="${aktion}" data-datum="${tag.datum}" ${daten}>
      <span class="links"><span class="name">${esc(titel)}</span><small>${esc(unter)}</small>${nachgetragen ? nachtragMarke() : ''}</span>
      <span class="std">${R.dezimal(ms)} Std.</span><span class="stift" aria-hidden="true">✎</span>
    </button>`;
  const rest = R.ohneAuftrag(tag, jetzt);
  return `
    <div class="karte liste">
      ${zeile('Arbeitstag', spanne(tag.beginn, tag.ende) + (tag.korrigiert ? ', korrigiert' : ''),
        R.arbeitszeit(tag, jetzt), 'tagBearbeiten', '', tag.nachgetragen, true)}
      ${tag.eintraege.map((e) => zeile(
        e.art === 'pause' ? 'Pause' : e.kunde,
        [spanne(e.beginn, e.ende), e.taetigkeit, e.korrigiert ? 'korrigiert' : ''].filter(Boolean).join(', '),
        R.eintragDauer(e, jetzt), 'eintragBearbeiten', `data-id="${esc(e.id)}"`, e.nachgetragen)).join('')}
      ${tag.eintraege.length && rest > 60000
        ? `<div class="zeile still"><span class="links">Ohne Auftrag</span><span class="std">${R.dezimal(rest)} Std.</span></div>` : ''}
      <button type="button" class="text" data-a="eintragNeu" data-datum="${tag.datum}">Eintrag nachtragen</button>
    </div>`;
}

function tagInhaltHtml(tag, jetzt) {
  let html = eintraegeHtml(tag, jetzt);
  if (tag.bemerkung?.trim()) html += `<div class="block"><b>Bemerkung</b><p>${esc(tag.bemerkung)}</p></div>`;
  if (!R.istOffen(tag)) {
    if (tag.imBuero && !S.warten[tag.datum]) {
      const am = R.datumVon(tag.imBuero) === heute() ? '' : `am ${R.datumKurz(R.datumVon(tag.imBuero))} `;
      html += `<p class="leise">${am}um ${R.hm(tag.imBuero)} Uhr im Büro angekommen</p>`;
    } else {
      html += `<p class="fehler">${L.fehler ? `Das Büro konnte die Daten nicht annehmen: ${esc(L.fehler)}`
        : 'Noch nicht übertragen. Das passiert von selbst, sobald Internet da ist.'}</p>
        ${knopf('Jetzt übertragen', 'uebertragen')}`;
    }
  }
  return html;
}

function tagAnsichtHtml(tag, jetzt) {
  return `
    <button type="button" class="text" data-a="ansicht" data-ansicht="woche">‹ Zurück zur Woche</button>
    <h2>${esc(R.datumLang(tag.datum))}</h2>
    ${tagInhaltHtml(tag, jetzt)}`;
}

/** Aufbau wie der Papier-Stundenzettel: Tage, Stunden je Kunde, Tages- und Wochensumme. */
function wocheHtml(jetzt) {
  const h = heute();
  const [j, m, t] = h.split('-').map(Number);
  const wochentag = (new Date(j, m - 1, t).getDay() + 6) % 7; // Montag = 0
  const montag = R.tagePlus(h, -wochentag + 7 * L.wochenVersatz);
  const tage = [0, 1, 2, 3, 4, 5, 6].map((n) => R.tagePlus(montag, n));
  const kw = kalenderwoche(montag);
  let summe = 0;
  const karten = tage.map((datum, i) => {
    const tag = tagVon(datum);
    if (i === 6 && !tag) return '';
    if (tag) summe += R.arbeitszeit(tag, jetzt);
    const nachtragbar = !tag && datum <= h;
    const status = !tag ? '' : R.istOffen(tag) ? 'Noch nicht abgeschlossen'
      : S.warten[datum] || !tag.imBuero ? 'Noch nicht übertragen' : '';
    return `
      <button type="button" class="karte tageskarte" ${tag ? `data-a="tagOeffnen" data-datum="${datum}"`
        : nachtragbar ? `data-a="beginnNachtragen" data-datum="${datum}"` : 'disabled'}>
        <span class="kopfzeile"><b>${esc(R.datumLang(datum))}</b><b>${tag ? `${R.dezimal(R.arbeitszeit(tag, jetzt))} Std.` : '–'}</b></span>
        ${nachtragbar ? '<span class="link">Tag nachtragen</span>' : ''}
        ${tag ? R.jeKunde(tag, jetzt).map(([k, ms]) => `<span class="kopfzeile"><span>${esc(k)}</span><span>${R.dezimal(ms)}</span></span>`).join('') : ''}
        ${tag && (tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen)) ? nachtragMarke('Enthält Nachträge') : ''}
        ${status ? `<small class="fehler">${status}</small>` : ''}
      </button>`;
  }).join('');
  return `
    <div class="wochenkopf">
      <button type="button" class="rund" data-a="woche" data-schritt="-1" aria-label="Vorige Woche">‹</button>
      <b>KW ${kw}, ${R.datumKurz(montag)} – ${R.datumKurz(tage[6])}</b>
      <button type="button" class="rund" data-a="woche" data-schritt="1" aria-label="Nächste Woche" ${L.wochenVersatz >= 0 ? 'disabled' : ''}>›</button>
    </div>
    ${karten}
    <div class="kopfzeile summe"><b>Wochenstunden</b><b>${R.dezimal(summe)} Std.</b></div>`;
}

function kalenderwoche(datum) {
  const [j, m, t] = datum.split('-').map(Number);
  const d = new Date(Date.UTC(j, m - 1, t));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const jahresbeginn = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - jahresbeginn) / 864e5 + 1) / 7);
}

/** Live-Ansicht: Wer ist heute eingestempelt? */
function bueroHtml(jetzt) {
  const live = L.live;
  if (!live) {
    return `<h2>Heute im Einsatz</h2><p class="leise">${L.liveFehler ? esc(L.liveFehler) : 'Wird geladen …'}</p>`;
  }
  const leute = live.leute.map((p) => {
    const t = p.tag;
    let status;
    let art;
    if (!t) [status, art] = ['Heute noch nicht eingestempelt', 'aus'];
    else if (!R.istOffen(t)) [status, art] = [`Feierabend um ${R.hm(t.ende)} Uhr`, 'fertig'];
    else if (t.datum !== live.heute) [status, art] = [`Tag vom ${R.datumKurz(t.datum)} nicht abgeschlossen`, 'problem'];
    else {
      const l = R.laufend(t);
      if (l?.art === 'pause') [status, art] = [`Pause seit ${R.hm(l.beginn)} Uhr`, 'pause'];
      else if (l) [status, art] = [`${l.kunde}${l.taetigkeit ? ` (${l.taetigkeit})` : ''} seit ${R.hm(l.beginn)} Uhr`, 'arbeitet'];
      else [status, art] = [`Eingestempelt seit ${R.hm(t.beginn)} Uhr, kein Auftrag`, 'arbeitet'];
    }
    return { p, t, status, art };
  });
  const reihenfolge = { problem: 0, arbeitet: 1, pause: 2, fertig: 3, aus: 4 };
  leute.sort((a, b) => reihenfolge[a.art] - reihenfolge[b.art] || a.p.name.localeCompare(b.p.name, 'de'));
  const da = leute.filter((x) => x.art === 'arbeitet' || x.art === 'pause').length;
  return `
    <div class="wochenkopf"><h2>Heute im Einsatz</h2>
      <button type="button" class="text" data-a="liveLaden" ${L.liveLaedt ? 'disabled' : ''}>${L.liveLaedt ? 'Lädt …' : 'Aktualisieren'}</button></div>
    <p class="leise">${da} von ${leute.length} eingestempelt · Stand ${R.hm(live.jetzt)} Uhr${L.liveFehler ? ` · ${esc(L.liveFehler)}` : ''}</p>
    <div class="karte liste">${leute.map(({ p, t, status, art }) => `
      <div class="zeile live">
        <span class="punkt ${art}" aria-hidden="true"></span>
        <span class="links"><span class="name">${esc(p.name)}</span><small>${esc(status)}</small>
          ${t ? `<small class="leise">Beginn ${R.hm(t.beginn)} Uhr · zuletzt gemeldet ${p.empfangen ? R.hm(p.empfangen) : '–'} Uhr</small>` : ''}</span>
        <span class="std">${t ? `${R.dezimal(R.arbeitszeit(t, t.ende ?? Math.max(jetzt, p.empfangen ?? 0)))} Std.` : ''}</span>
      </div>`).join('')}</div>
    <p class="leise klein">Die Zeiten zählen bis jetzt weiter. Neue Stempel erscheinen, sobald das Handy des Mitarbeiters Netz hat.</p>`;
}

function kontoHtml() {
  const p = S.anmeldung.person;
  const n = wartend();
  return `
    <h2>Konto</h2>
    <div class="karte block">
      <b>${esc(p.name)}</b>
      ${p.personalnummer ? `<small class="leise">Personalnummer ${esc(p.personalnummer)}</small>` : ''}
      ${p.buero ? '<small class="leise">Mit Live-Ansicht fürs Büro</small>' : ''}
    </div>
    ${firma.gpsAnbieten ? `
      <label class="schalter">
        <span><b>Standort mitspeichern</b><small>Einmalig beim Arbeitsbeginn, freiwillig</small></span>
        <input type="checkbox" data-a="gps" ${S.gps ? 'checked' : ''}>
      </label>` : ''}
    <div class="block">
      <b>Übertragung</b>
      <p class="${n ? 'fehler' : 'leise'}">${n ? `Noch nicht übertragen: ${n === 1 ? 'ein Tag' : `${n} Tage`}.${L.fehler ? ` ${esc(L.fehler)}` : L.offline ? ' Kein Netz.' : ''}` : 'Alles ist im Büro gespeichert.'}</p>
      ${n ? knopf('Jetzt übertragen', 'uebertragen') : ''}
    </div>
    <div class="block">
      <b>Als App auf dem Startbildschirm</b>
      <p class="leise klein">Android (Chrome): Menü ⋮ › „Zum Startbildschirm hinzufügen“ bzw. „App installieren“.<br>
      iPhone (Safari): Teilen-Symbol › „Zum Home-Bildschirm“.</p>
    </div>
    ${knopf('Abmelden', 'abmelden', 'rahmen')}`;
}

// ---------------------------------------------------------------- Dialoge

/**
 * Ein Dialog besteht aus: titel, ok (Knopftext), felder() → HTML,
 * pruefen(form) → { fehler, unvollstaendig, vorschau, marke }, bestaetigen(form).
 */
function dialogOeffnen(d) {
  L.dialog = d;
  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular">
      <h2>${esc(d.titel)}</h2>
      <div class="felder">${d.felder()}</div>
      <p class="marke-platz"></p>
      <div class="vorschau"></div>
      <p class="fehler dialogfehler" role="alert"></p>
      ${d.hinweis ? `<p class="leise klein">${esc(d.hinweis)}</p>` : ''}
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">${esc(d.ok)}</button>
      </div>
    </form>`;
  el.showModal();
  dialogPruefen();
}

function dialogZu() {
  L.dialog = null;
  const el = $('#dialog');
  if (el.open) el.close();
  el.innerHTML = '';
}

function dialogPruefen() {
  const d = L.dialog;
  if (!d) return;
  const form = $('#dialog form');
  const r = d.pruefen(form) ?? {};
  form.querySelector('.dialogfehler').textContent = r.fehler ?? '';
  form.querySelector('.ok').disabled = !!(r.fehler || r.unvollstaendig);
  form.querySelector('.vorschau').innerHTML = r.vorschau ?? '';
  form.querySelector('.marke-platz').innerHTML = r.marke ? nachtragMarke(r.marke) : '';
  // Nur Auftrags-Felder zeigen, wenn "Pause" gewählt ist, ausblenden.
  const art = form.elements.art?.value;
  form.querySelectorAll('[data-nur]').forEach((el) => { el.hidden = !!art && el.dataset.nur !== art; });
  // Vorschläge zum Antippen, beim Tippen gefiltert.
  const v = vorschlaege();
  form.querySelectorAll('.chips').forEach((box) => {
    const wert = form.elements[box.dataset.feld].value.trim();
    box.innerHTML = v[box.dataset.feld]
      .filter((x) => x.toLowerCase().includes(wert.toLowerCase()) && x !== wert).slice(0, 6)
      .map((x) => `<button type="button" class="chip" data-a="chip" data-feld="${box.dataset.feld}" data-wert="${esc(x)}">${esc(x)}</button>`)
      .join('');
  });
}

const zeitFeld = (name, beschriftung, ms) =>
  `<label class="feld zeit"><span>${esc(beschriftung)}</span><input type="time" name="${name}" value="${R.hm(ms)}" data-anfang="${R.hm(ms)}" required></label>`;
const textFeld = (name, beschriftung, wert = '', extra = '') =>
  `<label class="feld"><span>${esc(beschriftung)}</span><input name="${name}" value="${esc(wert)}" ${extra}></label>`;
const auftragsFelder = (kunde = '', taetigkeit = '') => `
  <div data-nur="auftrag">
    ${textFeld('kunde', firma.begriffe.kunde, kunde, 'autocapitalize="words" autocomplete="off"')}
    <div class="chips" data-feld="kunde"></div>
    ${firma.taetigkeitErfassen ? `
      ${textFeld('taetigkeit', `${firma.begriffe.taetigkeit} (optional)`, taetigkeit, 'autocapitalize="sentences" autocomplete="off"')}
      <div class="chips" data-feld="taetigkeit"></div>` : ''}
  </div>`;
const bemerkungsFeld = (wert) => textFeld('bemerkung', 'Bemerkung (optional)', wert, 'autocapitalize="sentences"');
const geaendert = (input) => input.value !== input.dataset.anfang;

function summenHtml(tag, ende) {
  const zeile = (name, wert, fett) => `<div class="kopfzeile ${fett ? 'fett' : ''}"><span>${esc(name)}</span><span>${wert}</span></div>`;
  return R.jeKunde(tag, ende).map(([k, ms]) => zeile(k, R.dezimal(ms))).join('')
    + (R.ohneAuftrag(tag, ende) > 0 ? zeile('Ohne Auftrag', R.dezimal(R.ohneAuftrag(tag, ende))) : '')
    + (R.pausenzeit(tag, ende) > 0 ? zeile('Pause (abgezogen)', R.dezimal(R.pausenzeit(tag, ende))) : '')
    + zeile('Arbeitszeit', `${R.dezimal(R.arbeitszeit(tag, ende))} Std.`, true);
}

function auftragDialog() {
  const tag = [...S.tage].reverse().find(R.istOffen);
  if (!tag) return;
  const beginn = (f) => (geaendert(f.elements.seit) && f.elements.seit.value ? R.aufloesen(tag, f.elements.seit.value) : null);
  dialogOeffnen({
    titel: 'Auftrag starten',
    ok: 'Starten',
    felder: () => auftragsFelder() + zeitFeld('seit', 'Beginn (jetzt oder früher)', Date.now()),
    pruefen(f) {
      const kunde = f.elements.kunde.value.trim();
      const seit = beginn(f);
      return {
        unvollstaendig: !kunde,
        marke: seit != null ? 'Wird als nachgetragen gekennzeichnet' : null,
        fehler: seit == null || !kunde ? null : R.pruefeEintrag(R.laufendesBeenden(tag, seit),
          { id: '-', art: 'auftrag', kunde, beginn: seit, ende: null }, Date.now()),
      };
    },
    bestaetigen(f) {
      eintragStarten('auftrag', f.elements.kunde.value, f.elements.taetigkeit?.value ?? '', beginn(f));
    },
  });
}

/** Arbeitsbeginn nachtragen, für heute oder einen vergessenen Tag. */
function beginnDialog(datum) {
  const vorher = [...S.tage].reverse().find((t) => t.datum < datum);
  const vorschlag = R.zeitpunkt(datum, vorher ? R.hm(vorher.beginn) : '07:00');
  const beginn = (f) => R.zeitpunkt(datum, f.elements.beginn.value || '00:00');
  dialogOeffnen({
    titel: 'Arbeitsbeginn nachtragen',
    ok: 'Nachtragen',
    felder: () => `<p>${esc(R.datumLang(datum))}</p>${zeitFeld('beginn', 'Arbeitsbeginn', vorschlag)}`
      + (datum !== heute() ? '<p class="leise klein">Danach kannst du die Aufträge nachtragen und den Tag abschließen.</p>' : ''),
    pruefen: (f) => ({
      marke: 'Wird als nachgetragen gekennzeichnet',
      unvollstaendig: !f.elements.beginn.value,
      fehler: R.pruefeNeuenTag(leererTag(datum, beginn(f), true), S.tage, Date.now()),
    }),
    bestaetigen(f) {
      tagNachtragen(datum, beginn(f));
      L.ansicht = datum === heute() ? 'heute' : 'tag';
      L.tagDatum = datum;
    },
  });
}

function abschlussDialog() {
  const tag = [...S.tage].reverse().find(R.istOffen);
  if (!tag) return;
  const vorschlag = R.vorschlagEnde(tag, Date.now());
  const ende = (f) => (geaendert(f.elements.ende) && f.elements.ende.value ? R.aufloesen(tag, f.elements.ende.value) : vorschlag);
  const spaeter = (f) => geaendert(f.elements.ende) || R.vergessen(tag, Date.now());
  dialogOeffnen({
    titel: 'Tag abschließen',
    ok: 'Abschließen & senden',
    hinweis: 'Der Stundenzettel geht danach automatisch ans Büro. Ohne Empfang wird er später übertragen.',
    felder: () => zeitFeld('ende', 'Arbeitsende', vorschlag) + bemerkungsFeld(tag.bemerkung),
    pruefen(f) {
      const e = ende(f);
      const vorschau = { ...R.laufendesBeenden(tag, e), ende: e };
      const fehler = R.pruefeTag(vorschau, Date.now());
      return {
        fehler,
        marke: spaeter(f) ? 'Wird als nachgetragen gekennzeichnet' : null,
        vorschau: fehler ? '' : summenHtml(vorschau, e),
      };
    },
    bestaetigen(f) {
      tagAbschliessen(tag.datum, ende(f), f.elements.bemerkung.value, spaeter(f));
    },
  });
}

function tagDialog(datum) {
  const tag = tagVon(datum);
  const werte = (f) => {
    const beginn = geaendert(f.elements.beginn) ? R.zeitpunkt(datum, f.elements.beginn.value || '00:00') : tag.beginn;
    let ende = tag.ende;
    if (ende != null && (geaendert(f.elements.ende) || beginn !== tag.beginn)) {
      ende = R.aufloesen({ ...tag, beginn }, f.elements.ende.value || '00:00');
    }
    return { beginn, ende };
  };
  dialogOeffnen({
    titel: 'Arbeitstag korrigieren',
    ok: 'Speichern',
    felder: () => zeitFeld('beginn', 'Arbeitsbeginn', tag.beginn)
      + (tag.ende != null ? zeitFeld('ende', 'Arbeitsende', tag.ende) : '') + bemerkungsFeld(tag.bemerkung),
    pruefen(f) {
      const w = werte(f);
      return { fehler: R.pruefeTag({ ...tag, ...w }, Date.now()) };
    },
    bestaetigen(f) {
      const w = werte(f);
      tagKorrigieren(datum, w.beginn, w.ende, f.elements.bemerkung.value);
    },
  });
}

/** Eintrag ändern oder, wenn [id] fehlt, einen neuen nachtragen. */
function eintragDialog(datum, id) {
  const tag = tagVon(datum);
  const alt = id ? tag.eintraege.find((e) => e.id === id) : null;
  const jetzt = jetztGestempelt();
  const anfang = alt?.beginn ?? Math.max(tag.beginn, ...tag.eintraege.map((e) => e.ende ?? 0));
  const neuesEnde = tag.ende ?? (R.vergessen(tag, jetzt) ? R.vorschlagEnde(tag, jetzt) : jetzt);
  // Laufende Einträge haben kein Ende-Feld: deren Ende wird gestempelt, nicht eingetippt.
  const mitEnde = !alt || alt.ende != null;
  let loeschenGefragt = false;

  // Unveränderte Uhrzeiten behalten ihren genauen Zeitpunkt (wichtig bei der Zeitumstellung).
  const zeit = (input, original) => (original != null && !geaendert(input) ? original : R.aufloesen(tag, input.value || '00:00'));
  const eintrag = (f) => {
    const art = alt?.art ?? f.elements.art?.value ?? 'auftrag';
    return {
      ...(alt ?? { id: neueId(), korrigiert: false, nachgetragen: true }),
      art,
      kunde: art === 'auftrag' ? f.elements.kunde.value : '',
      taetigkeit: art === 'auftrag' ? f.elements.taetigkeit?.value ?? '' : '',
      beginn: zeit(f.elements.beginn, alt?.beginn),
      ende: mitEnde ? zeit(f.elements.ende, alt?.ende ?? null) : null,
    };
  };
  dialogOeffnen({
    titel: alt ? 'Eintrag korrigieren' : 'Eintrag nachtragen',
    ok: 'Speichern',
    felder: () => `
      ${!alt && firma.pausenErfassen ? `
        <div class="wahl">
          <label><input type="radio" name="art" value="auftrag" checked> Auftrag</label>
          <label><input type="radio" name="art" value="pause"> Pause</label>
        </div>` : ''}
      ${!alt || alt.art === 'auftrag' ? auftragsFelder(alt?.kunde, alt?.taetigkeit) : ''}
      ${zeitFeld('beginn', 'Beginn', anfang)}
      ${mitEnde ? zeitFeld('ende', 'Ende', alt?.ende ?? neuesEnde) : ''}
      ${alt ? '<button type="button" class="text gefahr" data-a="eintragLoeschen">Eintrag löschen</button>' : ''}`,
    pruefen: (f) => {
      const e = eintrag(f);
      return {
        unvollstaendig: e.art === 'auftrag' && !e.kunde.trim(),
        fehler: e.art === 'auftrag' && !e.kunde.trim() ? null : R.pruefeEintrag(tag, e, jetzt),
      };
    },
    bestaetigen(f) {
      eintragSichern(datum, eintrag(f));
    },
    loeschen(knopfEl) {
      if (!loeschenGefragt) {
        loeschenGefragt = true;
        knopfEl.textContent = 'Wirklich löschen?';
        return;
      }
      dialogZu();
      eintragLoeschen(datum, id);
    },
  });
}

// ---------------------------------------------------------------- Bedienung

const aktionen = {
  beginnen: tagBeginnen,
  beginnNachtragen: (d) => beginnDialog(d.datum),
  gps: (_, el) => {
    S.gps = el.checked;
    sichern();
  },
  auftragWaehlen: auftragDialog,
  stoppen: eintragStoppen,
  pause: () => eintragStarten('pause'),
  weiter: () => {
    const t = [...S.tage].reverse().find(R.istOffen);
    const a = t && [...t.eintraege].reverse().find((e) => e.art === 'auftrag');
    if (a) eintragStarten('auftrag', a.kunde, a.taetigkeit);
  },
  abschliessen: abschlussDialog,
  fortsetzen: (d) => tagFortsetzen(d.datum),
  tagBearbeiten: (d) => tagDialog(d.datum),
  eintragBearbeiten: (d) => eintragDialog(d.datum, d.id),
  eintragNeu: (d) => eintragDialog(d.datum, null),
  eintragLoeschen: (_, el) => L.dialog?.loeschen(el),
  uebertragen: () => {
    L.fehler = null;
    uebertragen();
  },
  ansicht: (d) => {
    L.ansicht = d.ansicht;
    if (d.ansicht === 'buero') liveLaden();
    zeichnen();
    window.scrollTo(0, 0);
  },
  woche: (d) => {
    L.wochenVersatz = Math.min(0, L.wochenVersatz + Number(d.schritt));
    zeichnen();
  },
  tagOeffnen: (d) => {
    L.ansicht = 'tag';
    L.tagDatum = d.datum;
    zeichnen();
    window.scrollTo(0, 0);
  },
  liveLaden,
  abmelden,
  dialogZu,
  chip: (d) => {
    const f = $('#dialog form');
    f.elements[d.feld].value = d.wert;
    dialogPruefen();
  },
};

document.addEventListener('click', (ereignis) => {
  const el = ereignis.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const aktion = aktionen[el.dataset.a];
  if (!aktion) return;
  if (el.type === 'checkbox') return aktion(el.dataset, el);
  ereignis.preventDefault();
  aktion(el.dataset, el);
});

document.addEventListener('submit', (ereignis) => {
  ereignis.preventDefault();
  const form = ereignis.target;
  if (form.id === 'anmelden') {
    anmelden(form.elements.name.value, form.elements.pin.value);
    return;
  }
  if (!L.dialog || form.querySelector('.ok').disabled) return;
  const d = L.dialog;
  d.bestaetigen(form);
  if (L.dialog === d) dialogZu();
  zeichnen();
});

document.addEventListener('input', (ereignis) => {
  if (ereignis.target.closest('#dialog')) dialogPruefen();
});

// ---------------------------------------------------------------- Start

function starten() {
  document.documentElement.style.setProperty('--primaer', firma.primaerfarbe);
  document.title = firma.firmenname || firma.appName;
  // Das Ereignis kommt verzögert. Ist inzwischen schon der nächste Dialog offen, gilt dieser.
  $('#dialog').addEventListener('close', () => {
    if (!$('#dialog').open) L.dialog = null;
  });
  zeichnen(true);
  abgleichen().then(uebertragen);

  // Uhr weiterdrehen; Formulare in Dialogen bleiben dabei unberührt.
  setInterval(() => {
    if (S.anmeldung?.token) zeichnen();
  }, 10000);
  // Wartende Stempel immer wieder versuchen, die Live-Ansicht regelmäßig auffrischen.
  setInterval(() => {
    if (wartend()) uebertragen();
    if (L.ansicht === 'buero' && document.visibilityState === 'visible') liveLaden();
  }, 30000);
  window.addEventListener('online', uebertragen);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (wartend()) uebertragen();
    else abgleichen();
  });
  // Auf einem anderen Tab dieses Browsers gestempelt: Stand übernehmen.
  window.addEventListener('storage', (e) => {
    if (e.key !== SPEICHER) return;
    S = Object.assign({ anmeldung: null, besitzer: null, tage: [], warten: {}, gps: true }, lesen());
    zeichnen(true);
  });

  if ('serviceWorker' in navigator && !window.STEMPEL_SERVER) navigator.serviceWorker.register('sw.js');
}

starten();

// Für Tests
window.__stempel = { S: () => S, L, uebertragen, abgleichen };
