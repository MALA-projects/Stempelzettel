// Stempelzettel als Web-App. Jeder Klick wird sofort auf dem Gerät gespeichert und ans Google-Skript
// geschickt. Ohne Netz wartet er und geht von selbst raus, sobald wieder Verbindung da ist.
import firma from './firma.js';
import * as R from './regeln.js';
import { senden, Offline, esc } from './verbindung.js';
import * as NW from './nachweis.js';

// ---------------------------------------------------------------- Zustand

const SPEICHER = 'stempelzettel.v1';

/**
 * Dauerhaft auf dem Gerät:
 *  anmeldung: { token, person: { name, personalnummer, buero } } oder null
 *  besitzer:  Name|Personalnummer der Person, der die Tage gehören
 *  tage:      alle bekannten Tage, nach Datum sortiert
 *  warten:    { datum: [Ereignisse fürs Protokoll] }; jeder Schlüssel = Tag noch nicht übertragen
 *  gps:       Standort beim Arbeitsbeginn mitspeichern
 *  nachweise: { 'datum|kunde': { id, status: wartet|gespeichert, ... } }; Fotos und Unterschrift in der IndexedDB
 */
let S = Object.assign({ anmeldung: null, besitzer: null, tage: [], warten: {}, gps: true, nachweise: {} }, lesen());
/** Module, die der Admin im Büro an- und abschaltet. Bis zur ersten Antwort des Servers gilt firma.js. */
const modul = (name) => S.einstellungen?.module?.[name] ?? (name === 'standort' ? firma.gpsAnbieten : !['zeitkonto', 'urlaub', 'urlaubsplaner', 'lohnexport', 'nachweis'].includes(name));
/** Pause-Knopf: Mit Arbeitszeitkonto legt das Büro je Mitarbeiter fest, ob Pausen gestempelt oder pauschal abgezogen werden. */
const pausen = () => firma.pausenErfassen && !(modul('zeitkonto') && S.anmeldung?.person?.pauseStempeln === false);

/** Nur für diese Sitzung. */
const L = {
  ansicht: 'heute', tagDatum: null, wochenVersatz: 0,
  laeuft: false, offline: false, fehler: null,
  verlauf: null,
  live: null, liveFehler: null, liveLaedt: false, konto: null, kontoFehler: null, urlaub: null, urlaubFehler: null,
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

const wartend = () => Object.keys(S.warten).length + nachweiseWartend();
const personKennung = (p) => `${p.name}|${p.personalnummer}`;
const tagVon = (datum) => S.tage.find((t) => t.datum === datum) ?? null;
const heute = () => R.datumVon(Date.now());

/** Der offene Tag, auch wenn er von gestern ist, sonst der heutige. */
const aktuellerTag = () => [...S.tage].reverse().find(R.istOffen) ?? tagVon(heute());

const neueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------------------------------------------------------------- Verbindung zum Google-Skript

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
      if (antwort.veraltet) {
        // Das Büro (oder ein anderes Gerät) hat den Tag inzwischen geändert. Dessen Fassung gilt.
        S.tage = [...S.tage.filter((t) => t.datum !== datum), antwort.tag].sort((a, b) => (a.datum < b.datum ? -1 : 1));
        delete S.warten[datum];
        sichern();
        melden(`Das Büro hat den ${R.datumKurz(datum)} geändert. Deine letzte Änderung daran wurde nicht übernommen, bitte prüfen.`);
        continue;
      }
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
  else nachweiseSenden();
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
  if (antwort.listen) S.listen = antwort.listen;
  if (antwort.einstellungen) S.einstellungen = antwort.einstellungen;
  S.urlaubHinweis = antwort.urlaubHinweis ?? null;
  // Nachweise, die schon im Büro sind (z. B. nach einem Gerätewechsel)
  for (const n of antwort.nachweise ?? []) {
    const k = nachweisSchluessel(n.datum, n.kunde);
    if (S.nachweise?.[k]?.status === 'wartet') continue;
    S.nachweise = { ...S.nachweise, [k]: { id: n.id, status: 'gespeichert', signiert: n.signiert, unterzeichner: n.unterzeichner, fotos: n.fotos } };
  }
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
      S.nachweise = {};
    }
    S.anmeldung = { token: antwort.token, person: antwort.person };
    if (antwort.einstellungen) S.einstellungen = antwort.einstellungen;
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

/** Eigenes Stundenkonto, wenn das Büro es freigegeben hat. Gerechnet wird wie im Büro (regeln.js). */
async function kontoLaden() {
  if (!S.anmeldung?.token || !modul('zeitkonto') || !S.anmeldung.person?.kontoZeigen) return;
  try {
    const a = await senden({ aktion: 'meinKonto', token: S.anmeldung.token });
    if (a.ok) {
      const heute = R.datumVon(Date.now());
      const tage = new Map(a.tage.map((t) => [t.datum, t]));
      // Eigene Tage auf dem Handy sind aktueller als die im Büro
      for (const t of S.tage) if (t.datum >= (a.kontobeginn || '0000')) tage.set(t.datum, t);
      const abwesenheiten = new Map((a.abwesenheiten ?? []).map((x) => [x.datum, x.art]));
      const k = { person: a.person, tage, abwesenheiten, land: a.bundesland, heute, kontobeginn: a.kontobeginn || null, jetzt: Date.now(), buchungen: a.buchungen };
      const monat = R.monatVon(heute);
      L.konto = R.kontoStand(monat, a.abschluss ? { monat: a.abschluss.monat, saldo: a.abschluss.saldo * 3600e3 } : null, k);
      L.kontoFehler = null;
    } else if (a.abgemeldet) {
      abgemeldet();
    } else {
      L.kontoFehler = a.fehler;
    }
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    L.kontoFehler = 'Keine Verbindung.';
  }
  zeichnen();
}

/** Eigenes Urlaubskonto und eingetragene Abwesenheiten. Urlaub trägt nur das Büro ein. */
async function urlaubLaden() {
  if (!S.anmeldung?.token || !modul('urlaub')) return;
  try {
    const a = await senden({ aktion: 'meinUrlaub', token: S.anmeldung.token });
    if (a.ok) {
      const heute = R.datumVon(Date.now());
      const ctx = {
        person: a.person, abwesenheiten: new Map(a.abwesenheiten.map((x) => [x.datum, x.art])), buchungen: a.buchungen,
        hinweise: a.hinweise, verfall: !!a.einstellungen.urlaub?.verfall, heute, beginnJahr: a.einstellungen.urlaub?.beginn ?? null,
      };
      L.urlaub = { jahr: R.urlaubJahr(Number(heute.slice(0, 4)), ctx), abwesenheiten: a.abwesenheiten };
      L.urlaubFehler = null;
    } else if (a.abgemeldet) {
      abgemeldet();
    } else {
      L.urlaubFehler = a.fehler;
    }
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    L.urlaubFehler = 'Keine Verbindung.';
  }
  zeichnen();
}

async function liveLaden() {
  if (L.liveLaedt || !S.anmeldung?.token || !modul('live')) return;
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
  R.erfassungStempeln(neu, Date.now(), S.anmeldung?.person?.name ?? '');
  // Auf welcher im Büro bekannten Fassung die Änderung aufbaut. So fällt auf, wenn das Büro dazwischen war.
  neu.basis = S.warten[datum] ? alt?.basis ?? 0 : alt?.version ?? 0;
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
  if (modul('standort') && S.gps) standortErgaenzen(datum);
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
    kunde: mischen(zuletzt.map((e) => e.kunde), [...(S.listen?.kunden ?? []), ...firma.kunden]),
    taetigkeit: mischen(zuletzt.map((e) => e.taetigkeit), [...(S.listen?.taetigkeiten ?? []), ...firma.taetigkeiten]),
  };
}

// ---------------------------------------------------------------- Anzeige

const $ = (sel) => document.querySelector(sel);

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
      ${S.urlaubHinweis && modul('urlaub') ? `<button type="button" class="karte warnung hinweisknopf" data-a="ansicht" data-ansicht="konto">Hinweis zu deinem Resturlaub aus ${S.urlaubHinweis.jahr}: bitte lesen</button>` : ''}
      ${knopf('Arbeit beginnen', 'beginnen')}
      ${knopf('Arbeitsbeginn nachtragen', 'beginnNachtragen', 'ton', `data-datum="${heute()}"`)}
      ${modul('standort') ? `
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
      ${nachweisListeHtml(tag)}
      ${modul('standort') && S.gps && (L.ortung || tag.ort)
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
      <div class="titel">${l == null ? (modul('auftraege') ? 'Kein Auftrag aktiv' : 'Bei der Arbeit') : l.art === 'pause' ? 'Pause' : esc(l.kunde)}</div>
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
  if (!modul('auftraege') && l?.art !== 'auftrag') {
    // Ohne Aufträge: nur Pause und Feierabend
    if (l?.art === 'pause') html += knopf('Pause beenden', 'stoppen');
    else if (pausen()) html += knopf('Pause', 'pause');
    return `<div class="stapel">${html}</div>`;
  }
  if (l?.art === 'auftrag') {
    html += knopf('Auftrag stoppen', 'stoppen') + knopf('Auftrag wechseln', 'auftragWaehlen', 'ton');
  } else if (l?.art === 'pause') {
    if (letzterAuftrag) html += knopf(`Weiter mit ${letzterAuftrag.kunde}`, 'weiter');
    html += knopf('Anderen Auftrag starten', 'auftragWaehlen', 'ton') + knopf('Pause beenden', 'stoppen', 'ton');
  } else {
    html += knopf('Auftrag starten', 'auftragWaehlen');
  }
  if (pausen() && l?.art !== 'pause') html += knopf('Pause', 'pause', 'ton');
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
      ${zeile('Arbeitstag', spanne(tag.beginn, tag.ende) + (tag.korrigiert ? ', korrigiert' : '') + (tag.erfasst ? `, ${R.erfasstText(tag.erfasst)}` : ''),
        R.arbeitszeit(tag, jetzt), 'tagBearbeiten', '', tag.nachgetragen, true)}
      ${tag.eintraege.map((e) => zeile(
        e.art === 'pause' ? 'Pause' : e.kunde,
        [spanne(e.beginn, e.ende), e.taetigkeit, e.korrigiert ? 'korrigiert' : '', R.erfasstText(e.erfasst)].filter(Boolean).join(', '),
        R.eintragDauer(e, jetzt), 'eintragBearbeiten', `data-id="${esc(e.id)}"`, e.nachgetragen)).join('')}
      ${modul('auftraege') && tag.eintraege.length && rest > 60000
        ? `<div class="zeile still"><span class="links">Ohne Auftrag</span><span class="std">${R.dezimal(rest)} Std.</span></div>` : ''}
      ${modul('auftraege') || pausen() ? `<button type="button" class="text" data-a="eintragNeu" data-datum="${tag.datum}">${
        modul('auftraege') ? 'Eintrag nachtragen' : 'Pause nachtragen'}</button>` : ''}
    </div>`;
}

/** Änderungsverlauf eines Tages: was das Büro oder der Mitarbeiter nachträglich geändert hat. */
function verlaufHtml(tag) {
  if (!R.hatNachtrag(tag) && !R.hatKorrektur(tag)) return '';
  const v = L.verlauf;
  if (v?.datum !== tag.datum) return `<button type="button" class="text" data-a="verlaufLaden" data-datum="${tag.datum}">Änderungen ansehen</button>`;
  if (v.fehler) return `<p class="fehler">${esc(v.fehler)}</p>`;
  if (!v.liste) return '<p class="leise">Wird geladen …</p>';
  return `<div class="block"><b>Änderungen</b>${v.liste.length ? v.liste.map((a) => `
    <p class="klein">${a.zeit ? `${R.datumKurz(R.datumVon(a.zeit))} ${R.hm(a.zeit)}` : ''}, ${esc(a.wer)}: ${esc(a.text)}</p>`).join('')
    : '<p class="leise klein">Keine gespeichert. Ältere Änderungen stehen nur im Protokoll des Büros.</p>'}</div>`;
}

async function verlaufLaden(datum) {
  L.verlauf = { datum };
  zeichnen();
  try {
    const a = await senden({ aktion: 'meinVerlauf', token: S.anmeldung.token, datum });
    L.verlauf = a.ok ? { datum, liste: a.verlauf } : { datum, fehler: a.fehler };
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    L.verlauf = { datum, fehler: 'Keine Verbindung.' };
  }
  zeichnen();
}

function tagInhaltHtml(tag, jetzt) {
  let html = eintraegeHtml(tag, jetzt) + nachweisListeHtml(tag) + verlaufHtml(tag);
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
  const montag = R.tagePlus(R.montagVon(h), 7 * L.wochenVersatz);
  const tage = [0, 1, 2, 3, 4, 5, 6].map((n) => R.tagePlus(montag, n));
  const kw = R.kalenderwoche(montag);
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

/** Live-Ansicht: Wer ist heute eingestempelt? */
function bueroHtml(jetzt) {
  if (!modul('live')) {
    return `<h2>Büro</h2>
      <a class="gross ton knopflink" href="buero.html">Büro-Seite öffnen: Stunden, Korrekturen, Mitarbeiter</a>`;
  }
  const live = L.live;
  if (!live) {
    return `<h2>Heute im Einsatz</h2><p class="leise">${L.liveFehler ? esc(L.liveFehler) : 'Wird geladen …'}</p>
      <a class="gross ton knopflink" href="buero.html">Büro-Seite öffnen: Stunden, Korrekturen, Mitarbeiter</a>`;
  }
  const leute = live.leute.map((p) => {
    const { art, text: status } = R.liveStatus(p.tag, live.heute);
    return { p, t: p.tag, status, art };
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
    <p class="leise klein">Die Zeiten zählen bis jetzt weiter. Neue Stempel erscheinen, sobald das Handy des Mitarbeiters Netz hat.</p>
    <a class="gross ton knopflink" href="buero.html">Büro-Seite öffnen: Stunden, Korrekturen, Mitarbeiter</a>`;
}

function kontoHtml() {
  const p = S.anmeldung.person;
  const n = wartend();
  return `
    <h2>Konto</h2>
    <div class="karte block">
      <b>${esc(p.name)}</b>
      ${p.personalnummer ? `<small class="leise">Personalnummer ${esc(p.personalnummer)}</small>` : ''}
      ${p.buero ? `<small class="leise">Mit Büro-Zugang${p.admin ? ' (Admin)' : ''}</small>` : ''}
    </div>
    ${hinweisKarte()}
    ${modul('urlaub') ? urlaubKarte() : ''}
    ${modul('zeitkonto') && p.kontoZeigen ? stundenkontoHtml() : ''}
    ${modul('standort') ? `
      <label class="schalter">
        <span><b>Standort mitspeichern</b><small>Einmalig beim Arbeitsbeginn, freiwillig</small></span>
        <input type="checkbox" data-a="gps" ${S.gps ? 'checked' : ''}>
      </label>` : ''}
    <div class="block">
      <b>Übertragung</b>
      <p class="${n ? 'fehler' : 'leise'}">${n ? `Noch nicht übertragen: ${[
        [Object.keys(S.warten).length, 'ein Tag', 'Tage'], [nachweiseWartend(), 'ein Leistungsnachweis', 'Leistungsnachweise'],
      ].filter(([z]) => z).map(([z, eins, mehr]) => (z === 1 ? eins : `${z} ${mehr}`)).join(', ')}.${L.fehler ? ` ${esc(L.fehler)}` : L.offline ? ' Kein Netz.' : ''}` : 'Alles ist im Büro gespeichert.'}</p>
      ${n ? knopf('Jetzt übertragen', 'uebertragen') : ''}
    </div>
    <div class="block">
      <b>Als App auf dem Startbildschirm</b>
      <p class="leise klein">Android (Chrome): Menü ⋮ › „Zum Startbildschirm hinzufügen“ bzw. „App installieren“.<br>
      iPhone (Safari): Teilen-Symbol › „Zum Home-Bildschirm“.</p>
    </div>
    ${knopf('Abmelden', 'abmelden', 'rahmen')}`;
}

/** Hinweis zum Verfall des Resturlaubs, vom Büro erstellt. Bestätigen heißt: gelesen. */
function hinweisKarte() {
  const h = S.urlaubHinweis;
  if (!h || !modul('urlaub')) return '';
  const tage = String(h.rest).replace('.', ',');
  return `
    <div class="karte warnung">
      <b>Hinweis zu deinem Resturlaub aus ${h.jahr}</b>
      <p>Du hast aus ${h.jahr} noch ${tage} Urlaubstage, die weder genommen noch eingeplant sind. Bitte nimm sie bis spätestens
        31.03.${h.jahr + 1} und sprich die Termine mit dem Büro ab. Urlaub, den du bis dahin nicht nimmst, verfällt.
        Das gilt nicht, wenn du ihn wegen Krankheit nicht nehmen konntest.</p>
      ${knopf('Gelesen und verstanden', 'hinweisBestaetigen', 'fuellung', `data-jahr="${h.jahr}"`)}
    </div>`;
}

function urlaubKarte() {
  const U = L.urlaub;
  if (!U?.jahr) return `<div class="karte block"><b>Urlaub</b><p class="leise">${esc(L.urlaubFehler ?? (U ? 'Das Urlaubskonto beginnt später.' : 'Wird geladen …'))}</p></div>`;
  const u = U.jahr;
  const z = (x) => String(Math.round(x * 100) / 100).replace('.', ',');
  const zeile = (n, w, fett) => `<div class="kopfzeile ${fett ? 'fett' : ''}"><span>${esc(n)}</span><span>${w}</span></div>`;
  const heute = R.datumVon(Date.now());
  const kommend = Object.keys(R.ABWESENHEITEN).flatMap((art) => R.zeitraeume(U.abwesenheiten.filter((a) => a.art === art && a.datum >= heute).map((a) => a.datum))
    .map(([von, bis]) => ({ art, von, bis }))).sort((a, b) => (a.von < b.von ? -1 : 1)).slice(0, 8);
  return `
    <div class="karte block">
      <b>Urlaub ${u.jahr}</b>
      ${zeile('Anspruch', `${z(u.anspruch)} Tage`)}
      ${u.uebertrag ? zeile(`Rest aus ${u.jahr - 1}`, `${z(u.uebertrag)} Tage`) : ''}
      ${u.korrektur ? zeile('Korrektur vom Büro', `${z(u.korrektur)} Tage`) : ''}
      ${zeile('Genommen', `${u.genommen} Tage`)}
      ${u.geplant ? zeile('Eingeplant', `${u.geplant} Tage`) : ''}
      ${u.ausgezahlt ? zeile('Ausgezahlt', `${z(u.ausgezahlt)} Tage`) : ''}
      ${u.verfallen ? zeile('Verfallen', `${z(u.verfallen)} Tage`) : ''}
      ${zeile('Noch frei', `${z(u.rest)} Tage`, true)}
      ${u.verfaelltAm ? `<small class="fehler">${z(u.verfaelltAm)} Tage aus ${u.jahr - 1} verfallen am 31.03., wenn du sie bis dahin nicht nimmst.</small>` : ''}
      ${kommend.length ? `<small class="leise">Eingetragen: ${kommend.map((x) => `${esc(x.art)} ${x.von === x.bis ? R.datumKurz(x.von) : `${R.datumKurz(x.von)} – ${R.datumKurz(x.bis)}`}`).join(', ')}</small>` : ''}
      <small class="leise">Urlaub trägt das Büro ein. Bitte dort absprechen.</small>
    </div>`;
}

function stundenkontoHtml() {
  const k = L.konto;
  if (!k) return `<div class="karte block"><b>Stundenkonto</b><p class="leise">${esc(L.kontoFehler ?? 'Wird geladen …')}</p></div>`;
  const zeile = (n, w, fett) => `<div class="kopfzeile ${fett ? 'fett' : ''}"><span>${esc(n)}</span><span>${w}</span></div>`;
  const m = k.monat;
  return `
    <div class="karte block">
      <b>Stundenkonto</b>
      ${zeile('Stand Ende Vormonat', `${R.plusMinus(k.saldoVor)} Std.`)}
      ${zeile('Soll diesen Monat bisher', `${R.dezimal(m.soll)} Std.`)}
      ${zeile('Gearbeitet', `${R.dezimal(m.ist)} Std.`)}
      ${m.abgegolten ? zeile('Mit Gehalt abgegolten', `−${R.dezimal(m.abgegolten)} Std.`) : ''}
      ${m.ausgezahlt ? zeile('Ausgezahlt', `−${R.dezimal(m.ausgezahlt)} Std.`) : ''}
      ${m.korrekturen ? zeile('Korrektur vom Büro', `${R.plusMinus(m.korrekturen)} Std.`) : ''}
      ${zeile('Stand heute', `${R.plusMinus(k.saldo)} Std.`, true)}
      <small class="leise">Bis gestern, heute zählt nach Feierabend. Verbindlich ist die Abrechnung des Büros.</small>
      ${L.kontoFehler ? `<small class="fehler">${esc(L.kontoFehler)}</small>` : ''}
    </div>`;
}

// ---------------------------------------------------------------- Dialoge

/**
 * Ein Dialog besteht aus: titel, ok (Knopftext), felder() → HTML,
 * pruefen(form) → { fehler, unvollstaendig, vorschau, marke }, bestaetigen(form).
 */
function dialogOeffnen(d) {
  L.dialog = d;
  const el = $('#dialog');
  el.className = d.klasse ?? '';
  el.innerHTML = `
    <form class="formular">
      <h2>${esc(d.titel)}</h2>
      <div class="felder">${d.felder()}</div>
      <p class="marke-platz"></p>
      <div class="vorschau"></div>
      <p class="fehler dialogfehler" role="alert"></p>
      ${d.hinweis ? `<p class="leise klein">${esc(d.hinweis)}</p>` : ''}
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">${esc(d.abbrechen ?? 'Abbrechen')}</button>
        <button type="submit" class="fuellung ok">${esc(d.ok)}</button>
      </div>
    </form>`;
  el.showModal();
  d.nachOeffnen?.(el);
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
    const art = alt?.art ?? f.elements.art?.value ?? (modul('auftraege') ? 'auftrag' : 'pause');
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
    titel: alt ? 'Eintrag korrigieren' : modul('auftraege') ? 'Eintrag nachtragen' : 'Pause nachtragen',
    ok: 'Speichern',
    felder: () => `
      ${!alt && pausen() && modul('auftraege') ? `
        <div class="wahl">
          <label><input type="radio" name="art" value="auftrag" checked> Auftrag</label>
          <label><input type="radio" name="art" value="pause"> Pause</label>
        </div>` : ''}
      ${alt ? (alt.art === 'auftrag' ? auftragsFelder(alt.kunde, alt.taetigkeit) : '')
        : modul('auftraege') ? auftragsFelder() : ''}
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

// ---------------------------------------------------------------- Leistungsnachweis

const NACHWEIS_GRUENDE = ['Kunde nicht anwesend', 'Kunde verweigert Unterschrift', 'Sonstiges'];
const nachweisAn = () => modul('nachweis') && modul('auftraege')
  && !!(S.anmeldung?.person?.fotos || S.anmeldung?.person?.unterschrift);
const nachweisSchluessel = (datum, kunde) => `${datum}|${kunde}`;
const nachweiseWartend = () => Object.values(S.nachweise ?? {}).filter((n) => n.status === 'wartet').length;
const nachweisKunden = (tag) => [...new Set(tag.eintraege.filter((e) => e.art === 'auftrag' && e.kunde?.trim()).map((e) => e.kunde))];

function nachweisStatus(n) {
  if (!n) return 'noch keiner';
  if (n.status === 'wartet') return n.fehler ? `Nicht übertragen: ${n.fehler}` : 'gespeichert, wird übertragen';
  if (n.signiert === 'Kunde') return `unterschrieben von ${n.unterzeichner}`;
  if (n.signiert === 'Mitarbeiter') return 'vom Mitarbeiter signiert';
  return `${n.fotos || 0} ${n.fotos === 1 ? 'Foto' : 'Fotos'}, ohne Unterschrift`;
}

/** Kleine Liste unter den Einträgen: je Kunde ein Nachweis, freiwillig, ohne Pop-up. */
function nachweisListeHtml(tag) {
  if (!nachweisAn()) return '';
  const kunden = nachweisKunden(tag);
  if (!kunden.length) return '';
  return `
    <div class="karte liste nachweisliste">
      <div class="zeile still"><span class="links"><b>Leistungsnachweis</b><small>freiwillig, einer je Kunde und Tag</small></span></div>
      ${kunden.map((k) => {
        const n = S.nachweise?.[nachweisSchluessel(tag.datum, k)];
        const symbol = !n ? '✍' : n.status === 'wartet' ? '⏳' : '✓';
        return `<button type="button" class="zeile" data-a="nachweis" data-datum="${tag.datum}" data-kunde="${esc(k)}">
          <span class="links"><span class="name">${esc(k)}</span><small class="${n?.fehler ? 'fehler' : ''}">${esc(nachweisStatus(n))}</small></span>
          <span class="std nw-symbol ${n ? 'da' : ''}" aria-hidden="true">${symbol}</span></button>`;
      }).join('')}
    </div>`;
}

function nachweisFotosZeigen() {
  const box = $('#dialog .nw-fotos');
  if (!box || !L.nw) return;
  box.innerHTML = L.nw.fotos.map((f) => `
    <span class="nw-foto"><img src="data:image/jpeg;base64,${f.daten}" alt="Foto">
      <button type="button" class="nw-weg" data-a="nwFotoWeg" data-id="${f.id}" aria-label="Foto entfernen">✕</button></span>`).join('')
    + (L.nw.verkleinert ? '<span class="leise klein">Foto wird verkleinert …</span>' : '')
    + (!L.nw.fotos.length && !L.nw.verkleinert ? '<span class="leise klein">Noch keine Fotos.</span>' : '');
}

async function nachweisDialog(datum, kunde) {
  const tag = tagVon(datum);
  if (!tag) return;
  const person = S.anmeldung.person;
  const meta = S.nachweise?.[nachweisSchluessel(datum, kunde)];
  const alt = meta ? await NW.lesen(meta.id).catch(() => null) : null;
  const jetzt = Date.now();
  const eintraege = tag.eintraege.filter((e) => e.art === 'auftrag' && e.kunde === kunde);
  const zeiten = eintraege.map((e) => ({ beginn: e.beginn, ende: e.ende ?? R.stempel(jetzt) }));
  const dauer = eintraege.reduce((s, e) => s + R.eintragDauer(e, jetzt), 0);
  const taetigkeit = [...new Set(eintraege.map((e) => e.taetigkeit).filter(Boolean))].join(', ');
  L.nw = { fotos: alt ? [...alt.fotos] : [], modus: alt?.signiert === 'mitarbeiter' ? 'selbst' : 'kunde', feld: null, verkleinert: 0 };
  const grundAlt = alt?.grund ?? '';
  const grundWahl = NACHWEIS_GRUENDE.find((g) => grundAlt.startsWith(g)) ?? '';
  const zeile = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
  dialogOeffnen({
    titel: 'Leistungsnachweis', ok: 'Speichern', abbrechen: 'Überspringen', klasse: 'nachweis',
    felder: () => `
      <div class="nw-kopf">
        <b>${esc(firma.firmenname || firma.appName)}</b>
        <table class="nw-daten">
          ${zeile('Kunde', esc(kunde))}${zeile('Datum', esc(R.datumLang(datum)))}
          ${zeile('Zeiten', zeiten.map((z) => `${R.hm(z.beginn)}–${R.hm(z.ende)}`).join(', '))}
          ${zeile('Dauer', `${R.dezimal(dauer)} Std.`)}${zeile('Tätigkeit', esc(taetigkeit))}${zeile('Mitarbeiter', esc(person.name))}
        </table>
      </div>
      ${meta?.status === 'gespeichert' && !alt ? '<p class="warnung-text klein">Dieser Nachweis ist schon im Büro, aber nicht mehr auf diesem Handy. Speichern ersetzt ihn.</p>' : ''}
      <label class="feld"><span>Ausgeführte Arbeiten (optional)</span><textarea name="arbeiten" rows="3" autocapitalize="sentences">${esc(alt?.arbeiten ?? taetigkeit)}</textarea></label>
      ${person.fotos ? `
        <div class="block"><b>Fotos</b>
          <div class="nw-fotos"></div>
          <div class="nw-fotoknoepfe">
            <label class="knopf-klein">📷 Kamera<input type="file" accept="image/*" capture="environment" data-nwfoto hidden></label>
            <label class="knopf-klein">🖼 Galerie<input type="file" accept="image/*" multiple data-nwfoto hidden></label>
          </div>
        </div>` : ''}
      ${person.unterschrift ? `
        <div class="block nw-sig">
          <b>Unterschrift</b>
          <div class="nw-modus">
            <button type="button" class="chip" data-a="nwModus" data-modus="kunde">Kunde unterschreibt</button>
            <button type="button" class="chip" data-a="nwModus" data-modus="selbst">Selbst signieren</button>
          </div>
          <div data-nw="selbst">
            <label class="feld"><span>Grund</span><select name="grund"><option value="">bitte wählen</option>
              ${NACHWEIS_GRUENDE.map((g) => `<option ${g === grundWahl ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
            <label class="feld" data-nw="sonstiges"><span>Grund beschreiben</span><input name="grundText" value="${esc(grundWahl === 'Sonstiges' ? grundAlt.replace(/^Sonstiges:?\s*/, '') : '')}"></label>
            <p class="warnung-text klein">Eigene Unterschrift: Der Nachweis wird als „vom Mitarbeiter signiert“ gekennzeichnet und hat weniger Beweiskraft als die Unterschrift des Kunden.</p>
          </div>
          <p class="klein" data-nw="kunde">Mit Ihrer Unterschrift bestätigen Sie die oben genannten Arbeiten und Zeiten.</p>
          <canvas class="nw-canvas" aria-label="Feld zum Unterschreiben"></canvas>
          <div class="kopfzeile"><small class="leise">Mit dem Finger unterschreiben</small>
            <button type="button" class="text" data-a="nwSigLoeschen">Löschen</button></div>
          <div data-nw="kunde">${textFeld('unterzeichner', 'Name des Unterzeichners in Druckschrift', alt?.signiert === 'kunde' ? alt.unterzeichner : '', 'autocapitalize="words" autocomplete="off"')}</div>
        </div>` : ''}
      <p class="leise klein">Datenschutz: Name, Unterschrift und Fotos dienen nur dem Nachweis der Leistung und werden nach
        ${S.einstellungen?.nachweis?.aufbewahrung ?? 10} Jahren gelöscht. Das Stempeln läuft davon unabhängig weiter.</p>`,
    nachOeffnen: (el) => {
      const c = el.querySelector('.nw-canvas');
      if (c) L.nw.feld = NW.unterschriftsfeld(c, dialogPruefen, alt?.unterschrift || '');
      nachweisFotosZeigen();
    },
    pruefen: (f) => {
      const N = L.nw;
      f.querySelectorAll('[data-nw="kunde"]').forEach((x) => { x.hidden = N.modus !== 'kunde'; });
      f.querySelectorAll('[data-nw="selbst"]').forEach((x) => { x.hidden = N.modus !== 'selbst'; });
      f.querySelectorAll('[data-a="nwModus"]').forEach((b) => b.classList.toggle('gewaehlt', b.dataset.modus === N.modus));
      const sonst = f.querySelector('[data-nw="sonstiges"]');
      if (sonst) sonst.hidden = f.elements.grund?.value !== 'Sonstiges';
      const sig = N.feld && !N.feld.leer();
      if (N.verkleinert) return { unvollstaendig: true };
      if (sig && N.modus === 'kunde' && !f.elements.unterzeichner.value.trim()) {
        return { unvollstaendig: true, vorschau: '<p class="leise klein">Bitte den Namen des Unterzeichners eintragen.</p>' };
      }
      if (sig && N.modus === 'selbst' && (!f.elements.grund.value || (f.elements.grund.value === 'Sonstiges' && !f.elements.grundText.value.trim()))) {
        return { unvollstaendig: true, vorschau: '<p class="leise klein">Bitte den Grund für die eigene Unterschrift angeben.</p>' };
      }
      if (!sig && !N.fotos.length && !f.elements.arbeiten.value.trim()) return { unvollstaendig: true };
      return {};
    },
    bestaetigen: (f) => {
      const N = L.nw;
      const sig = N.feld && !N.feld.leer();
      const grund = N.modus === 'selbst' && sig
        ? (f.elements.grund.value === 'Sonstiges' ? `Sonstiges: ${f.elements.grundText.value.trim()}` : f.elements.grund.value) : '';
      const rec = {
        id: alt?.id ?? meta?.id ?? neueId(), datum, kunde, zeiten, dauer, taetigkeit,
        arbeiten: f.elements.arbeiten.value.trim(),
        unterzeichner: sig ? (N.modus === 'kunde' ? f.elements.unterzeichner.value.trim() : person.name) : '',
        signiert: sig ? (N.modus === 'selbst' ? 'mitarbeiter' : 'kunde') : '',
        grund, unterschrift: sig ? N.feld.png() : '', fotos: N.fotos,
        gesendet: (alt?.gesendet ?? []).filter((id) => N.fotos.some((x) => x.id === id)), status: 'wartet',
      };
      const schluessel = nachweisSchluessel(datum, kunde);
      NW.schreiben(rec).then(() => {
        S.nachweise = { ...S.nachweise, [schluessel]: { id: rec.id, status: 'wartet', signiert: '', unterzeichner: rec.unterzeichner, fotos: rec.fotos.length } };
        sichern();
        zeichnen();
        nachweiseSenden();
      }).catch((e) => melden(`Der Nachweis ließ sich auf dem Handy nicht speichern: ${e.message}`));
      L.nw = null;
      melden('Nachweis gespeichert.');
    },
  });
}

async function nachweisFotosHinzu(input) {
  const N = L.nw;
  if (!N) return;
  const dateien = [...input.files].slice(0, Math.max(0, 30 - N.fotos.length));
  input.value = '';
  N.verkleinert += dateien.length;
  nachweisFotosZeigen();
  dialogPruefen();
  for (const datei of dateien) {
    try {
      N.fotos.push({ id: neueId(), daten: await NW.verkleinern(datei) });
    } catch (e) {
      melden(e.message);
    }
    N.verkleinert--;
    if (L.nw === N) {
      nachweisFotosZeigen();
      dialogPruefen();
    }
  }
}

/** Wartende Nachweise übertragen: erst die Fotos einzeln, dann Unterschrift und Angaben. */
async function nachweiseSenden() {
  if (L.nwLaeuft || !S.anmeldung?.token || !nachweiseWartend()) return;
  L.nwLaeuft = true;
  try {
    for (const [schluessel, meta] of Object.entries(S.nachweise)) {
      if (meta.status !== 'wartet') continue;
      const n = await NW.lesen(meta.id);
      if (!n) {
        delete S.nachweise[schluessel];
        continue;
      }
      let fehler = null;
      for (const f of n.fotos) {
        if (n.gesendet.includes(f.id)) continue;
        const a = await senden({ aktion: 'nachweisFoto', token: S.anmeldung.token, nachweisId: n.id, fotoId: f.id, datum: n.datum, kunde: n.kunde, daten: f.daten });
        if (!a.ok) {
          if (a.abgemeldet) return abgemeldet();
          fehler = a.fehler;
          break;
        }
        n.gesendet.push(f.id);
        await NW.schreiben(n);
      }
      if (!fehler) {
        const a = await senden({
          aktion: 'nachweisSpeichern', token: S.anmeldung.token, nachweis: {
            id: n.id, datum: n.datum, kunde: n.kunde, zeiten: n.zeiten, dauer: n.dauer, taetigkeit: n.taetigkeit,
            arbeiten: n.arbeiten, unterzeichner: n.unterzeichner, signiert: n.signiert, grund: n.grund,
            unterschrift: n.unterschrift, fotos: n.fotos.map((f) => f.id), firma: firma.firmenname || firma.appName,
          },
        });
        if (a.ok) {
          n.status = 'gespeichert';
          await NW.schreiben(n);
          S.nachweise[schluessel] = { id: n.id, status: 'gespeichert', signiert: a.nachweis.signiert, unterzeichner: a.nachweis.unterzeichner, fotos: n.fotos.length };
        } else {
          if (a.abgemeldet) return abgemeldet();
          if (/noch nicht angekommen/.test(a.fehler)) {
            n.gesendet = [];
            await NW.schreiben(n);
          }
          fehler = a.fehler;
        }
      }
      if (fehler) S.nachweise[schluessel] = { ...meta, fehler };
      sichern();
    }
    L.offline = false;
  } catch (e) {
    // Ohne Netz oder bei einem unerwarteten Fehler: Der Nachweis bleibt auf dem Handy und wird später erneut gesendet.
    if (e instanceof Offline) L.offline = true;
    else console.error(e);
  } finally {
    L.nwLaeuft = false;
    sichern();
    zeichnen();
  }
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
  verlaufLaden: (d) => verlaufLaden(d.datum),
  nachweis: (d) => nachweisDialog(d.datum, d.kunde),
  nwModus: (d) => {
    if (!L.nw) return;
    L.nw.modus = d.modus;
    dialogPruefen();
  },
  nwSigLoeschen: () => L.nw?.feld?.loeschen(),
  nwFotoWeg: (d) => {
    if (!L.nw) return;
    L.nw.fotos = L.nw.fotos.filter((f) => f.id !== d.id);
    nachweisFotosZeigen();
    dialogPruefen();
  },
  hinweisBestaetigen: async (d) => {
    try {
      const a = await senden({ aktion: 'hinweisBestaetigen', token: S.anmeldung.token, jahr: Number(d.jahr) });
      if (!a.ok) {
        melden(a.fehler);
        return;
      }
      S.urlaubHinweis = null;
      sichern();
      melden('Danke, das Büro sieht deine Bestätigung.');
    } catch (e) {
      if (!(e instanceof Offline)) throw e;
      melden('Keine Verbindung. Bitte später noch einmal.');
    }
  },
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
    if (d.ansicht === 'konto') {
      kontoLaden();
      urlaubLaden();
    }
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

document.addEventListener('change', (ereignis) => {
  if (ereignis.target.matches('[data-nwfoto]')) nachweisFotosHinzu(ereignis.target);
  else if (ereignis.target.closest('#dialog')) dialogPruefen();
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
  NW.aufraeumen(heute()).catch(() => {});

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
