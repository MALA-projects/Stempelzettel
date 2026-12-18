// Büro-Seite: Live-Ansicht, Stunden auswerten und korrigieren, Mitarbeiter und Vorschlagslisten pflegen.
// Für den PC gedacht, funktioniert aber auch auf dem Handy.
import firma from './firma.js';
import * as R from './regeln.js';
import { senden, Offline, esc } from './verbindung.js';

const SPEICHER = 'stempelzettel.buero';
let B = lesen();
// Wer in der Handy-App schon mit Büro-Zugang angemeldet ist, muss sich hier nicht noch einmal anmelden.
if (!B.token) {
  try {
    const a = JSON.parse(localStorage.getItem('stempelzettel.v1'))?.anmeldung;
    if (a?.token && a.person?.buero) B = { token: a.token, person: a.person };
  } catch { /* nichts */ }
}

const L = {
  reiter: 'stunden', art: 'woche', versatz: 0, filter: '', ansicht: 'tage',
  daten: null, live: null, mitarbeiter: null, listen: null, einstellungen: null, umstellung: null,
  kontoMonat: null, konto: null,
  urlaub: null, urlaubJahr: null, planMonat: null, auswahl: null, erinnerung: 0,
  nwMonat: null, nwDaten: null, nwKunde: '', nwPerson: '', nwStatus: '', nwAuswahl: new Set(),
  markiert: '', exportMonat: null, exportFilter: '', exportVerlauf: false, export: null, exportEdit: null,
  laedt: false, fehler: null, meldung: null, anmeldeFehler: null, anmeldeName: null,
};

function lesen() {
  try {
    return JSON.parse(localStorage.getItem(SPEICHER)) || {};
  } catch {
    return {};
  }
}
const sichern = () => localStorage.setItem(SPEICHER, JSON.stringify(B));
const $ = (sel) => document.querySelector(sel);
const heute = () => R.datumVon(Date.now());
// Woran ein Mitarbeiter hängt, vom Server vergeben: Personalnummer (vor der Umstellung Nummer und Name).
const schluessel = (p) => p.id;
const modul = (name) => L.einstellungen?.module?.[name] ?? !['zeitkonto', 'urlaub', 'urlaubsplaner', 'lohnexport', 'nachweis'].includes(name);
const land = () => L.einstellungen?.bundesland ?? 'NW';
const WT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const neueId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------------------------------------------------------------- Verbindung

async function rufe(nutzlast) {
  try {
    const antwort = await senden({ ...nutzlast, token: B.token });
    if (!antwort.ok && antwort.abgemeldet) {
      B = {};
      sichern();
      zeichnen(true);
    }
    return antwort;
  } catch (e) {
    if (e instanceof Offline) return { ok: false, fehler: 'Keine Verbindung zum Google-Skript. Bitte später noch einmal.' };
    throw e;
  }
}

async function anmelden(name, pin) {
  L.anmeldeName = name;
  L.anmeldeFehler = null;
  const antwort = await rufe({ aktion: 'anmelden', name, pin });
  if (!antwort.ok) {
    L.anmeldeFehler = antwort.fehler;
  } else if (!antwort.person.buero) {
    L.anmeldeFehler = 'Diese Seite ist nur für Mitarbeiter mit Büro-Zugang. Das lässt sich im Blatt „Mitarbeiter“ einstellen.';
    senden({ aktion: 'abmelden', token: antwort.token }).catch(() => {});
  } else {
    B = { token: antwort.token, person: antwort.person };
    L.einstellungen = antwort.einstellungen;
    sichern();
    laden();
  }
  zeichnen(true);
}

function abmelden() {
  const app = JSON.parse(localStorage.getItem('stempelzettel.v1') || '{}');
  // Gehört die Anmeldung zur Handy-App, bleibt sie dort bestehen.
  if (app.anmeldung?.token !== B.token) senden({ aktion: 'abmelden', token: B.token }).catch(() => {});
  B = {};
  sichern();
  zeichnen(true);
}

/** Lädt, was der aktuelle Reiter braucht. */
async function laden() {
  if (!B.token) return;
  L.laedt = true;
  zeichnen();
  let antwort;
  // Einmal zu Beginn und auf den Reitern, die es brauchen: eigene Rechte, Module, Vorschlagslisten.
  if (!L.einstellungen || !L.listen || ['listen', 'einstellungen'].includes(L.reiter)) {
    antwort = await rufe({ aktion: 'laden' });
    if (antwort.ok) {
      L.listen = antwort.listen;
      L.einstellungen = antwort.einstellungen;
      B.person = antwort.person;
      sichern();
    }
    if (!B.token) return;
    if (antwort.ok && !antwort.person.buero) {
      B = {};
      sichern();
      L.anmeldeFehler = 'Diese Seite ist nur für Mitarbeiter mit Büro-Zugang.';
      zeichnen(true);
      return;
    }
  }
  if (!reiterListe().some(([id]) => id === L.reiter)) L.reiter = 'stunden';
  if (L.reiter === 'live') {
    antwort = await rufe({ aktion: 'live' });
    if (antwort.ok) L.live = antwort;
  } else if (L.reiter === 'stunden') {
    const z = zeitraum();
    antwort = await rufe({ aktion: 'auswertung', von: z.von, bis: z.bis });
    if (antwort.ok) L.daten = { ...antwort, von: z.von, bis: z.bis };
  } else if (L.reiter === 'zeitkonto') {
    antwort = await kontoLaden();
  } else if (L.reiter === 'urlaub' || L.reiter === 'planer') {
    antwort = await urlaubLaden();
  } else if (L.reiter === 'export') {
    antwort = await exportLaden();
  } else if (L.reiter === 'nachweise') {
    antwort = await nachweiseLaden();
  } else if (L.reiter === 'mitarbeiter') {
    antwort = await rufe({ aktion: 'mitarbeiter' });
    if (antwort.ok) {
      L.mitarbeiter = antwort.mitarbeiter;
      L.umstellung = antwort.umstellung;
    }
  }
  L.laedt = false;
  L.fehler = antwort && !antwort.ok ? antwort.fehler : null;
  zeichnen();
  // Erinnerung an den Hinweis zum Verfall auch auf den anderen Reitern
  if (modul('urlaub') && L.einstellungen?.urlaub?.verfall && !L.urlaub && !laden.erinnerungGeladen && erinnerungFaellig()) {
    laden.erinnerungGeladen = true;
    const a = await rufe({ aktion: 'urlaub' });
    if (a.ok) {
      L.urlaub = a;
      zeichnen();
    }
  }
}

function melden(text) {
  L.meldung = text;
  zeichnen();
  clearTimeout(melden.zeit);
  melden.zeit = setTimeout(() => {
    L.meldung = null;
    zeichnen();
  }, 4000);
}

// ---------------------------------------------------------------- Zeitraum

function zeitraum() {
  const h = heute();
  if (L.art === 'woche') {
    const von = R.tagePlus(R.montagVon(h), 7 * L.versatz);
    const bis = R.tagePlus(von, 6);
    return { von, bis, titel: `KW ${R.kalenderwoche(von)}: ${R.datumKurz(von)} – ${R.datumDe(bis)}` };
  }
  const [j, m] = h.split('-').map(Number);
  const erster = new Date(j, m - 1 + L.versatz, 1, 12);
  const letzter = new Date(j, m + L.versatz, 0, 12);
  return {
    von: R.datumVon(erster.getTime()),
    bis: R.datumVon(letzter.getTime()),
    titel: erster.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }),
  };
}

function tageZwischen(von, bis) {
  const tage = [];
  for (let d = von; d <= bis; d = R.tagePlus(d, 1)) tage.push(d);
  return tage;
}

/** Mitarbeiter, die im Zeitraum Tage haben oder aktiv sind, nach Name sortiert. */
function leuteImZeitraum() {
  const leute = new Map();
  for (const m of L.daten.mitarbeiter) if (m.aktiv) leute.set(schluessel(m), m);
  for (const t of L.daten.tage) if (!leute.has(schluessel(t))) leute.set(schluessel(t), { id: t.id, name: t.name, personalnummer: t.personalnummer, aktiv: false });
  return [...leute.values()]
    .filter((p) => !L.filter || schluessel(p) === L.filter)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

const tagVon = (p, datum) => L.daten.tage.find((t) => schluessel(t) === schluessel(p) && t.tag.datum === datum)?.tag ?? null;
/** Filter "nur Nachträge/korrigiert": ausgeblendete Tage bleiben belegt, sind aber nicht anklickbar. */
const ausgeblendet = (tag) => !!(tag && L.markiert && !(L.markiert === 'N' ? R.hatNachtrag(tag) : R.hatKorrektur(tag)));
/** Arbeitszeit eines Tages. Mit Arbeitszeitkonto nach Rundung und gesetzlicher Pause. */
const stunden = (tag, p) => (modul('zeitkonto') ? R.istTag(tag, p, Date.now()).ist : R.arbeitszeit(tag, tag.ende ?? Date.now()));

// ---------------------------------------------------------------- Anzeige

function zeichnen(auchFormular = false) {
  const app = $('#app');
  if (!B.token) {
    if (auchFormular || !$('#anmelden')) app.innerHTML = anmeldeHtml();
    return;
  }
  const reiter = reiterListe();
  if (!reiter.some(([id]) => id === L.reiter)) L.reiter = 'stunden';
  let inhalt = '';
  if (L.reiter === 'live') inhalt = liveHtml();
  else if (L.reiter === 'stunden') inhalt = stundenHtml();
  else if (L.reiter === 'mitarbeiter') inhalt = mitarbeiterHtml();
  else if (L.reiter === 'zeitkonto') inhalt = kontoHtml();
  else if (L.reiter === 'urlaub') inhalt = urlaubHtml();
  else if (L.reiter === 'planer') inhalt = planerHtml();
  else if (L.reiter === 'export') inhalt = exportHtml();
  else if (L.reiter === 'nachweise') inhalt = nachweiseHtml();
  else if (L.reiter === 'einstellungen') inhalt = einstellungenHtml();
  else inhalt = listenHtml();
  // Eingaben in Tabellen nicht verlieren, wenn nur die Meldung oder der Ladezustand wechselt.
  const scroll = window.scrollY;
  app.innerHTML = `
    <header class="bkopf">
      <h1>${esc(firma.firmenname || firma.appName)} · Büro</h1>
      <nav>${reiter.map(([id, name]) => `<button type="button" data-a="reiter" data-reiter="${id}" class="${L.reiter === id ? 'aktiv' : ''}">${name}</button>`).join('')}</nav>
      <span class="wer">${esc(B.person.name)} · <button type="button" class="text" data-a="abmelden">Abmelden</button> · <a href="./">Zur App</a></span>
    </header>
    <main class="bmain">
      ${L.fehler ? `<p class="fehler">${esc(L.fehler)}</p>` : ''}
      ${L.reiter !== 'urlaub' ? erinnerungHtml() : ''}
      ${inhalt}
    </main>
    ${L.meldung ? `<div class="meldung" role="status">${esc(L.meldung)}</div>` : ''}`;
  window.scrollTo(0, scroll);
}

/** Welche Reiter es gibt, hängt von den Modulen und den eigenen Rechten ab. */
function reiterListe() {
  return [
    ...(modul('live') ? [['live', 'Live']] : []),
    ['stunden', 'Stunden'],
    ...(modul('zeitkonto') ? [['zeitkonto', 'Zeitkonto']] : []),
    ...(modul('urlaub') ? [['urlaub', 'Urlaub']] : []),
    ...(modul('urlaubsplaner') ? [['planer', 'Urlaubsplaner']] : []),
    ...(modul('lohnexport') ? [['export', 'Lohnexport']] : []),
    ...(modul('nachweis') ? [['nachweise', 'Leistungsnachweise']] : []),
    ['mitarbeiter', 'Mitarbeiter'],
    ...(modul('auftraege') ? [['listen', 'Kunden & Tätigkeiten']] : []),
    ...(B.person?.admin ? [['einstellungen', 'Einstellungen']] : []),
  ];
}

function anmeldeHtml() {
  return `
    <form id="anmelden" class="anmelden">
      <h1>${esc(firma.firmenname || firma.appName)} · Büro</h1>
      <p class="leise">Anmelden mit Name und PIN. Nur für Mitarbeiter mit Büro-Zugang.</p>
      <label class="feld"><span>Name</span><input name="name" autocomplete="username" value="${esc(L.anmeldeName ?? '')}" required></label>
      <label class="feld"><span>PIN</span><input name="pin" type="password" inputmode="numeric" autocomplete="current-password" required></label>
      ${L.anmeldeFehler ? `<p class="fehler">${esc(L.anmeldeFehler)}</p>` : ''}
      <button class="gross fuellung">Anmelden</button>
    </form>`;
}

const ladezeile = () => (L.laedt ? '<span class="leise">Lädt …</span>' : '<button type="button" class="text" data-a="neuLaden">Aktualisieren</button>');

function liveHtml() {
  const live = L.live;
  if (!live) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const reihenfolge = { problem: 0, arbeitet: 1, pause: 2, fertig: 3, aus: 4 };
  const leute = live.leute.map((p) => ({ p, ...R.liveStatus(p.tag, live.heute) }))
    .sort((a, b) => reihenfolge[a.art] - reihenfolge[b.art] || a.p.name.localeCompare(b.p.name, 'de'));
  const da = leute.filter((x) => x.art === 'arbeitet' || x.art === 'pause').length;
  return `
    <div class="leiste"><h2>Heute im Einsatz</h2><span class="leise">${da} von ${leute.length} eingestempelt · Stand ${R.hm(live.jetzt)} Uhr</span>${ladezeile()}</div>
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th></th><th>Mitarbeiter</th><th>Gerade</th><th>Beginn</th><th class="zahl">Stunden heute</th><th>Zuletzt gemeldet</th></tr></thead>
      <tbody>${leute.map(({ p, art, text }) => `
        <tr><td><span class="punkt ${art}"></span></td><td>${esc(p.name)}</td><td>${esc(text)}</td>
          <td>${p.tag ? `${R.hm(p.tag.beginn)} Uhr` : ''}</td>
          <td class="zahl">${p.tag ? R.dezimal(R.arbeitszeit(p.tag, p.tag.ende ?? Math.max(Date.now(), p.empfangen ?? 0))) : ''}</td>
          <td>${p.empfangen ? `${R.hm(p.empfangen)} Uhr` : ''}</td></tr>`).join('')}</tbody>
    </table></div>
    <p class="leise klein">Wird alle 30 Sekunden aktualisiert. Neue Stempel erscheinen, sobald das Handy des Mitarbeiters Netz hat.</p>`;
}

function stundenHtml() {
  const z = zeitraum();
  const kopf = `
    <div class="leiste">
      <div class="gruppe">
        <button type="button" class="${L.art === 'woche' ? 'gewaehlt' : ''}" data-a="art" data-art="woche">Woche</button>
        <button type="button" class="${L.art === 'monat' ? 'gewaehlt' : ''}" data-a="art" data-art="monat">Monat</button>
      </div>
      <button type="button" class="rund" data-a="blaettern" data-schritt="-1" aria-label="Zurück">‹</button>
      <b class="zeitraum">${esc(z.titel)}</b>
      <button type="button" class="rund" data-a="blaettern" data-schritt="1" aria-label="Weiter" ${L.versatz >= 0 ? 'disabled' : ''}>›</button>
      ${L.versatz < 0 ? '<button type="button" class="text" data-a="blaettern" data-schritt="0">Heute</button>' : ''}
      <select data-a="filter" aria-label="Mitarbeiter">
        <option value="">Alle Mitarbeiter</option>
        ${(L.daten?.mitarbeiter ?? []).map((m) => `<option value="${esc(schluessel(m))}" ${L.filter === schluessel(m) ? 'selected' : ''}>${esc(m.name)}${m.aktiv ? '' : ' (inaktiv)'}</option>`).join('')}
      </select>
      ${modul('auftraege') ? `<div class="gruppe">
        <button type="button" class="${L.ansicht === 'tage' ? 'gewaehlt' : ''}" data-a="ansicht" data-ansicht="tage">Tage</button>
        <button type="button" class="${L.ansicht === 'kunden' ? 'gewaehlt' : ''}" data-a="ansicht" data-ansicht="kunden">Je Kunde</button>
      </div>` : ''}
      <select data-a="markiert" aria-label="Nur bestimmte Tage">
        <option value="">Alle Tage</option>
        <option value="N" ${L.markiert === 'N' ? 'selected' : ''}>Nur mit Nachträgen</option>
        <option value="K" ${L.markiert === 'K' ? 'selected' : ''}>Nur korrigierte</option>
      </select>
      ${ladezeile()}
      <span class="rechts">
        <button type="button" class="text" data-a="exportTage">Tage als CSV</button>
        <button type="button" class="text" data-a="exportEinzeln">Einzelnachweis als CSV</button>
      </span>
    </div>`;
  if (!L.daten || L.daten.von !== z.von || L.daten.bis !== z.bis) return kopf + `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  if (L.ansicht === 'kunden' && modul('auftraege')) return kopf + kundenHtml();
  return kopf + (L.filter ? einzelHtml(z) : matrixHtml(z)) + `
    <p class="leise klein legende"><span class="zelle offen">offen</span> noch nicht abgeschlossen ·
      <span class="mk">N</span> enthält Nachträge · <span class="mk">K</span> korrigiert · <span class="zelle ft">FT</span> Feiertag ·
      ${modul('urlaub') ? `${Object.entries(R.ABWESENHEITEN).map(([n, a]) => `<span class="zelle abw abw-${a.kurz}">${a.kurz}</span> ${n}`).join(' · ')} ·` : ''}
      Auf einen Tag klicken zum Ansehen und Korrigieren, auf ein leeres Feld zum Nachtragen.</p>`;
}

/** Abwesenheit eines Mitarbeiters an einem Tag laut Stundenansicht, z. B. "Urlaub". */
const abwVon = (p, datum, quelle = L.daten) => (modul('urlaub') ? quelle?.abwesenheiten?.find((a) => a.personalnummer === p.personalnummer && a.datum === datum)?.art ?? null : null);
const kurz = (art) => R.ABWESENHEITEN[art]?.kurz ?? 'S';
const abwKnopf = (p, datum, art, extra = '') => `<button type="button" class="zelle abw abw-${kurz(art)} ${extra}" data-a="abwOeffnen" data-pnr="${esc(p.personalnummer)}" data-datum="${datum}" title="${esc(art)}">${kurz(art)}</button>`;

function zelleHtml(p, datum, tag) {
  if (ausgeblendet(tag)) return '<span class="zelle aus" title="ausgeblendet (Filter)">·</span>';
  const abw = abwVon(p, datum);
  if (!tag && abw) return abwKnopf(p, datum, abw);
  if (!tag) {
    if (!R.beschaeftigt(p, datum)) return '<span class="zelle aus" title="Nicht beschäftigt">–</span>';
    const ft = R.feiertag(datum, land());
    if (datum > heute()) return `<span class="zelle ${ft ? 'ft' : ''}" title="${esc(ft ?? '')}">${ft ? 'FT' : ''}</span>`;
    return `<button type="button" class="zelle leer ${ft ? 'ft' : ''}" data-a="tagAnlegen" data-person="${esc(schluessel(p))}" data-datum="${datum}"
      title="${ft ? `${esc(ft)}, ` : ''}Tag nachtragen">${ft ? 'FT' : '·'}</button>`;
  }
  const nachgetragen = tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen);
  const korrigiert = tag.korrigiert || tag.eintraege.some((e) => e.korrigiert);
  const titel = [`${R.hm(tag.beginn)} – ${tag.ende ? R.hm(tag.ende) : 'offen'}`, ...R.jeKunde(tag, tag.ende ?? Date.now()).map(([k, ms]) => `${k}: ${R.dezimal(ms)}`)].join('\n');
  return `<button type="button" class="zelle ${R.istOffen(tag) ? 'offen' : ''}" data-a="tagOeffnen" data-person="${esc(schluessel(p))}" data-datum="${datum}" title="${esc(titel)}">
    ${R.dezimal(stunden(tag, p))}${abw ? `<span class="mk abw-${kurz(abw)}" title="${esc(abw)}">${kurz(abw)}</span>` : ''}${nachgetragen ? '<span class="mk">N</span>' : ''}${korrigiert ? '<span class="mk">K</span>' : ''}</button>`;
}

function matrixHtml(z) {
  const tage = tageZwischen(z.von, z.bis);
  const leute = leuteImZeitraum();
  const spalten = tage.map(() => 0);
  let gesamt = 0;
  const zeilen = leute.map((p) => {
    let summe = 0;
    const zellen = tage.map((d, i) => {
      const tag = tagVon(p, d);
      if (tag) {
        summe += stunden(tag, p);
        spalten[i] += stunden(tag, p);
      }
      return `<td class="${frei(d) ? 'we' : ''}">${zelleHtml(p, d, tag)}</td>`;
    }).join('');
    gesamt += summe;
    return `<tr><th class="name">${esc(p.name)}${p.aktiv ? '' : ' <small>(inaktiv)</small>'}</th>${zellen}<td class="zahl summe">${R.dezimal(summe)}</td></tr>`;
  }).join('');
  return `
    <div class="tabellenrahmen"><table class="tabelle matrix">
      <thead><tr><th class="name">Mitarbeiter</th>${tage.map((d) => `<th class="${frei(d) ? 'we' : ''} ${d === heute() ? 'heute' : ''}" title="${esc(R.feiertag(d, land()) ?? '')}">${R.wochentag(d).slice(0, 2)}<br>${R.datumKurz(d)}</th>`).join('')}<th class="zahl">Summe</th></tr></thead>
      <tbody>${zeilen || `<tr><td colspan="${tage.length + 2}" class="leise">Keine Mitarbeiter.</td></tr>`}</tbody>
      <tfoot><tr><th class="name">Summe</th>${spalten.map((ms, i) => `<td class="zahl ${frei(tage[i]) ? 'we' : ''}">${ms ? R.dezimal(ms) : ''}</td>`).join('')}<td class="zahl summe">${R.dezimal(gesamt)}</td></tr></tfoot>
    </table></div>`;
}

const wochenende = (d) => ['Samstag', 'Sonntag'].includes(R.wochentag(d));
const frei = (d) => wochenende(d) || !!R.feiertag(d, land());

/** Ein Mitarbeiter: jeder Tag als Zeile, wie ein Stundenzettel. */
function einzelHtml(z) {
  const p = leuteImZeitraum()[0];
  if (!p) return '<p class="leise">Keine Daten.</p>';
  const konto = modul('zeitkonto') && p.wochenstunden != null;
  const kontoTage = konto ? kontoKontext(p) : null;
  let summe = 0;
  let pausen = 0;
  let sollSumme = 0;
  let diffSumme = 0;
  const leer = konto ? 9 : 7;
  const sollZelle = (d, ist) => {
    if (!konto) return '';
    const t = R.kontoSpanne(d, d, kontoTage);
    sollSumme += t.soll;
    diffSumme += t.soll || ist != null ? t.diff : 0;
    return `<td class="zahl">${t.soll ? R.dezimal(t.soll) : ''}</td><td class="zahl ${t.diff < 0 ? 'minus' : ''}">${t.soll || t.ist ? R.plusMinus(t.diff) : ''}</td>`;
  };
  const zeilen = tageZwischen(z.von, z.bis).map((d) => {
    const tag = tagVon(p, d);
    if (ausgeblendet(tag)) return '';
    const abw = abwVon(p, d);
    if (!tag && abw) {
      return `<tr><td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td colspan="4">${abwKnopf(p, d, abw, 'klein')} ${esc(abw)}</td>${konto ? sollZelle(d, 0) : ''}<td colspan="3"></td></tr>`;
    }
    if (!tag) {
      if (wochenende(d) || !R.beschaeftigt(p, d)) return '';
      const ft = R.feiertag(d, land());
      if (ft) return `<tr class="leise"><td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td colspan="${leer}">${esc(ft)}</td></tr>`;
      const soll = konto ? sollZelle(d, null) : '';
      return `<tr class="leise"><td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td colspan="4">${d <= heute()
        ? `<button type="button" class="text" data-a="tagAnlegen" data-person="${esc(schluessel(p))}" data-datum="${d}">Tag nachtragen</button>` : ''}</td>${soll}<td colspan="3"></td></tr>`;
    }
    const ende = tag.ende ?? Date.now();
    const it = R.istTag(tag, p, Date.now());
    const pause = konto || modul('zeitkonto') ? it.pause + it.zusatz : R.pausenzeit(tag, ende);
    const arbeit = stunden(tag, p);
    summe += arbeit;
    pausen += pause;
    const hinweise = [R.istOffen(tag) ? 'offen' : '', tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen) ? 'Nachträge' : '',
      tag.korrigiert || tag.eintraege.some((e) => e.korrigiert) ? 'korrigiert' : '',
      modul('zeitkonto') && it.zusatz ? `gesetzl. Pause +${Math.round(it.zusatz / 60e3)} Min.` : '',
      modul('zeitkonto') && p.rundung && (it.beginn !== tag.beginn || (tag.ende && it.ende !== tag.ende))
        ? `gerundet ${R.hm(it.beginn)}–${tag.ende ? R.hm(it.ende) : ''}` : ''].filter(Boolean).join(', ');
    return `<tr class="klickbar" data-a="tagOeffnen" data-person="${esc(schluessel(p))}" data-datum="${d}">
      <td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td>${R.hm(tag.beginn)}</td><td>${tag.ende ? R.hm(tag.ende) : '–'}</td>
      <td class="zahl">${R.dezimal(pause)}</td><td class="zahl"><b>${R.dezimal(arbeit)}</b></td>${sollZelle(d, arbeit)}
      <td>${R.jeKunde(tag, ende).map(([k, ms]) => `${esc(k)} ${R.dezimal(ms)}`).join(' · ')}</td>
      <td>${esc(hinweise)}</td><td>${esc(tag.bemerkung)}</td></tr>`;
  }).join('');
  return `
    <h2>${esc(p.name)}${p.personalnummer ? ` <small class="leise">Nr. ${esc(p.personalnummer)}</small>` : ''}</h2>
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Tag</th><th>Beginn</th><th>Ende</th><th class="zahl">Pause</th><th class="zahl">Arbeitszeit</th>
        ${konto ? '<th class="zahl">Soll</th><th class="zahl">+/−</th>' : ''}<th>Aufträge</th><th>Hinweise</th><th>Bemerkung</th></tr></thead>
      <tbody>${zeilen}</tbody>
      <tfoot><tr><th colspan="3">Summe</th><td class="zahl">${R.dezimal(pausen)}</td><td class="zahl summe">${R.dezimal(summe)}</td>
        ${konto ? `<td class="zahl">${R.dezimal(sollSumme)}</td><td class="zahl summe ${diffSumme < 0 ? 'minus' : ''}">${R.plusMinus(diffSumme)}</td>` : ''}<td colspan="3"></td></tr></tfoot>
    </table></div>
    ${konto ? `<p class="leise klein">Soll und +/− zählen ab Beginn des Stundenkontos (${R.datumDe(L.einstellungen.kontobeginn)}) und erst für abgeschlossene Tage.
      ${p.ueberstunden === false ? 'Überstunden sind bei diesem Mitarbeiter nicht erlaubt: Ein Plus wird im Konto nicht angerechnet.' : ''}
      Den Saldo zeigt der Reiter Zeitkonto.</p>` : ''}`;
}

/** Was regeln.js für das Konto eines Mitarbeiters braucht, aus den Tagen der Stundenansicht. */
function kontoKontext(p, quelle = L.daten) {
  const tage = new Map(quelle.tage.filter((t) => schluessel(t) === schluessel(p)).map((t) => [t.tag.datum, t.tag]));
  const abwesenheiten = new Map((quelle.abwesenheiten ?? []).filter((a) => a.personalnummer === p.personalnummer).map((a) => [a.datum, a.art]));
  return { person: p, tage, abwesenheiten, land: land(), heute: heute(), kontobeginn: L.einstellungen?.kontobeginn || null, jetzt: Date.now() };
}

/** Stunden je Kunde und Mitarbeiter. */
function kundenHtml() {
  const leute = leuteImZeitraum();
  const tabelle = new Map(); // kunde -> Map(person -> ms)
  const plus = (kunde, p, ms) => {
    if (!tabelle.has(kunde)) tabelle.set(kunde, new Map());
    const zeile = tabelle.get(kunde);
    zeile.set(schluessel(p), (zeile.get(schluessel(p)) ?? 0) + ms);
  };
  for (const p of leute) {
    for (const { tag } of L.daten.tage.filter((t) => schluessel(t) === schluessel(p))) {
      const ende = tag.ende ?? Date.now();
      for (const [kunde, ms] of R.jeKunde(tag, ende)) plus(kunde, p, ms);
      const rest = R.ohneAuftrag(tag, ende);
      if (rest > 0) plus('(ohne Auftrag)', p, rest);
    }
  }
  const summe = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const zeilen = [...tabelle].sort((a, b) => (a[0] === '(ohne Auftrag)') - (b[0] === '(ohne Auftrag)') || summe(b[1]) - summe(a[1]));
  const gezeigt = leute.filter((p) => zeilen.some(([, m]) => m.has(schluessel(p))));
  if (!zeilen.length) return '<p class="leise">Keine Aufträge im Zeitraum.</p>';
  return `
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Kunde / Auftrag</th>${gezeigt.map((p) => `<th class="zahl">${esc(p.name)}</th>`).join('')}<th class="zahl">Summe</th></tr></thead>
      <tbody>${zeilen.map(([kunde, m]) => `<tr><td>${esc(kunde)}</td>${gezeigt.map((p) => `<td class="zahl">${m.has(schluessel(p)) ? R.dezimal(m.get(schluessel(p))) : ''}</td>`).join('')}<td class="zahl summe">${R.dezimal(summe(m))}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

function mitarbeiterHtml() {
  if (!L.mitarbeiter) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const ja = (w) => (w ? '✓' : '');
  const zeilen = [...L.mitarbeiter].sort((a, b) => (b.aktiv - a.aktiv) || a.name.localeCompare(b.name, 'de')).map((m) => {
    const soll = m.wochenstunden != null ? m.wochenstunden / (m.arbeitstage.length || 5) : null;
    return `
    <tr class="klickbar ${m.aktiv ? '' : 'inaktiv'}" data-a="mitarbeiterOeffnen" data-zeile="${m.zeile}">
      <td><b>${esc(m.name)}</b></td><td>${esc(m.personalnummer) || '<span class="fehler">fehlt</span>'}</td>
      <td class="mitte">${ja(m.aktiv)}</td><td class="mitte">${ja(m.buero)}</td><td class="mitte">${ja(m.admin)}</td>
      <td>${m.eintritt ? R.datumDe(m.eintritt) : ''}</td><td>${m.austritt ? R.datumDe(m.austritt) : ''}</td>
      <td class="zahl">${m.wochenstunden != null ? R.dezimal(m.wochenstunden * 3600e3) : ''}</td>
      <td>${m.arbeitstage.map((t) => WT[t - 1]).join(' ')}</td>
      <td class="zahl">${soll != null ? R.dezimal(soll * 3600e3) : ''}</td>
      ${modul('urlaub') ? `<td class="zahl">${m.urlaubstage ?? `<span class="leise">${4 * Math.min(m.arbeitstage.length || 5, 6)}</span>`}</td>` : ''}
      ${modul('zeitkonto') ? `<td class="klein">${esc([m.pauseStempeln ? '' : 'Pause autom.', m.ueberstunden ? '' : 'keine Überst.',
        m.rundung ? `Rundung ${m.rundung}` : '', m.abgeltung ? `abgeg. ${R.dezimal(m.abgeltungStunden * 3600e3)}/${m.abgeltung}` : '',
        m.kontoZeigen ? 'App' : ''].filter(Boolean).join(' · '))}</td>` : ''}
    </tr>`;
  }).join('');
  return `
    <div class="leiste"><h2>Mitarbeiter</h2>
      <button type="button" class="klein-knopf" data-a="mitarbeiterOeffnen" data-zeile="">+ Neuer Mitarbeiter</button>${ladezeile()}</div>
    ${L.umstellung ? `<p class="warnung-text">Die Stunden werden noch über Name und Personalnummer zugeordnet. Sobald jeder
      Mitarbeiter eine eigene Personalnummer hat, stellt das System von selbst auf die Personalnummer um. Danach sind
      Namensänderungen kein Problem mehr. Noch offen: ${esc(L.umstellung)}</p>` : ''}
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Name</th><th>Personalnr.</th><th class="mitte">Aktiv</th><th class="mitte">Büro</th><th class="mitte">Admin</th>
        <th>Eintritt</th><th>Austritt</th><th class="zahl">Std./Woche</th><th>Arbeitstage</th><th class="zahl">Soll/Tag</th>${modul('urlaub') ? '<th class="zahl">Urlaub</th>' : ''}${modul('zeitkonto') ? '<th>Zeitkonto</th>' : ''}</tr></thead>
      <tbody>${zeilen}</tbody>
    </table></div>
    <ul class="leise klein hinweise">
      <li>Zum Bearbeiten auf einen Mitarbeiter klicken.</li>
      <li>Neue PINs haben 6 Ziffern. Ältere 4-stellige gelten weiter, bis sie geändert werden. Wird die PIN geändert, ist der Mitarbeiter auf allen Geräten abgemeldet, z. B. bei einem verlorenen Handy.</li>
      <li><b>Büro</b>: sieht diese Seite. <b>Admin</b>: darf zusätzlich Module und Einstellungen ändern. <b>Aktiv</b> aus: kann sich nicht mehr anmelden, seine Stunden bleiben erhalten.</li>
      <li>${L.umstellung ? 'Den Namen bis zur Umstellung nur bei Tippfehlern ändern.' : 'Die Stunden hängen an der Personalnummer. Namen dürfen sich ändern, z. B. nach einer Heirat.'}</li>
    </ul>`;
}

function mitarbeiterDialog(zeile) {
  const m = L.mitarbeiter.find((x) => String(x.zeile) === String(zeile)) ?? null;
  const ichAdmin = !!B.person?.admin;
  const tage = m?.arbeitstage ?? [1, 2, 3, 4, 5];
  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular breit-dialog">
      <h2>${m ? esc(m.name) : 'Neuer Mitarbeiter'}</h2>
      <div class="raster">
        <label class="feld"><span>Name</span><input name="name" value="${esc(m?.name)}" autocomplete="off"></label>
        <label class="feld"><span>Personalnummer</span><input name="personalnummer" value="${esc(m?.personalnummer)}" autocomplete="off"></label>
        <label class="feld"><span>PIN</span><div class="pinfeld"><input name="pin" value="${esc(m?.pin ?? zufallsPin())}" inputmode="numeric" maxlength="20" autocomplete="off">
          <button type="button" class="text" data-a="pinNeu" title="Neue PIN würfeln">neu</button></div></label>
      </div>
      <fieldset><legend>Zugang</legend>
        <label class="haken"><input type="checkbox" name="aktiv" ${!m || m.aktiv ? 'checked' : ''}> Aktiv, kann sich anmelden</label>
        <label class="haken"><input type="checkbox" name="buero" ${m?.buero ? 'checked' : ''}> Büro: sieht die Büro-Seite</label>
        <label class="haken"><input type="checkbox" name="admin" ${m?.admin ? 'checked' : ''} ${ichAdmin ? '' : 'disabled'}> Admin: darf Module und Einstellungen ändern
          ${ichAdmin ? '' : '<small class="leise">(vergibt nur ein Admin)</small>'}</label>
      </fieldset>
      <fieldset><legend>Arbeitszeit laut Vertrag</legend>
        <div class="raster">
          <label class="feld"><span>Eintritt</span><input type="date" name="eintritt" value="${esc(m?.eintritt)}"></label>
          <label class="feld"><span>Austritt</span><input type="date" name="austritt" value="${esc(m?.austritt)}"></label>
          <label class="feld"><span>Stunden pro Woche</span><input type="number" name="wochenstunden" min="0" max="80" step="0.25" value="${m?.wochenstunden ?? ''}"></label>
        </div>
        <div class="wochentage">${WT.map((n, i) => `<label class="haken"><input type="checkbox" name="tag${i + 1}" ${tage.includes(i + 1) ? 'checked' : ''}> ${n}</label>`).join('')}</div>
        <p class="leise klein soll"></p>
      </fieldset>
      ${modul('zeitkonto') ? `<fieldset><legend>Arbeitszeitkonto</legend>
        <label class="haken"><input type="checkbox" name="pauseStempeln" ${m?.pauseStempeln ?? true ? 'checked' : ''}> Pause stempeln.
          <small class="leise">Aus: kein Pause-Knopf in der App, die gesetzliche Pause wird automatisch abgezogen.</small></label>
        <label class="haken"><input type="checkbox" name="ueberstunden" ${m?.ueberstunden ?? true ? 'checked' : ''}> Überstunden erlaubt.
          <small class="leise">Aus: Plusstunden werden nicht aufs Konto angerechnet.</small></label>
        <label class="haken"><input type="checkbox" name="kontoZeigen" ${m?.kontoZeigen ? 'checked' : ''}> Sieht sein Stundenkonto in der App.</label>
        <div class="raster">
          <label class="feld"><span>Rundung Beginn/Ende</span><select name="rundung">${[0, 5, 10, 15].map((n) => `<option value="${n}" ${(m?.rundung ?? 0) === n ? 'selected' : ''}>${n ? `${n} Minuten` : 'keine'}</option>`).join('')}</select></label>
          <label class="feld"><span>Überstunden abgegolten</span><select name="abgeltung">
            <option value="">keine</option><option value="Woche" ${m?.abgeltung === 'Woche' ? 'selected' : ''}>je Woche</option>
            <option value="Monat" ${m?.abgeltung === 'Monat' ? 'selected' : ''}>je Monat</option></select></label>
          <label class="feld"><span>bis Stunden</span><input type="number" name="abgeltungStunden" min="0" max="200" step="0.25" value="${m?.abgeltungStunden ?? ''}"></label>
        </div>
        <p class="leise klein">Rundung zugunsten des Mitarbeiters: Beginn wird ab-, Ende aufgerundet. Die gestempelten Zeiten bleiben gespeichert.</p>
      </fieldset>` : ''}
      ${modul('nachweis') ? `<fieldset><legend>Leistungsnachweis</legend>
        <label class="haken"><input type="checkbox" name="fotos" ${m?.fotos ? 'checked' : ''}> Fotos je Auftrag aufnehmen</label>
        <label class="haken"><input type="checkbox" name="unterschrift" ${m?.unterschrift ? 'checked' : ''}> Kunde unterschreibt auf dem Handy (oder „Selbst signieren“)</label>
        <p class="leise klein">Freiwillig: Der Mitarbeiter öffnet den Nachweis in der App selbst, er wird nie erzwungen.</p>
      </fieldset>` : ''}
      ${modul('urlaub') ? `<fieldset><legend>Urlaub</legend>
        <div class="raster">
          <label class="feld"><span>Urlaubstage pro Jahr</span><input type="number" name="urlaubstage" min="0" max="60" step="0.5" value="${m?.urlaubstage ?? ''}" placeholder="gesetzlich"></label>
        </div>
        <label class="haken"><input type="checkbox" name="mehrKuerzen" ${m?.mehrKuerzen ?? true ? 'checked' : ''}> Mehrurlaub bei Ein- oder Austritt im Jahr anteilig kürzen
          <small class="leise">Nur wenn der Vertrag das vorsieht. Der gesetzliche Mindesturlaub richtet sich immer nach dem BUrlG.</small></label>
        <p class="leise klein anspruch"></p>
      </fieldset>` : ''}
      <p class="fehler dialogfehler" role="alert"></p>
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">${m ? 'Speichern' : 'Hinzufügen'}</button>
      </div>
    </form>`;
  const f = el.querySelector('form');
  const werte = () => ({
    zeile: m?.zeile ?? null,
    name: f.elements.name.value, personalnummer: f.elements.personalnummer.value, pin: f.elements.pin.value,
    aktiv: f.elements.aktiv.checked, buero: f.elements.buero.checked, admin: f.elements.admin.checked,
    eintritt: f.elements.eintritt.value, austritt: f.elements.austritt.value, wochenstunden: f.elements.wochenstunden.value,
    arbeitstage: WT.map((_, i) => i + 1).filter((t) => f.elements[`tag${t}`].checked),
    ...(modul('zeitkonto') ? {
      pauseStempeln: f.elements.pauseStempeln.checked, ueberstunden: f.elements.ueberstunden.checked, kontoZeigen: f.elements.kontoZeigen.checked,
      rundung: Number(f.elements.rundung.value), abgeltung: f.elements.abgeltung.value, abgeltungStunden: f.elements.abgeltungStunden.value,
    } : {}),
    ...(modul('urlaub') ? { urlaubstage: f.elements.urlaubstage.value, mehrKuerzen: f.elements.mehrKuerzen.checked } : {}),
    ...(modul('nachweis') ? { fotos: f.elements.fotos.checked, unterschrift: f.elements.unterschrift.checked } : {}),
  });
  function pruefen() {
    const w = werte();
    const std = w.wochenstunden === '' ? null : Number(w.wochenstunden);
    el.querySelector('.soll').textContent = std == null ? 'Ohne Wochenstunden wird keine Sollzeit gerechnet.'
      : w.arbeitstage.length ? `Sollzeit pro Arbeitstag: ${R.dezimal((std / w.arbeitstage.length) * 3600e3)} Std. Feiertage zählen nicht als Arbeitstag.`
        : 'Bitte mindestens einen Arbeitstag wählen.';
    if (f.elements.abgeltungStunden) f.elements.abgeltungStunden.disabled = !f.elements.abgeltung.value;
    if (f.elements.urlaubstage) {
      const jahr = Number(heute().slice(0, 4));
      const a = R.urlaubsAnspruch({
        arbeitstage: w.arbeitstage, eintritt: w.eintritt || null, austritt: w.austritt || null,
        urlaubstage: w.urlaubstage === '' ? null : Number(w.urlaubstage), mehrKuerzen: w.mehrKuerzen,
      }, jahr);
      el.querySelector('.anspruch').textContent = `Anspruch ${jahr}: ${a.text} Gesetzlicher Mindesturlaub bei ${w.arbeitstage.length} Arbeitstagen pro Woche: ${a.gesetzlich} Tage.`;
    }
  }
  async function speichern(nummerAendern = false) {
    const knopf = el.querySelector('.ok');
    knopf.disabled = true;
    const antwort = await rufe({ aktion: 'mitarbeiterSpeichern', ...werte(), nummerAendern });
    knopf.disabled = false;
    if (antwort.frage) {
      if (confirm(antwort.frage)) speichern(true);
      return;
    }
    if (!antwort.ok) {
      el.querySelector('.dialogfehler').textContent = antwort.fehler;
      return;
    }
    L.mitarbeiter = antwort.mitarbeiter;
    L.umstellung = antwort.umstellung;
    L.daten = null; // Namen und Zeiträume haben sich evtl. geändert
    L.konto = null;
    L.urlaub = null;
    el.close();
    melden(`${werte().name.trim()} gespeichert.`);
  }
  el.dialogLogik = { pruefen, speichern: () => speichern(false) };
  el.showModal();
  pruefen();
}

// ---------------------------------------------------------------- Zeitkonto

const monatTitel = (monat) => new Date(Number(monat.slice(0, 4)), Number(monat.slice(5, 7)) - 1, 1, 12)
  .toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });

/** Lädt Buchungen, Abschlüsse und die Tage seit dem letzten Abschluss bis zum Ende des gewählten Monats. */
async function kontoLaden() {
  const k = await rufe({ aktion: 'konto' });
  if (!k.ok) return k;
  L.einstellungen = k.einstellungen;
  const beginn = k.einstellungen.kontobeginn;
  if (!L.kontoMonat) L.kontoMonat = R.monatPlus(R.monatVon(heute()), R.datumVon(Date.now()).slice(8) <= '10' ? -1 : 0);
  if (beginn && L.kontoMonat < R.monatVon(beginn)) L.kontoMonat = R.monatVon(beginn);
  const letzter = k.abschluesse.map((a) => a.monat).sort().pop() ?? null;
  const offenAb = letzter ? R.monatPlus(letzter, 1) : R.monatVon(beginn || heute());
  let daten = null;
  if (L.kontoMonat >= offenAb && k.pnr) {
    // Eine Woche Vorlauf für die Abgeltung je Woche
    const von = R.tagePlus(`${offenAb}-01`, -7);
    const ende = R.monatsTage(L.kontoMonat).bis;
    const a = await rufe({ aktion: 'auswertung', von, bis: ende < heute() ? ende : heute() });
    if (!a.ok) return a;
    daten = a;
  } else if (!L.daten?.mitarbeiter) {
    const a = await rufe({ aktion: 'auswertung', von: heute(), bis: heute() });
    if (!a.ok) return a;
    daten = { ...a, tage: [] };
  }
  L.konto = { ...k, letzter, offenAb, daten: daten ?? L.konto?.daten ?? { mitarbeiter: L.daten.mitarbeiter, tage: [] } };
  return { ok: true };
}

/** Konto aller Mitarbeiter für den gewählten (offenen) Monat. */
function kontoZeilen() {
  const K = L.konto;
  const monat = L.kontoMonat;
  return K.daten.mitarbeiter
    .filter((m) => m.wochenstunden != null && m.personalnummer && (m.aktiv || K.daten.tage.some((t) => t.id === m.id)))
    .filter((m) => !m.eintritt || m.eintritt <= R.monatsTage(monat).bis)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    .map((m) => {
      const abschluss = K.abschluesse.filter((a) => a.personalnummer === m.personalnummer && a.monat < monat)
        .sort((a, b) => (a.monat < b.monat ? -1 : 1)).pop();
      const ctx = {
        ...kontoKontext(m, K.daten), kontobeginn: K.einstellungen.kontobeginn || null,
        buchungen: K.buchungen.filter((b) => b.personalnummer === m.personalnummer),
      };
      return { m, ...R.kontoStand(monat, abschluss ? { monat: abschluss.monat, saldo: abschluss.saldo * 3600e3 } : null, ctx) };
    });
}

function kontoHtml() {
  const K = L.konto;
  if (!K) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const monat = L.kontoMonat;
  const aktMonat = R.monatVon(heute());
  const beginnMonat = K.einstellungen.kontobeginn ? R.monatVon(K.einstellungen.kontobeginn) : aktMonat;
  const geschlossen = K.letzter && monat <= K.letzter;
  const kopf = `
    <div class="leiste">
      <h2>Zeitkonto</h2>
      <button type="button" class="rund" data-a="kontoBlaettern" data-schritt="-1" aria-label="Zurück" ${monat <= beginnMonat ? 'disabled' : ''}>‹</button>
      <b class="zeitraum">${esc(monatTitel(monat))}</b>
      <button type="button" class="rund" data-a="kontoBlaettern" data-schritt="1" aria-label="Weiter" ${monat >= aktMonat ? 'disabled' : ''}>›</button>
      ${geschlossen ? '<span class="marke">abgeschlossen</span>' : monat === aktMonat ? '<span class="marke offen">läuft noch</span>' : ''}
      ${ladezeile()}
      <span class="rechts">
        ${!geschlossen ? '<button type="button" class="klein-knopf" data-a="buchungNeu">+ Buchung</button>' : ''}
        ${!geschlossen && monat < aktMonat && monat === K.offenAb ? '<button type="button" class="klein-knopf" data-a="monatAbschliessen">Monat abschließen</button>' : ''}
        ${geschlossen && monat === K.letzter ? '<button type="button" class="text gefahr" data-a="abschlussAufheben">Abschluss aufheben</button>' : ''}
      </span>
    </div>`;
  if (!K.pnr) return kopf + '<p class="warnung-text">Das Stundenkonto braucht für jeden Mitarbeiter eine eigene Personalnummer. Bitte im Reiter Mitarbeiter ergänzen.</p>';
  const h = (ms) => R.dezimal(Math.abs(ms)) === '0,00' ? '0,00' : R.plusMinus(ms);
  const zahl = (ms, vz = false) => `<td class="zahl ${ms < -1 ? 'minus' : ''}">${vz ? h(ms) : ms ? R.dezimal(ms) : ''}</td>`;
  let zeilen;
  if (geschlossen) {
    const S = 3600e3;
    zeilen = K.abschluesse.filter((a) => a.monat === monat).sort((a, b) => a.name.localeCompare(b.name, 'de')).map((a) => `
      <tr><td><b>${esc(a.name)}</b></td>${zahl((a.saldo - a.diff + a.nichtAngerechnet + a.abgegolten + a.ausgezahlt - a.korrekturen) * S, true)}
        ${zahl(a.soll * S)}${zahl(a.ist * S)}${zahl(a.diff * S, true)}${zahl(a.nichtAngerechnet * S)}${zahl(a.abgegolten * S)}
        ${zahl(a.ausgezahlt * S)}${zahl(a.korrekturen * S, !!a.korrekturen)}<td class="zahl summe ${a.saldo < 0 ? 'minus' : ''}">${h(a.saldo * S)}</td></tr>`).join('');
  } else {
    zeilen = kontoZeilen().map(({ m, saldoVor, monat: x, saldo }) => `
      <tr class="klickbar" data-a="kontoPerson" data-id="${esc(m.id)}"><td><b>${esc(m.name)}</b>${m.aktiv ? '' : ' <small>(inaktiv)</small>'}</td>
        ${zahl(saldoVor, true)}${zahl(x.soll)}${zahl(x.ist)}${zahl(x.diff, true)}${zahl(x.nichtAngerechnet)}${zahl(x.abgegolten)}
        ${zahl(x.ausgezahlt)}${zahl(x.korrekturen, !!x.korrekturen)}<td class="zahl summe ${saldo < 0 ? 'minus' : ''}">${h(saldo)}</td></tr>`).join('');
  }
  const ohne = (K.daten?.mitarbeiter ?? []).filter((m) => m.aktiv && m.wochenstunden == null).map((m) => m.name);
  const buchungen = K.buchungen.filter((b) => R.monatVon(b.datum) === monat).sort((a, b) => (a.datum < b.datum ? -1 : 1));
  return kopf + `
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Mitarbeiter</th><th class="zahl">Saldo Vormonat</th><th class="zahl">Soll</th><th class="zahl">Ist</th><th class="zahl">+/−</th>
        <th class="zahl" title="Plus an Tagen, an denen Überstunden nicht erlaubt sind">Nicht angerechnet</th><th class="zahl">Abgegolten</th>
        <th class="zahl">Ausgezahlt</th><th class="zahl">Korrektur</th><th class="zahl">Saldo</th></tr></thead>
      <tbody>${zeilen || '<tr><td colspan="10" class="leise">Keine Mitarbeiter mit Wochenstunden.</td></tr>'}</tbody>
    </table></div>
    ${ohne.length ? `<p class="leise klein">Ohne Wochenstunden, daher kein Konto: ${esc(ohne.join(', '))}. Im Reiter Mitarbeiter ergänzen.</p>` : ''}
    <h3>Buchungen im ${esc(monatTitel(monat))}</h3>
    ${buchungen.length ? `<div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Datum</th><th>Mitarbeiter</th><th>Art</th><th class="zahl">Stunden</th><th>Bemerkung</th><th>Erfasst</th><th></th></tr></thead>
      <tbody>${buchungen.map((b) => `<tr class="${b.storniert ? 'storniert' : ''}">
        <td>${R.datumDe(b.datum)}</td><td>${esc(b.name)}</td><td>${esc(b.art)}</td><td class="zahl">${R.dezimal(Math.abs(b.stunden) * 3600e3).replace(/^/, b.stunden < 0 ? '−' : '')}</td>
        <td>${esc(b.bemerkung)}</td><td class="leise">${b.erfasst ? new Date(b.erfasst).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''} ${esc(b.von)}</td>
        <td>${b.storniert ? '<span class="leise">storniert</span>' : geschlossen ? '' : `<button type="button" class="text gefahr" data-a="buchungStornieren" data-id="${esc(b.buchungId)}">Stornieren</button>`}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="leise">Keine.</p>'}
    <ul class="leise klein hinweise">
      <li><b>Ist</b>: gestempelte Zeit nach Rundung und gesetzlicher Pause (über 6 Std. 30 Min., über 9 Std. 45 Min.).
        Feiertage und freie Tage haben kein Soll. Heute zählt erst nach Feierabend.</li>
      <li><b>Abgegolten</b>: Überstunden, die laut Vertrag mit dem Gehalt bezahlt sind (je Woche oder Monat). Eine Woche zählt zu dem Monat, in dem ihr Donnerstag liegt.</li>
      <li><b>Auszahlung</b>: ausbezahlte Überstunden, ziehen vom Saldo ab. <b>Korrektur</b> und <b>Startsaldo</b> (z. B. der Stand vom Papier) werden mit Vorzeichen gebucht.</li>
      <li><b>Monat abschließen</b> schreibt die Werte ins Blatt „Monatsabschluss“. Danach lassen sich Tage und Buchungen dieses Monats nicht mehr ändern, bis der Abschluss aufgehoben wird.</li>
      <li>Auf einen Mitarbeiter klicken öffnet seine Tage im Reiter Stunden.</li>
    </ul>`;
}

function buchungDialog() {
  const K = L.konto;
  const leute = K.daten.mitarbeiter.filter((m) => m.personalnummer && (m.aktiv || m.wochenstunden != null)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const { von, bis } = R.monatsTage(L.kontoMonat);
  const vorschlag = heute() >= von && heute() <= bis ? heute() : bis;
  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular">
      <h2>Buchung im Zeitkonto</h2>
      <label class="feld"><span>Mitarbeiter</span><select name="personalnummer">${leute.map((m) => `<option value="${esc(m.personalnummer)}">${esc(m.name)}</option>`).join('')}</select></label>
      <label class="feld"><span>Art</span><select name="art">
        <option value="Auszahlung">Auszahlung von Überstunden</option>
        <option value="Korrektur">Korrektur (+ oder −)</option>
        <option value="Startsaldo">Startsaldo (Übertrag)</option></select></label>
      <div class="raster">
        <label class="feld"><span>Datum</span><input type="date" name="datum" value="${vorschlag}" min="${von}" max="${bis}"></label>
        <label class="feld"><span>Stunden</span><input type="number" name="stunden" step="0.25" inputmode="decimal"></label>
      </div>
      <label class="feld"><span>Bemerkung</span><input name="bemerkung" maxlength="300" placeholder="z. B. mit Gehalt Dezember"></label>
      <p class="leise klein erklaerung"></p>
      <p class="fehler dialogfehler" role="alert"></p>
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">Buchen</button>
      </div>
    </form>`;
  const f = el.querySelector('form');
  function pruefen() {
    const art = f.elements.art.value;
    const zeile = kontoZeilen().find((z) => z.m.personalnummer === f.elements.personalnummer.value);
    el.querySelector('.erklaerung').textContent = (art === 'Auszahlung' ? 'Wird vom Saldo abgezogen. ' : 'Positive Stunden erhöhen den Saldo, negative senken ihn. ')
      + (zeile ? `Saldo zum Monatsende bisher: ${R.plusMinus(zeile.saldo)} Std.` : '');
  }
  async function speichern() {
    const knopf = el.querySelector('.ok');
    knopf.disabled = true;
    const antwort = await rufe({
      aktion: 'buchungSpeichern', personalnummer: f.elements.personalnummer.value, art: f.elements.art.value,
      datum: f.elements.datum.value, stunden: Number(String(f.elements.stunden.value).replace(',', '.')), bemerkung: f.elements.bemerkung.value.trim(),
    });
    knopf.disabled = false;
    if (!antwort.ok) {
      el.querySelector('.dialogfehler').textContent = antwort.fehler;
      return;
    }
    L.konto.buchungen = antwort.buchungen;
    el.close();
    melden('Gebucht.');
  }
  el.dialogLogik = { pruefen, speichern };
  el.showModal();
  pruefen();
}

async function monatAbschliessen() {
  const monat = L.kontoMonat;
  const zeilen = kontoZeilen();
  const offen = zeilen.flatMap(({ m }) => L.konto.daten.tage.filter((t) => t.id === m.id && R.monatVon(t.tag.datum) === monat && R.istOffen(t.tag)).map(() => m.name));
  if (!confirm(`${monatTitel(monat)} für ${zeilen.length} Mitarbeiter abschließen?\n\n`
    + (offen.length ? `Achtung, noch offene Tage bei: ${[...new Set(offen)].join(', ')}.\n\n` : '')
    + 'Danach lassen sich Tage und Buchungen dieses Monats nicht mehr ändern, bis der Abschluss aufgehoben wird.')) return;
  const S = 3600e3;
  const antwort = await rufe({
    aktion: 'monatAbschliessen', monat,
    zeilen: zeilen.map(({ m, monat: x, saldo }) => ({
      personalnummer: m.personalnummer, soll: x.soll / S, ist: x.ist / S, diff: x.diff / S, nichtAngerechnet: x.nichtAngerechnet / S,
      abgegolten: x.abgegolten / S, ausgezahlt: x.ausgezahlt / S, korrekturen: x.korrekturen / S, saldo: saldo / S,
    })),
  });
  if (!antwort.ok) {
    L.fehler = antwort.fehler;
    zeichnen();
    return;
  }
  L.fehler = null;
  await laden();
  melden(`${monatTitel(monat)} abgeschlossen.`);
}

// ---------------------------------------------------------------- Urlaub und Abwesenheiten

async function urlaubLaden() {
  const a = await rufe({ aktion: 'urlaub' });
  if (!a.ok) return a;
  L.urlaub = a;
  L.einstellungen = a.einstellungen;
  return { ok: true };
}

const jetzigesJahr = () => Number(heute().slice(0, 4));
const urlaubLeute = (U, jahr) => U.mitarbeiter
  .filter((m) => m.personalnummer && (!m.eintritt || m.eintritt <= `${jahr}-12-31`) && (!m.austritt || m.austritt >= `${jahr}-01-01`))
  .filter((m) => m.aktiv || U.abwesenheiten.some((a) => a.personalnummer === m.personalnummer && a.datum.startsWith(`${jahr}-`)))
  .sort((a, b) => a.name.localeCompare(b.name, 'de'));

/** Was regeln.js für das Urlaubskonto eines Mitarbeiters braucht. */
function urlaubKontext(m, U = L.urlaub) {
  const nr = m.personalnummer;
  return {
    person: m,
    abwesenheiten: new Map(U.abwesenheiten.filter((a) => a.personalnummer === nr).map((a) => [a.datum, a.art])),
    buchungen: U.buchungen.filter((b) => b.personalnummer === nr),
    hinweise: U.hinweise.filter((h) => h.personalnummer === nr),
    verfall: !!U.einstellungen.urlaub?.verfall, heute: heute(), beginnJahr: U.einstellungen.urlaub?.beginn ?? null,
  };
}

/** Ab dem eingestellten Tag im Jahr (z. B. 01.12.) bis Jahresende. */
function erinnerungFaellig() {
  const e = L.einstellungen?.urlaub;
  if (!modul('urlaub') || !e?.verfall) return false;
  const [t, m] = String(e.erinnerung || '01.12.').split('.').map(Number);
  return heute() >= `${heute().slice(0, 4)}-${String(m).padStart(2, '0')}-${String(t).padStart(2, '0')}`;
}

/** Mitarbeiter mit Resturlaub im laufenden Jahr, deren Hinweis zum Verfall noch nicht bestätigt ist. */
function ohneHinweis() {
  const U = L.urlaub;
  if (!U || !erinnerungFaellig()) return [];
  const jahr = jetzigesJahr();
  return urlaubLeute(U, jahr).filter((m) => m.aktiv).map((m) => ({ m, u: R.urlaubJahr(jahr, urlaubKontext(m)) }))
    .filter(({ m, u }) => u && u.rest > 0 && !U.hinweise.some((h) => h.personalnummer === m.personalnummer && h.jahr === jahr && h.bestaetigt));
}

function erinnerungHtml() {
  const offen = ohneHinweis();
  if (!offen.length) return '';
  return `<p class="warnung-text">Erinnerung: ${offen.length === 1 ? 'Ein Mitarbeiter hat' : `${offen.length} Mitarbeiter haben`} noch Resturlaub aus
    ${jetzigesJahr()} ohne bestätigten Hinweis zum Verfall (${esc(offen.map(({ m }) => m.name).join(', '))}). Ohne Hinweis verfällt nichts.
    ${L.reiter !== 'urlaub' ? '<button type="button" class="text" data-a="reiter" data-reiter="urlaub">Zum Urlaub</button>' : ''}</p>`;
}

const tageZahl = (x) => (x == null ? '' : String(Math.round(x * 100) / 100).replace('.', ','));

function urlaubHtml() {
  const U = L.urlaub;
  if (!U) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const jahr = L.urlaubJahr ?? jetzigesJahr();
  const beginn = U.einstellungen.urlaub?.beginn ?? jetzigesJahr();
  const kopf = `
    <div class="leiste">
      <h2>Urlaub</h2>
      <button type="button" class="rund" data-a="urlaubBlaettern" data-schritt="-1" aria-label="Zurück" ${jahr <= beginn ? 'disabled' : ''}>‹</button>
      <b class="zeitraum">${jahr}</b>
      <button type="button" class="rund" data-a="urlaubBlaettern" data-schritt="1" aria-label="Weiter" ${jahr >= jetzigesJahr() + 2 ? 'disabled' : ''}>›</button>
      ${ladezeile()}
      <span class="rechts">
        <button type="button" class="klein-knopf" data-a="abwNeu">+ Abwesenheit</button>
        <button type="button" class="klein-knopf" data-a="abwNeu" data-alle="1">Betriebsurlaub</button>
        <button type="button" class="text" data-a="urlaubBuchungNeu">+ Urlaubsbuchung</button>
      </span>
    </div>`;
  if (jahr < beginn) return kopf + `<p class="leise">Das Urlaubskonto beginnt ${beginn}.</p>`;
  const zeilen = urlaubLeute(U, jahr).map((m) => {
    const u = R.urlaubJahr(jahr, urlaubKontext(m));
    if (!u) return '';
    const krank = U.abwesenheiten.filter((a) => a.personalnummer === m.personalnummer && a.art === 'Krank' && a.datum.startsWith(`${jahr}-`)).length;
    const hinweise = [
      u.verfaelltAm ? `${tageZahl(u.verfaelltAm)} Tage verfallen am 31.03.` : '',
      u.ohneHinweis ? `${tageZahl(u.ohneHinweis)} Tage aus ${jahr - 1} verfallen nicht: Hinweis fehlte` : '',
      m.austritt && m.austritt.startsWith(`${jahr}-`) && u.rest > 0 ? 'Austritt: Rest auszahlen (Urlaubsabgeltung)' : '',
    ].filter(Boolean).join(' · ');
    return `<tr class="klickbar ${m.aktiv ? '' : 'inaktiv'}" data-a="urlaubPerson" data-pnr="${esc(m.personalnummer)}">
      <td><b>${esc(m.name)}</b></td>
      <td class="zahl" title="${esc(u.ueberschrieben ? `Vom Büro festgelegt: ${u.ueberschrieben.bemerkung}. Berechnet: ${u.berechnet.text}` : u.berechnet.text)}">${tageZahl(u.anspruch)}${u.ueberschrieben ? '*' : ''}</td>
      <td class="zahl">${tageZahl(u.uebertrag) || '0'}</td><td class="zahl">${u.korrektur ? tageZahl(u.korrektur) : ''}</td>
      <td class="zahl">${u.genommen}</td><td class="zahl">${u.geplant || ''}</td>
      <td class="zahl">${u.ausgezahlt ? tageZahl(u.ausgezahlt) : ''}</td><td class="zahl">${u.verfallen ? tageZahl(u.verfallen) : ''}</td>
      <td class="zahl summe ${u.rest < 0 ? 'minus' : ''}">${tageZahl(u.rest)}</td>
      <td class="zahl">${krank || ''}</td><td class="klein">${esc(hinweise)}</td></tr>`;
  }).join('');
  const verfall = U.einstellungen.urlaub?.verfall ? hinweisHtml(jahr) : '';
  return kopf + erinnerungHtml() + `
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Mitarbeiter</th><th class="zahl">Anspruch</th><th class="zahl">Übertrag</th><th class="zahl">Korrektur</th>
        <th class="zahl">Genommen</th><th class="zahl">Geplant</th><th class="zahl">Ausgezahlt</th><th class="zahl">Verfallen</th>
        <th class="zahl">Rest</th><th class="zahl">Krank</th><th>Hinweise</th></tr></thead>
      <tbody>${zeilen || '<tr><td colspan="11" class="leise">Keine Mitarbeiter.</td></tr>'}</tbody>
    </table></div>
    ${verfall}
    <ul class="leise klein hinweise">
      <li><b>Anspruch</b> nach BUrlG: Wer bis 1. Juli eintritt, bekommt den vollen gesetzlichen Mindesturlaub, Mehrurlaub laut Vertrag anteilig.
        Mit der Maus auf die Zahl zeigt die Rechnung. * = vom Büro festgelegt (Urlaubsbuchung „Anspruch“).</li>
      <li><b>Rest</b> = Anspruch + Übertrag + Korrektur − genommen − geplant − ausgezahlt − verfallen. Geplanter Urlaub zählt sofort.</li>
      <li>Urlaub, krank und Berufsschule schreiben im Zeitkonto das Tagessoll gut. Freizeitausgleich baut Plusstunden ab. Unbezahlt: kein Soll.</li>
      <li>Krank im Urlaub: den Tag auf „Krank“ umbuchen, der Urlaubstag wird wieder gutgeschrieben. Halbe Urlaubstage gibt es nicht.</li>
      <li>Auf einen Mitarbeiter klicken zeigt seine Abwesenheiten und Buchungen.</li>
    </ul>`;
}

function hinweisHtml(jahr) {
  const U = L.urlaub;
  const leute = urlaubLeute(U, jahr).filter((m) => m.aktiv)
    .map((m) => ({ m, u: R.urlaubJahr(jahr, urlaubKontext(m)), h: U.hinweise.find((x) => x.personalnummer === m.personalnummer && x.jahr === jahr) }))
    .filter(({ u, h }) => u && (u.rest > 0 || h));
  const zeit = (t) => (t ? new Date(t).toLocaleDateString('de-DE') : '');
  return `
    <h3>Hinweis zum Verfall: Resturlaub ${jahr}, verfällt am 31.03.${jahr + 1}</h3>
    ${leute.length ? `<div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Mitarbeiter</th><th class="zahl">Rest</th><th>Erstellt</th><th>In App bestätigt</th><th>Übergeben</th><th>Unterschrieben</th><th></th></tr></thead>
      <tbody>${leute.map(({ m, u, h }) => `<tr>
        <td><b>${esc(m.name)}</b></td><td class="zahl">${tageZahl(u.rest)}</td>
        <td>${zeit(h?.erstellt)}</td><td>${zeit(h?.appBestaetigt)}</td><td>${zeit(h?.uebergeben)}</td>
        <td>${h?.formularId ? `<button type="button" class="text" data-a="formularAnsehen" data-pnr="${esc(m.personalnummer)}" data-jahr="${jahr}">ansehen</button>` : ''}</td>
        <td class="aktionen">
          <button type="button" class="text" data-a="hinweisDrucken" data-pnr="${esc(m.personalnummer)}" data-jahr="${jahr}">Drucken${h?.erstellt ? '' : ' und in App zeigen'}</button>
          ${h?.erstellt ? `<button type="button" class="text" data-a="hinweisUebergeben" data-pnr="${esc(m.personalnummer)}" data-jahr="${jahr}" data-art="${h.uebergeben ? 'zuruecknehmen' : 'uebergeben'}">${h.uebergeben ? 'Übergabe zurücknehmen' : 'Übergeben vermerken'}</button>` : ''}
          <label class="text dateiknopf">Unterschrift hochladen<input type="file" accept="image/jpeg,image/png,application/pdf" data-a="formularDatei" data-pnr="${esc(m.personalnummer)}" data-jahr="${jahr}" hidden></label>
        </td></tr>`).join('')}</tbody>
    </table></div>
    <button type="button" class="text" data-a="hinweisDrucken" data-pnr="*" data-jahr="${jahr}">Alle mit Resturlaub drucken</button>` : '<p class="leise">Niemand hat Resturlaub.</p>'}
    <p class="leise klein">Urlaub verfällt nur, wenn der Mitarbeiter rechtzeitig, konkret und nachweisbar aufgefordert wurde, ihn zu nehmen.
      Als bestätigt gilt der Hinweis, wenn der Mitarbeiter ihn in der App bestätigt, das Büro die Übergabe vermerkt oder das unterschriebene
      Blatt hochlädt. Nachweis bleibt das unterschriebene Papier. Den Text des Ausdrucks bitte einmal mit Steuerberater oder Anwalt abstimmen.</p>`;
}

function hinweisBrief(m, jahr, rest) {
  const firmenname = firma.firmenname || firma.appName;
  return `<section class="brief">
    <p class="absender">${esc(firmenname)}</p>
    <p>${esc(m.name)}${m.personalnummer ? `, Personalnummer ${esc(m.personalnummer)}` : ''}</p>
    <p class="rechts">${new Date().toLocaleDateString('de-DE')}</p>
    <h2>Hinweis zu Ihrem Resturlaub aus ${jahr}</h2>
    <p>Guten Tag ${esc(m.name)},</p>
    <p>nach unseren Unterlagen haben Sie aus dem Jahr ${jahr} noch <b>${tageZahl(rest)} Urlaubstage</b>, die Sie bisher weder genommen noch eingeplant haben.</p>
    <p>Bitte nehmen Sie diesen Urlaub bis spätestens <b>31.03.${jahr + 1}</b>. Sprechen Sie die Termine bitte rechtzeitig mit dem Büro ab.</p>
    <p>Bitte beachten Sie: Urlaub aus ${jahr}, den Sie bis zum Ablauf des 31.03.${jahr + 1} nicht nehmen, <b>verfällt</b>. Er kann dann weder
      nachgeholt noch ausgezahlt werden. Das gilt nicht, wenn Sie den Urlaub wegen Krankheit nicht nehmen konnten.</p>
    <p>Mit freundlichen Grüßen<br>${esc(firmenname)}</p>
    <p class="bestaetigung">Ich habe diesen Hinweis erhalten und zur Kenntnis genommen.</p>
    <div class="unterschriften"><span>Ort, Datum</span><span>Unterschrift ${esc(m.name)}</span></div>
  </section>`;
}

function hinweiseDrucken(fenster, briefe) {
  fenster.document.write(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Hinweis Resturlaub</title><style>
    body { font: 11pt/1.5 Arial, sans-serif; margin: 0; }
    .brief { padding: 20mm 22mm; page-break-after: always; }
    .absender { font-weight: bold; } .rechts { text-align: right; } h2 { font-size: 14pt; margin: 2em 0 1em; }
    .bestaetigung { margin-top: 3em; }
    .unterschriften { display: flex; gap: 15mm; margin-top: 18mm; }
    .unterschriften span { flex: 1; border-top: 1px solid #000; padding-top: 2mm; font-size: 9pt; }
  </style></head><body>${briefe.join('')}</body></html>`);
  fenster.document.close();
  fenster.focus();
  fenster.print();
}

function urlaubPerson(pnr) {
  const U = L.urlaub;
  const m = U.mitarbeiter.find((x) => x.personalnummer === pnr);
  const jahr = L.urlaubJahr ?? jetzigesJahr();
  const u = R.urlaubJahr(jahr, urlaubKontext(m));
  const abw = U.abwesenheiten.filter((a) => a.personalnummer === pnr && a.datum.startsWith(`${jahr}-`));
  const gruppen = Object.keys(R.ABWESENHEITEN).flatMap((art) => R.zeitraeume(abw.filter((a) => a.art === art).map((a) => a.datum))
    .map(([von, bis]) => ({ art, von, bis, tage: abw.filter((a) => a.art === art && a.datum >= von && a.datum <= bis).length })))
    .sort((a, b) => (a.von < b.von ? -1 : 1));
  const buchungen = U.buchungen.filter((b) => b.personalnummer === pnr && b.jahr === jahr);
  const el = $('#dialog');
  el.innerHTML = `
    <div class="formular breit-dialog">
      <h2>${esc(m.name)} · Urlaub ${jahr}</h2>
      <p>${esc(u?.berechnet.text ?? '')}${u?.ueberschrieben ? ` <b>Vom Büro festgelegt: ${tageZahl(u.anspruch)} Tage</b> (${esc(u.ueberschrieben.bemerkung)}).` : ''}
        ${u ? `Rest: <b>${tageZahl(u.rest)} Tage</b>.` : ''}</p>
      <h3>Abwesenheiten</h3>
      ${gruppen.length ? `<table class="tabelle"><tbody>${gruppen.map((g) => `<tr>
        <td><span class="zelle abw abw-${kurz(g.art)}">${kurz(g.art)}</span> ${esc(g.art)}</td>
        <td>${g.von === g.bis ? R.datumDe(g.von) : `${R.datumDe(g.von)} – ${R.datumDe(g.bis)}`}</td><td class="zahl">${g.tage} ${g.tage === 1 ? 'Tag' : 'Tage'}</td>
        <td><button type="button" class="text" data-a="abwBearbeiten" data-pnr="${esc(pnr)}" data-von="${g.von}" data-bis="${g.bis}" data-art="${esc(g.art)}">ändern</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="leise">Keine.</p>'}
      <h3>Urlaubsbuchungen</h3>
      ${buchungen.length ? `<table class="tabelle"><tbody>${buchungen.map((b) => `<tr class="${b.storniert ? 'storniert' : ''}">
        <td>${esc(b.art)}</td><td class="zahl">${tageZahl(b.tage)} Tage</td><td>${esc(b.bemerkung)}</td>
        <td class="leise">${b.erfasst ? new Date(b.erfasst).toLocaleDateString('de-DE') : ''} ${esc(b.von)}</td>
        <td>${b.storniert ? '<span class="leise">storniert</span>' : `<button type="button" class="text gefahr" data-a="urlaubStornieren" data-id="${esc(b.buchungId)}">Stornieren</button>`}</td></tr>`).join('')}</tbody></table>`
        : '<p class="leise">Keine.</p>'}
      <div class="knoepfe">
        <button type="button" class="text" data-a="abwNeu" data-pnr="${esc(pnr)}">+ Abwesenheit</button>
        <button type="button" class="text" data-a="urlaubBuchungNeu" data-pnr="${esc(pnr)}">+ Urlaubsbuchung</button>
        <button type="button" class="fuellung" data-a="dialogZu">Schließen</button>
      </div>
    </div>`;
  el.dialogLogik = null;
  if (!el.open) el.showModal();
}

/** Abwesenheit eintragen, ändern oder entfernen, für einen oder alle Mitarbeiter (Betriebsurlaub). */
async function abwesenheitDialog({ pnr = '', von = heute(), bis = von, art = 'Urlaub', alle = false } = {}) {
  if (!L.urlaub) {
    const a = await urlaubLaden();
    if (!a.ok) {
      melden(a.fehler);
      return;
    }
  }
  const U = L.urlaub;
  const leute = U.mitarbeiter.filter((m) => m.personalnummer && (m.aktiv || m.personalnummer === pnr)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const max = U.einstellungen.urlaub?.maxAbwesend;
  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular">
      <h2>${alle ? 'Betriebsurlaub' : 'Abwesenheit'}</h2>
      <label class="feld"><span>Mitarbeiter</span><select name="pnr">
        <option value="*" ${alle ? 'selected' : ''}>Alle aktiven Mitarbeiter</option>
        ${leute.map((m) => `<option value="${esc(m.personalnummer)}" ${!alle && m.personalnummer === pnr ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
      <label class="feld"><span>Art</span><select name="art">${Object.keys(R.ABWESENHEITEN).map((a) => `<option ${a === art ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
      <div class="raster">
        <label class="feld"><span>Von</span><input type="date" name="von" value="${von}"></label>
        <label class="feld"><span>Bis</span><input type="date" name="bis" value="${bis}"></label>
      </div>
      <label class="feld"><span>Bemerkung</span><input name="bemerkung" maxlength="300"></label>
      <p class="leise klein info"></p>
      <p class="warnung-text warnung" hidden></p>
      <p class="fehler dialogfehler" role="alert"></p>
      <div class="knoepfe">
        <button type="button" class="text gefahr" data-a="abwEntfernen" hidden>Entfernen</button>
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">Eintragen</button>
      </div>
    </form>`;
  const f = el.querySelector('form');
  const auswahl = () => (f.elements.pnr.value === '*' ? leute.filter((m) => m.aktiv) : leute.filter((m) => m.personalnummer === f.elements.pnr.value));
  const zeitraum = () => {
    const v = f.elements.von.value;
    const b = f.elements.bis.value || v;
    return v && b ? (v <= b ? [v, b] : [b, v]) : null;
  };
  function plan() {
    const z = zeitraum();
    if (!z || z[1] > R.tagePlus(z[0], 400)) return null;
    return auswahl().map((m) => ({ m, tage: R.arbeitstageZwischen(m, z[0], z[1], land()) }));
  }
  function pruefen() {
    const z = zeitraum();
    el.querySelector('.dialogfehler').textContent = z && z[1] > R.tagePlus(z[0], 400) ? 'Höchstens ein Jahr auf einmal.' : '';
    const p = plan();
    if (!p) return;
    const summe = p.reduce((s, x) => s + x.tage.length, 0);
    el.querySelector('.info').textContent = p.length === 1
      ? `${p[0].tage.length} Arbeitstage. Wochenenden, freie Tage und Feiertage werden übersprungen.`
      : `${p.length} Mitarbeiter, zusammen ${summe} Arbeitstage. Jeder nach seinen Arbeitstagen, Feiertage werden übersprungen.`;
    const vorhanden = U.abwesenheiten.some((a) => p.some((x) => x.m.personalnummer === a.personalnummer) && a.datum >= z[0] && a.datum <= z[1]);
    el.querySelector('[data-a="abwEntfernen"]').hidden = !vorhanden;
    const warnungen = [];
    if (f.elements.art.value === 'Urlaub') {
      for (const { m, tage } of p) {
        for (const jahr of new Set(tage.map((d) => Number(d.slice(0, 4))))) {
          const ctx = urlaubKontext(m);
          tage.filter((d) => d.startsWith(`${jahr}-`)).forEach((d) => ctx.abwesenheiten.set(d, 'Urlaub'));
          const u = R.urlaubJahr(jahr, ctx);
          if (u && u.rest < 0) warnungen.push(`${m.name}: Danach fehlen ${tageZahl(-u.rest)} Urlaubstage für ${jahr}.`);
        }
      }
    }
    if (max && p.length === 1) {
      const zuViele = p[0].tage.filter((d) => U.abwesenheiten.filter((a) => a.datum === d && a.personalnummer !== p[0].m.personalnummer).length + 1 > max);
      if (zuViele.length) warnungen.push(`An ${zuViele.length} ${zuViele.length === 1 ? 'Tag' : 'Tagen'} fehlen dann mehr als ${max} Mitarbeiter, z. B. am ${R.datumDe(zuViele[0])}.`);
    }
    const w = el.querySelector('.warnung');
    w.hidden = !warnungen.length;
    w.textContent = warnungen.join(' ');
  }
  async function senden(art, nachTagen) {
    const knopf = el.querySelector('.ok');
    knopf.disabled = true;
    const gruppen = new Map();
    for (const x of nachTagen) {
      if (!x.tage.length) continue;
      const key = x.tage.join(',');
      if (!gruppen.has(key)) gruppen.set(key, { tage: x.tage, nummern: [] });
      gruppen.get(key).nummern.push(x.m.personalnummer);
    }
    if (!gruppen.size) {
      knopf.disabled = false;
      el.querySelector('.dialogfehler').textContent = 'Im Zeitraum gibt es keine Arbeitstage.';
      return;
    }
    for (const g of gruppen.values()) {
      const antwort = await rufe({ aktion: 'abwesenheitSetzen', personalnummern: g.nummern, tage: g.tage, art, bemerkung: f.elements.bemerkung.value.trim() });
      if (!antwort.ok) {
        knopf.disabled = false;
        el.querySelector('.dialogfehler').textContent = antwort.fehler;
        return;
      }
    }
    el.close();
    L.urlaub = null;
    L.daten = null;
    L.konto = null;
    await laden();
    if (!L.urlaub && modul('urlaub')) await urlaubLaden();
    melden(art ? `${art} eingetragen.` : 'Abwesenheit entfernt.');
  }
  el.dialogLogik = {
    pruefen,
    speichern: () => {
      const p = plan();
      if (p) senden(f.elements.art.value, p);
    },
    entfernen: () => {
      const z = zeitraum();
      if (!z || !confirm('Alle Abwesenheiten im Zeitraum entfernen?')) return;
      const alleTage = [];
      for (let d = z[0]; d <= z[1]; d = R.tagePlus(d, 1)) alleTage.push(d);
      senden('', auswahl().map((m) => ({ m, tage: alleTage })));
    },
  };
  if (!el.open) el.showModal();
  pruefen();
}

function urlaubBuchungDialog(pnr = '') {
  const U = L.urlaub;
  const jahr = L.urlaubJahr ?? jetzigesJahr();
  const leute = U.mitarbeiter.filter((m) => m.personalnummer).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular">
      <h2>Urlaubsbuchung ${jahr}</h2>
      <label class="feld"><span>Mitarbeiter</span><select name="pnr">${leute.map((m) => `<option value="${esc(m.personalnummer)}" ${m.personalnummer === pnr ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
      <label class="feld"><span>Art</span><select name="art">
        <option value="Übertrag">Übertrag (Resturlaub zum Start des Kontos)</option>
        <option value="Auszahlung">Auszahlung von Urlaub</option>
        <option value="Korrektur">Korrektur (+ oder −)</option>
        <option value="Anspruch">Anspruch festlegen (statt Berechnung)</option></select></label>
      <label class="feld"><span>Tage</span><input type="number" name="tage" step="0.5"></label>
      <label class="feld"><span>Bemerkung</span><input name="bemerkung" maxlength="300"></label>
      <p class="leise klein info"></p>
      <p class="warnung-text warnung" hidden></p>
      <p class="fehler dialogfehler" role="alert"></p>
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">Buchen</button>
      </div>
    </form>`;
  const f = el.querySelector('form');
  const person = () => leute.find((x) => x.personalnummer === f.elements.pnr.value);
  const warnung = () => {
    const m = person();
    const u = R.urlaubJahr(jahr, urlaubKontext(m));
    const tage = Number(f.elements.tage.value) || 0;
    if (f.elements.art.value !== 'Auszahlung' || !u || !tage) return '';
    const austritt = m.austritt && m.austritt.slice(0, 4) <= String(jahr);
    const gesetzlichOffen = Math.max(0, u.berechnet.gesetzlichTeil - u.tage.length);
    if (u.rest - tage < 0) return `Nach der Auszahlung wären es ${tageZahl(u.rest - tage)} Tage, mehr als der Rest.`;
    if (!austritt && u.rest - tage < gesetzlichOffen) {
      return 'Achtung: Den gesetzlichen Mindesturlaub darf man während des Arbeitsverhältnisses nicht auszahlen (§ 7 Abs. 4 BUrlG). '
        + `Davon sind noch ${tageZahl(gesetzlichOffen)} Tage offen, auszahlbar wären höchstens ${tageZahl(Math.max(0, u.rest - gesetzlichOffen))} Tage Mehrurlaub.`;
    }
    return '';
  };
  function pruefen() {
    const u = R.urlaubJahr(jahr, urlaubKontext(person()));
    const art = f.elements.art.value;
    el.querySelector('.info').textContent = (u ? `Rest ${jahr} bisher: ${tageZahl(u.rest)} Tage. ` : `Das Urlaubskonto beginnt erst ${U.einstellungen.urlaub?.beginn}. `)
      + ({
        Übertrag: 'Erhöht den Rest. Nur einmal zum Start nötig, danach überträgt das System selbst.',
        Auszahlung: 'Verringert den Rest.',
        Korrektur: 'Positive Tage erhöhen den Rest, negative verringern ihn.',
        Anspruch: `Ersetzt den berechneten Anspruch (${u?.berechnet.text ?? ''}). Bitte begründen.`,
      })[art];
    const w = warnung();
    el.querySelector('.warnung').hidden = !w;
    el.querySelector('.warnung').textContent = w;
  }
  async function speichern() {
    if (warnung() && !confirm(`${warnung()}\n\nTrotzdem buchen?`)) return;
    const knopf = el.querySelector('.ok');
    knopf.disabled = true;
    const antwort = await rufe({
      aktion: 'urlaubBuchen', personalnummer: f.elements.pnr.value, jahr, art: f.elements.art.value,
      tage: Number(String(f.elements.tage.value).replace(',', '.')), bemerkung: f.elements.bemerkung.value.trim(),
    });
    knopf.disabled = false;
    if (!antwort.ok) {
      el.querySelector('.dialogfehler').textContent = antwort.fehler;
      return;
    }
    L.urlaub.buchungen = antwort.buchungen;
    el.close();
    melden('Gebucht.');
  }
  el.dialogLogik = { pruefen, speichern };
  if (!el.open) el.showModal();
  pruefen();
}

/** Foto oder PDF des unterschriebenen Hinweises hochladen. Fotos werden verkleinert. */
async function formularHochladen(input) {
  const datei = input.files?.[0];
  if (!datei) return;
  let typ = datei.type;
  let puffer;
  try {
    if (typ.startsWith('image/')) {
      const bild = await createImageBitmap(datei);
      const faktor = Math.min(1, 2000 / Math.max(bild.width, bild.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bild.width * faktor);
      c.height = Math.round(bild.height * faktor);
      c.getContext('2d').drawImage(bild, 0, 0, c.width, c.height);
      puffer = await (await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85))).arrayBuffer();
      typ = 'image/jpeg';
    } else if (typ === 'application/pdf') {
      puffer = await datei.arrayBuffer();
    } else {
      throw new Error('Dateityp');
    }
  } catch {
    melden('Bitte ein Foto (JPG, PNG) oder ein PDF wählen.');
    return;
  }
  if (puffer.byteLength > 10e6) {
    melden('Die Datei ist zu groß (höchstens 10 MB).');
    return;
  }
  const bytes = new Uint8Array(puffer);
  let binaer = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binaer += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  melden('Wird hochgeladen …');
  const antwort = await rufe({ aktion: 'formularHochladen', personalnummer: input.dataset.pnr, jahr: Number(input.dataset.jahr), typ, daten: btoa(binaer) });
  if (!antwort.ok) {
    melden(antwort.fehler);
    return;
  }
  L.urlaub.hinweise = antwort.hinweise;
  melden('Hochgeladen. Der Hinweis gilt als bestätigt.');
}

// ---------------------------------------------------------------- Urlaubsplaner

function planerHtml() {
  const U = L.urlaub;
  if (!U) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const monat = L.planMonat ?? R.monatVon(heute());
  const { von, bis } = R.monatsTage(monat);
  const tage = tageZwischen(von, bis);
  const jahr = Number(monat.slice(0, 4));
  const leute = urlaubLeute(U, jahr).filter((m) => m.aktiv && (!m.eintritt || m.eintritt <= bis) && (!m.austritt || m.austritt >= von));
  const max = U.einstellungen.urlaub?.maxAbwesend;
  const abw = new Map(U.abwesenheiten.filter((a) => a.datum >= von && a.datum <= bis).map((a) => [`${a.personalnummer}|${a.datum}`, a.art]));
  const zaehler = tage.map((d) => leute.filter((m) => abw.has(`${m.personalnummer}|${d}`)).length);
  const A = L.auswahl;
  const zeilen = leute.map((m) => {
    const u = R.urlaubJahr(jahr, urlaubKontext(m));
    return `<tr><th class="name">${esc(m.name)}</th>${tage.map((d) => {
      const art = abw.get(`${m.personalnummer}|${d}`);
      const gew = A && A.pnr === m.personalnummer && A.datum === d ? 'gewaehlt' : '';
      if (!R.beschaeftigt(m, d)) return '<td><span class="zelle aus">–</span></td>';
      const frei = !R.sollTag({ ...m, wochenstunden: 1 }, d, land());
      if (art) return `<td>${abwKnopf(m, d, art, gew).replace('data-a="abwOeffnen"', 'data-a="planKlick"')}</td>`;
      return `<td class="${frei ? 'we' : ''}"><button type="button" class="zelle leer ${gew}" data-a="planKlick" data-pnr="${esc(m.personalnummer)}" data-datum="${d}" ${frei ? 'disabled' : ''}>${frei && R.feiertag(d, land()) ? 'FT' : ''}</button></td>`;
    }).join('')}<td class="zahl summe">${u ? tageZahl(u.rest) : ''}</td></tr>`;
  }).join('');
  return `
    <div class="leiste">
      <h2>Urlaubsplaner</h2>
      <button type="button" class="rund" data-a="planBlaettern" data-schritt="-1" aria-label="Zurück">‹</button>
      <b class="zeitraum">${esc(monatTitel(monat))}</b>
      <button type="button" class="rund" data-a="planBlaettern" data-schritt="1" aria-label="Weiter">›</button>
      ${monat !== R.monatVon(heute()) ? '<button type="button" class="text" data-a="planBlaettern" data-schritt="0">Heute</button>' : ''}
      ${ladezeile()}
      <span class="rechts">
        <button type="button" class="klein-knopf" data-a="abwNeu" data-alle="1">Betriebsurlaub</button>
        <button type="button" class="text" data-a="drucken">Drucken</button>
      </span>
    </div>
    <p class="leise klein nicht-drucken">${A ? `Erster Tag: ${esc(U.mitarbeiter.find((m) => m.personalnummer === A.pnr)?.name ?? '')}, ${R.datumDe(A.datum)}. Jetzt den letzten Tag in derselben Zeile anklicken.
      <button type="button" class="text" data-a="planAbbrechen">Abbrechen</button>` : 'Ersten und letzten Tag anklicken, um Urlaub oder eine andere Abwesenheit einzutragen. Für einen einzelnen Tag denselben Tag zweimal.'}</p>
    <div class="tabellenrahmen"><table class="tabelle matrix planer">
      <thead><tr><th class="name">Mitarbeiter</th>${tage.map((d) => `<th class="${frei(d) ? 'we' : ''} ${d === heute() ? 'heute' : ''}" title="${esc(R.feiertag(d, land()) ?? '')}">${R.wochentag(d).slice(0, 2)}<br>${d.slice(8)}</th>`).join('')}<th class="zahl">Rest ${jahr}</th></tr></thead>
      <tbody>${zeilen || `<tr><td colspan="${tage.length + 2}" class="leise">Keine Mitarbeiter.</td></tr>`}</tbody>
      <tfoot><tr><th class="name">Abwesend</th>${zaehler.map((n, i) => `<td class="zahl ${frei(tage[i]) ? 'we' : ''} ${max && n > max ? 'zuviele' : ''}">${n || ''}</td>`).join('')}<td></td></tr></tfoot>
    </table></div>
    <p class="leise klein legende">${Object.entries(R.ABWESENHEITEN).map(([n, a]) => `<span class="zelle abw abw-${a.kurz}">${a.kurz}</span> ${n}`).join(' · ')}
      ${max ? ` · Rot: mehr als ${max} gleichzeitig abwesend` : ''}</p>`;
}

// ---------------------------------------------------------------- Lohnexport

const exportVorlageAktuell = () => R.exportVorlage(L.einstellungen?.lohnexport);
const feldTitel = (feld) => R.EXPORTFELDER.find(([f]) => f === feld)?.[1] ?? feld;
const stdZahl = (ms) => (ms == null ? null : Math.round(ms / 36e3) / 100);

async function exportLaden() {
  if (!L.exportMonat) L.exportMonat = R.monatPlus(R.monatVon(heute()), Number(heute().slice(8)) <= 15 ? -1 : 0);
  const monat = L.exportMonat;
  const { von, bis } = R.monatsTage(monat);
  const a = await rufe({ aktion: 'auswertung', von: R.tagePlus(von, -7), bis });
  if (!a.ok) return a;
  if (modul('zeitkonto')) {
    L.kontoMonat = monat;
    const k = await kontoLaden();
    if (!k.ok) return k;
  }
  if (modul('urlaub')) {
    const u = await urlaubLaden();
    if (!u.ok) return u;
  }
  L.export = { monat, daten: a };
  return { ok: true };
}

/** Stundenkonto am Monatsende: aus dem Monatsabschluss oder gerechnet wie im Reiter Zeitkonto. */
function saldoVon(m, monat) {
  if (!modul('zeitkonto') || !L.konto) return null;
  const ab = L.konto.abschluesse.find((a) => a.monat === monat && a.personalnummer === m.personalnummer);
  if (ab) return ab.saldo * 3600e3;
  if (L.kontoMonat !== monat || !L.konto.daten?.tage) return null;
  return kontoZeilen().find((z) => z.m.personalnummer === m.personalnummer)?.saldo ?? null;
}

/** Alle Mitarbeiter des Monats mit ihren Werten und Tagen. */
function exportListe() {
  const E = L.export;
  const monat = E.monat;
  const { von, bis } = R.monatsTage(monat);
  const jahr = Number(monat.slice(0, 4));
  return E.daten.mitarbeiter
    .filter((m) => (!m.eintritt || m.eintritt <= bis) && (!m.austritt || m.austritt >= von))
    .filter((m) => m.aktiv || E.daten.tage.some((t) => t.id === m.id && t.tag.datum >= von)
      || (E.daten.abwesenheiten ?? []).some((x) => x.personalnummer === m.personalnummer && x.datum >= von))
    .filter((m) => !L.exportFilter || m.id === L.exportFilter)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'))
    .map((m) => {
      const k = {
        ...kontoKontext(m, E.daten), kontobeginn: modul('zeitkonto') ? L.einstellungen?.kontobeginn || null : null,
        buchungen: modul('zeitkonto') ? (L.konto?.buchungen ?? []).filter((b) => b.personalnummer === m.personalnummer) : [],
      };
      const l = R.lohnMonat(monat, k);
      l.werte.saldo = saldoVon(m, monat);
      const um = modul('urlaub') && L.urlaub ? L.urlaub.mitarbeiter.find((x) => x.personalnummer === m.personalnummer) : null;
      const u = um ? R.urlaubJahr(jahr, urlaubKontext(um)) : null;
      if (u) {
        l.werte.resturlaub = u.rest;
        l.werte.urlaubAusgezahlt = u.ausgezahlt;
      }
      return { m, ...l };
    });
}

function exportHtml() {
  const E = L.export;
  const monat = L.exportMonat ?? R.monatVon(heute());
  const v = exportVorlageAktuell();
  const kopf = `
    <div class="leiste">
      <h2>Lohnexport</h2>
      <button type="button" class="rund" data-a="exportBlaettern" data-schritt="-1" aria-label="Zurück">‹</button>
      <b class="zeitraum">${esc(monatTitel(monat))}</b>
      <button type="button" class="rund" data-a="exportBlaettern" data-schritt="1" aria-label="Weiter" ${monat >= R.monatVon(heute()) ? 'disabled' : ''}>›</button>
      <select data-a="exportFilter" aria-label="Mitarbeiter">
        <option value="">Alle Mitarbeiter</option>
        ${(E?.daten.mitarbeiter ?? []).slice().sort((a, b) => a.name.localeCompare(b.name, 'de')).map((m) => `<option value="${esc(m.id)}" ${L.exportFilter === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
      </select>
      ${ladezeile()}
      <span class="rechts">
        <button type="button" class="klein-knopf" data-a="exportCsv">CSV ${esc(v.vorlage === 'frei' ? '' : `(${v.vorlage === 'datev' ? 'DATEV' : 'Lexware'})`)}</button>
        <button type="button" class="klein-knopf" data-a="exportExcel">Excel</button>
        <button type="button" class="klein-knopf" data-a="exportPdf">PDF für Lohnbuchhaltung</button>
        <label class="haken klein"><input type="checkbox" data-a="exportVerlauf" ${L.exportVerlauf ? 'checked' : ''}> mit Änderungsverlauf</label>
      </span>
    </div>`;
  if (!E || E.monat !== monat) return kopf + `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const liste = exportListe();
  const offen = modul('zeitkonto') && !(L.konto?.letzter && monat <= L.konto.letzter);
  const z = (ms, vz) => `<td class="zahl ${ms < -1 ? 'minus' : ''}">${ms == null ? '' : vz ? R.plusMinus(ms) : R.dezimal(ms)}</td>`;
  const t = (n) => `<td class="zahl">${n || ''}</td>`;
  return kopf + `
    ${offen ? `<p class="warnung-text">${esc(monatTitel(monat))} ist im Zeitkonto noch nicht abgeschlossen. Die Werte können sich noch ändern.</p>` : ''}
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Pers.-Nr.</th><th>Name</th><th class="zahl">Arbeitstage</th><th class="zahl">Soll</th><th class="zahl">Ist</th><th class="zahl">+/−</th>
        <th class="zahl">Abgegolten</th><th class="zahl">Ausgezahlt</th>${modul('zeitkonto') ? '<th class="zahl">Stundenkonto</th>' : ''}
        <th class="zahl">Urlaub</th><th class="zahl">Krank</th><th class="zahl">Sonst. Abw.</th><th class="zahl">Sa/So/FT</th><th class="zahl" title="Tage mit Nachträgen / korrigierte Tage">N / K</th></tr></thead>
      <tbody>${liste.map(({ m, werte: w }) => `<tr class="klickbar" data-a="kontoPerson" data-id="${esc(m.id)}">
        <td>${esc(w.personalnummer)}</td><td><b>${esc(w.name)}</b></td>${t(w.arbeitstage)}${z(w.soll)}${z(w.ist)}${z(w.plusMinus, true)}
        ${z(w.abgegolten || null)}${z(w.ausgezahlt || null)}${modul('zeitkonto') ? z(w.saldo, true) : ''}
        ${t(w.urlaub)}${t(w.krank)}${t(w.berufsschule + w.freizeitausgleich + w.unbezahlt + w.sonstige)}
        ${z(w.samstag + w.sonntag + w.feiertag || null)}<td class="zahl">${w.nachtraege || w.korrigiert ? `${w.nachtraege} / ${w.korrigiert}` : ''}</td></tr>`).join('')
        || '<tr><td colspan="14" class="leise">Keine Mitarbeiter.</td></tr>'}</tbody>
    </table></div>
    <ul class="leise klein hinweise">
      <li><b>Ist</b> = gearbeitete Stunden nach Rundung und gesetzlicher Pause plus Gutschrift für Urlaub, krank usw.</li>
      <li><b>CSV</b> nach der Vorlage unten. <b>Excel</b>: Übersicht plus ein Blatt je Mitarbeiter mit allen Tagen.
        <b>PDF</b>: Übersicht und je Mitarbeiter eine Seite mit Unterschriftsfeld; im Druckdialog „Als PDF speichern“ wählen.</li>
      <li>Stunden an Samstagen, Sonntagen und Feiertagen stehen getrennt im Export, für spätere Zuschläge.</li>
    </ul>
    ${B.person?.admin ? exportEinrichtenHtml(v) : ''}`;
}

function exportEinrichtenHtml(gespeichert) {
  const v = L.exportEdit ?? structuredClone(gespeichert);
  L.exportEdit = v;
  const lohnarten = v.lohnarten[v.vorlage] ?? {};
  return `
    <section class="karte block export-einrichten">
      <h3>Export einrichten <small class="leise">(nur Admin)</small></h3>
      <div class="raster">
        <label class="feld"><span>Vorlage</span><select name="exVorlage">${Object.entries(R.EXPORT_VORLAGEN).map(([k, n]) => `<option value="${k}" ${k === v.vorlage ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <label class="feld"><span>Trennzeichen</span><select name="exTrenn"><option value=";" ${v.trennzeichen === ';' ? 'selected' : ''}>Semikolon ;</option><option value="," ${v.trennzeichen === ',' ? 'selected' : ''}>Komma ,</option><option value="&#9;" ${v.trennzeichen === '\t' ? 'selected' : ''}>Tabulator</option></select></label>
        <label class="feld"><span>Dezimalzeichen</span><select name="exDezimal"><option value="," ${v.dezimalzeichen === ',' ? 'selected' : ''}>Komma 7,50</option><option value="." ${v.dezimalzeichen === '.' ? 'selected' : ''}>Punkt 7.50</option></select></label>
      </div>
      ${v.vorlage === 'frei' ? `
        <p class="leise klein">Spalten an- und abschalten, umbenennen und mit den Pfeilen sortieren.</p>
        <table class="tabelle kompakt"><tbody>${v.spalten.map((s, i) => `<tr>
          <td><input type="checkbox" name="exAktiv${i}" ${s.aktiv ? 'checked' : ''} aria-label="${esc(feldTitel(s.feld))} exportieren"></td>
          <td><input name="exTitel${i}" value="${esc(s.titel)}" aria-label="Spaltenname"></td>
          <td class="leise klein">${esc(feldTitel(s.feld))}</td>
          <td><button type="button" class="text" data-a="exSpalte" data-i="${i}" data-schritt="-1" ${i === 0 ? 'disabled' : ''} aria-label="nach oben">↑</button>
            <button type="button" class="text" data-a="exSpalte" data-i="${i}" data-schritt="1" ${i === v.spalten.length - 1 ? 'disabled' : ''} aria-label="nach unten">↓</button></td></tr>`).join('')}</tbody></table>`
    : `
        <p class="leise klein">Eine Zeile je Mitarbeiter und Lohnart: Personalnummer, Name, Lohnart, Menge, Einheit, Monat.
          Die Lohnart-Nummern gibt das Lohnbüro bzw. der Steuerberater vor. Ohne Nummer wird der Wert nicht exportiert.
          Das genaue Importformat bitte einmal mit dem Lohnbüro abstimmen.</p>
        <table class="tabelle kompakt"><tbody>${R.LOHNART_FELDER.map((f) => `<tr><td>${esc(feldTitel(f))}</td>
          <td><input name="exLa_${f}" value="${esc(lohnarten[f] ?? '')}" placeholder="Lohnart" inputmode="numeric" aria-label="Lohnart für ${esc(feldTitel(f))}"></td></tr>`).join('')}</tbody></table>`}
      <button type="button" class="gross fuellung schmal" data-a="exportSpeichern">Vorlage speichern</button>
    </section>`;
}

/** Liest die Eingaben der Vorlage in L.exportEdit, bevor neu gezeichnet wird. */
function exportEditLesen() {
  const v = L.exportEdit;
  if (!v || !$('.export-einrichten')) return v;
  const feld = (n) => document.querySelector(`.export-einrichten [name="${n}"]`);
  v.trennzeichen = feld('exTrenn').value;
  v.dezimalzeichen = feld('exDezimal').value;
  if (v.vorlage === 'frei') {
    v.spalten.forEach((s, i) => {
      s.aktiv = feld(`exAktiv${i}`).checked;
      s.titel = feld(`exTitel${i}`).value.trim() || feldTitel(s.feld);
    });
  } else {
    v.lohnarten[v.vorlage] = Object.fromEntries(R.LOHNART_FELDER.map((f) => [f, feld(`exLa_${f}`).value.trim()]));
  }
  return v;
}

const exportDateiname = (art) => `Lohnexport_${L.export.monat}${L.exportFilter ? `_${L.export.daten.mitarbeiter.find((m) => m.id === L.exportFilter)?.name ?? ''}` : ''}.${art}`.replace(/[\\/:*?"<>|]/g, '-');

async function exportVerlaufLaden() {
  if (!L.exportVerlauf) return [];
  const { von, bis } = R.monatsTage(L.export.monat);
  const a = await rufe({ aktion: 'verlauf', von, bis });
  return a.ok ? a.verlauf : [];
}

/** Zeilen eines Mitarbeiters je Tag, für Excel und PDF. */
function tagZeilen(eintrag) {
  return eintrag.tage.map((t) => {
    const tag = t.tag;
    const marken = tag ? [R.hatNachtrag(tag) ? 'N' : '', R.hatKorrektur(tag) ? 'K' : '', tag.ende == null ? 'offen' : ''].filter(Boolean).join(' ') : '';
    return {
      datum: t.datum, wt: R.wochentag(t.datum).slice(0, 2),
      beginn: tag ? R.hm(t.ist.beginn) : '', ende: tag?.ende != null ? R.hm(t.ist.ende) : '',
      pause: t.ist ? t.ist.pause + t.ist.zusatz : null, stunden: t.ist ? t.ist.ist : null,
      soll: t.soll, diff: t.diff, abw: t.abwesenheit ?? (t.feiertag && !tag ? t.feiertag : ''), marken,
      bemerkung: tag?.bemerkung ?? '',
      nachtraege: tag ? [tag.erfasst ? `Tag ${R.erfasstText(tag.erfasst)}` : '',
        ...tag.eintraege.filter((e) => e.erfasst).map((e) => `${e.art === 'pause' ? 'Pause' : e.kunde} ${R.hm(e.beginn)}–${e.ende != null ? R.hm(e.ende) : ''}: ${R.erfasstText(e.erfasst)}`)].filter(Boolean) : [],
    };
  });
}

async function exportExcel() {
  const liste = exportListe();
  const verlauf = await exportVerlaufLaden();
  const felder = R.EXPORTFELDER.filter(([f]) => f !== 'monat');
  const wert = (feld, w) => {
    const einheit = R.EXPORTFELDER.find(([f]) => f === feld)[2];
    if (w[feld] == null) return '';
    return einheit === 'std' ? stdZahl(w[feld]) : w[feld];
  };
  const blaetter = [{
    name: `Übersicht ${L.export.monat}`,
    zeilen: [felder.map(([, t]) => t), ...liste.map(({ werte }) => felder.map(([f]) => wert(f, werte)))],
    breiten: felder.map(([f]) => (f === 'name' ? 24 : 14)),
  }];
  for (const e of liste) {
    const zeilen = tagZeilen(e);
    blaetter.push({
      name: `${e.werte.personalnummer} ${e.werte.name}`,
      zeilen: [
        ['Datum', 'Tag', 'Beginn', 'Ende', 'Pause (Std.)', 'Stunden', 'Soll', '+/−', 'Abwesenheit', 'Hinweis', 'Bemerkung', 'Nachgetragen'],
        ...zeilen.map((z) => [R.datumDe(z.datum), z.wt, z.beginn, z.ende, stdZahl(z.pause), stdZahl(z.stunden), stdZahl(z.soll), stdZahl(z.diff), z.abw, z.marken, z.bemerkung, z.nachtraege.join('; ')]),
        ['Summe', '', '', '', stdZahl(e.werte.pausen), stdZahl(e.werte.gearbeitet), stdZahl(e.werte.soll), stdZahl(e.werte.plusMinus)],
      ],
      breiten: [11, 5, 8, 8, 11, 10, 8, 8, 14, 9, 30, 50],
    });
  }
  if (L.exportVerlauf) {
    blaetter.push({
      name: 'Änderungen',
      zeilen: [['Zeitpunkt', 'Tag', 'Personalnummer', 'Name', 'Wer', 'Änderung'],
        ...verlauf.filter((a) => liste.some((e) => e.werte.personalnummer === a.personalnummer))
          .map((a) => [a.zeit ? new Date(a.zeit).toLocaleString('de-DE') : '', R.datumDe(a.datum), a.personalnummer, a.name, a.wer, a.text])],
      breiten: [18, 11, 14, 22, 22, 70],
    });
  }
  const { xlsx } = await import('./xlsx.js');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([xlsx(blaetter)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = exportDateiname('xlsx');
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function exportCsvLaden() {
  const v = exportVorlageAktuell();
  const { text, fehlend } = R.exportCsv(exportListe().map((e) => e.werte), v);
  herunterladen(exportDateiname('csv'), text);
  if (fehlend.length) melden(`Ohne Lohnart nicht exportiert: ${fehlend.join(', ')}. Bitte unten unter „Export einrichten“ ergänzen.`);
}

async function exportPdf() {
  const fenster = window.open('', '_blank');
  if (!fenster) {
    melden('Der Browser hat das Druckfenster blockiert. Bitte Pop-ups für diese Seite erlauben.');
    return;
  }
  const liste = exportListe();
  const verlauf = await exportVerlaufLaden();
  const firmenname = firma.firmenname || firma.appName;
  const titel = `Arbeitszeiten ${monatTitel(L.export.monat)}`;
  const erstellt = new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  const d = (ms) => (ms == null ? '' : R.dezimal(ms));
  const pm = (ms) => (ms == null ? '' : R.plusMinus(ms));
  const konto = modul('zeitkonto');
  const uebersicht = `
    <section>
      <h1>${esc(titel)}</h1>
      <p>${esc(firmenname)} · ${liste.length} Mitarbeiter · Stunden dezimal</p>
      <table>
        <thead><tr><th>Pers.-Nr.</th><th>Name</th><th>Arb.-Tage</th><th>Soll</th><th>Ist</th><th>+/−</th><th>Abgegolten</th><th>Ausgezahlt</th>
          ${konto ? '<th>Konto</th>' : ''}<th>Urlaub</th><th>Krank</th><th>Sonst.</th><th>Sa/So/FT</th>${modul('urlaub') ? '<th>Resturlaub</th>' : ''}</tr></thead>
        <tbody>${liste.map(({ werte: w }) => `<tr><td>${esc(w.personalnummer)}</td><td>${esc(w.name)}</td><td>${w.arbeitstage}</td><td>${d(w.soll)}</td><td>${d(w.ist)}</td>
          <td>${pm(w.plusMinus)}</td><td>${w.abgegolten ? d(w.abgegolten) : ''}</td><td>${w.ausgezahlt ? d(w.ausgezahlt) : ''}</td>${konto ? `<td>${pm(w.saldo)}</td>` : ''}
          <td>${w.urlaub || ''}</td><td>${w.krank || ''}</td><td>${w.berufsschule + w.freizeitausgleich + w.unbezahlt + w.sonstige || ''}</td>
          <td>${w.samstag + w.sonntag + w.feiertag ? d(w.samstag + w.sonntag + w.feiertag) : ''}</td>${modul('urlaub') ? `<td>${w.resturlaub ?? ''}</td>` : ''}</tr>`).join('')}</tbody>
      </table>
      <p class="klein">Ist = gearbeitete Stunden nach Rundung und gesetzlicher Pause plus Gutschrift für Abwesenheiten (Urlaub, krank, Berufsschule).
        +/− je Tag gegen das Tagessoll gerechnet und für den Monat summiert.</p>
    </section>`;
  const seiten = liste.map((e) => {
    const w = e.werte;
    const zeilen = tagZeilen(e);
    const fuss = zeilen.flatMap((z) => z.nachtraege.map((n) => `${R.datumKurz(z.datum)} ${n}`));
    const aend = verlauf.filter((a) => a.personalnummer === w.personalnummer);
    return `
    <section class="seite">
      <h2>${esc(w.name)} <small>Personalnummer ${esc(w.personalnummer)}</small></h2>
      <p>${esc(titel)}</p>
      <table>
        <thead><tr><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pause</th><th>Stunden</th><th>Soll</th><th>+/−</th><th>Abwesenheit</th><th>Hinweis</th><th>Bemerkung</th></tr></thead>
        <tbody>${zeilen.map((z) => `<tr><td>${z.wt} ${R.datumKurz(z.datum)}</td><td>${z.beginn}</td><td>${z.ende}</td><td>${z.pause ? d(z.pause) : ''}</td>
          <td>${z.stunden != null ? d(z.stunden) : ''}</td><td>${z.soll ? d(z.soll) : ''}</td><td>${z.diff != null && (z.soll || z.stunden) ? pm(z.diff) : ''}</td>
          <td>${esc(z.abw)}</td><td>${esc(z.marken)}</td><td>${esc(z.bemerkung)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th>Summe</th><th></th><th></th><th>${d(w.pausen)}</th><th>${d(w.gearbeitet)}</th><th>${d(w.soll)}</th><th>${pm(w.plusMinus)}</th><th colspan="3"></th></tr></tfoot>
      </table>
      <p class="klein">Ist gesamt ${d(w.ist)} Std.${w.gutschrift ? ` (davon ${d(w.gutschrift)} Std. Gutschrift für Abwesenheiten)` : ''}${w.abgegolten ? ` · abgegolten ${d(w.abgegolten)}` : ''}${w.ausgezahlt ? ` · ausgezahlt ${d(w.ausgezahlt)}` : ''}${konto && w.saldo != null ? ` · Stundenkonto am Monatsende ${pm(w.saldo)} Std.` : ''}${w.resturlaub != null ? ` · Resturlaub ${w.resturlaub} Tage` : ''}</p>
      <p class="klein">N = enthält Nachträge, K = korrigiert. Beginn und Ende nach Rundung.</p>
      ${fuss.length ? `<p class="klein"><b>Nachträge:</b><br>${fuss.map(esc).join('<br>')}</p>` : ''}
      ${L.exportVerlauf ? `<p class="klein"><b>Änderungsverlauf:</b><br>${aend.length ? aend.map((a) => `${R.datumKurz(a.datum)} · ${a.zeit ? new Date(a.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''} · ${esc(a.wer)}: ${esc(a.text)}`).join('<br>') : 'keine'}</p>` : ''}
      <div class="unterschriften"><span>Datum, Unterschrift ${esc(w.name)}</span><span>Datum, Unterschrift Arbeitgeber</span></div>
    </section>`;
  });
  fenster.document.write(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(titel)}</title><style>
    @page { size: A4; margin: 16mm 12mm 16mm;
      @top-left { content: "${esc(firmenname).replace(/"/g, '')} · ${esc(titel)}"; font: 8pt Arial, sans-serif; color: #555; }
      @bottom-left { content: "Erstellt am ${erstellt}"; font: 8pt Arial, sans-serif; color: #555; }
      @bottom-right { content: "Seite " counter(page) " von " counter(pages); font: 8pt Arial, sans-serif; color: #555; } }
    body { font: 9pt/1.35 Arial, sans-serif; margin: 0; color: #000; }
    h1 { font-size: 15pt; margin: 0 0 2mm; } h2 { font-size: 13pt; margin: 0 0 1mm; } h2 small { font-size: 9pt; font-weight: normal; color: #444; }
    table { width: 100%; border-collapse: collapse; margin: 3mm 0; }
    th, td { border-bottom: 0.5pt solid #bbb; padding: 1mm 1.5mm; text-align: left; vertical-align: top; }
    thead th, tfoot th { background: #eee; } td:nth-child(n+3) { white-space: nowrap; }
    .seite { break-before: page; } .klein { font-size: 8pt; color: #333; }
    .unterschriften { display: flex; gap: 15mm; margin-top: 16mm; break-inside: avoid; }
    .unterschriften span { flex: 1; border-top: 0.5pt solid #000; padding-top: 1.5mm; font-size: 8pt; }
  </style></head><body>${uebersicht}${seiten.join('')}</body></html>`);
  fenster.document.close();
  fenster.focus();
  fenster.print();
}

// ---------------------------------------------------------------- Leistungsnachweise

async function nachweiseLaden() {
  if (!L.nwMonat) L.nwMonat = R.monatVon(heute());
  const { von, bis } = R.monatsTage(L.nwMonat);
  const a = await rufe({ aktion: 'auswertung', von, bis: bis < heute() ? bis : heute() });
  if (!a.ok) return a;
  const n = await rufe({ aktion: 'nachweise', von, bis });
  if (!n.ok) return n;
  L.nwDaten = { monat: L.nwMonat, daten: a, nachweise: n.nachweise };
  L.nwAuswahl = new Set();
  return { ok: true };
}

function nachweisStatusText(n) {
  if (!n) return 'fehlt';
  if (n.geloescht) return 'gelöscht (Aufbewahrungsfrist abgelaufen)';
  if (n.signiert === 'Kunde') return `Unterschrift: ${n.unterzeichner}`;
  if (n.signiert === 'Mitarbeiter') return `vom Mitarbeiter signiert, Grund: ${n.grund}`;
  return 'ohne Unterschrift';
}

/** Je Mitarbeiter, Tag und Kunde eine Zeile: mit Nachweis oder "fehlt" (nur bei Mitarbeitern mit Fotos/Unterschrift). */
function nachweisZeilenListe() {
  const D = L.nwDaten;
  const zeilen = [];
  const genutzt = new Set();
  const jetzt = Date.now();
  for (const t of D.daten.tage) {
    const m = D.daten.mitarbeiter.find((x) => schluessel(x) === schluessel(t));
    if (!m) continue;
    const tag = t.tag;
    for (const kunde of [...new Set(tag.eintraege.filter((e) => e.art === 'auftrag' && e.kunde?.trim()).map((e) => e.kunde))]) {
      const n = D.nachweise.find((x) => x.datum === tag.datum && x.personalnummer === m.personalnummer && x.kunde === kunde);
      if (!n && !(m.fotos || m.unterschrift)) continue;
      if (n) genutzt.add(n.id);
      const eintr = tag.eintraege.filter((e) => e.art === 'auftrag' && e.kunde === kunde);
      zeilen.push({
        datum: tag.datum, name: m.name, personalnummer: m.personalnummer, kunde, n,
        ms: eintr.reduce((s, e) => s + R.eintragDauer(e, jetzt), 0),
        zeiten: n?.zeiten || eintr.map((e) => `${R.hm(e.beginn)}–${e.ende != null ? R.hm(e.ende) : 'läuft'}`).join(', '),
      });
    }
  }
  for (const n of D.nachweise) {
    if (!genutzt.has(n.id)) zeilen.push({ datum: n.datum, name: n.name, personalnummer: n.personalnummer, kunde: n.kunde, n, ms: n.stunden * 3600e3, zeiten: n.zeiten });
  }
  return zeilen
    .filter((z) => !L.nwKunde || z.kunde === L.nwKunde)
    .filter((z) => !L.nwPerson || z.personalnummer === L.nwPerson)
    .filter((z) => !L.nwStatus || (L.nwStatus === 'mit' ? z.n : L.nwStatus === 'ohne' ? !z.n : z.n?.signiert === 'Mitarbeiter'))
    .sort((a, b) => (a.datum === b.datum ? a.name.localeCompare(b.name, 'de') || a.kunde.localeCompare(b.kunde, 'de') : a.datum < b.datum ? 1 : -1));
}

function nachweiseHtml() {
  const monat = L.nwMonat ?? R.monatVon(heute());
  const D = L.nwDaten;
  const kopf = `
    <div class="leiste">
      <h2>Leistungsnachweise</h2>
      <button type="button" class="rund" data-a="nwBlaettern" data-schritt="-1" aria-label="Zurück">‹</button>
      <b class="zeitraum">${esc(monatTitel(monat))}</b>
      <button type="button" class="rund" data-a="nwBlaettern" data-schritt="1" aria-label="Weiter" ${monat >= R.monatVon(heute()) ? 'disabled' : ''}>›</button>
      ${ladezeile()}
    </div>`;
  if (!D || D.monat !== monat) return kopf + `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const alleZeilen = (() => {
    const merk = [L.nwKunde, L.nwPerson, L.nwStatus];
    L.nwKunde = L.nwPerson = L.nwStatus = '';
    const z = nachweisZeilenListe();
    [L.nwKunde, L.nwPerson, L.nwStatus] = merk;
    return z;
  })();
  const zeilen = nachweisZeilenListe();
  const kunden = [...new Set(alleZeilen.map((z) => z.kunde))].sort((a, b) => a.localeCompare(b, 'de'));
  const leute = [...new Map(alleZeilen.map((z) => [z.personalnummer, z.name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'de'));
  const auswaehlbar = zeilen.filter((z) => z.n && !z.n.geloescht);
  const fehlen = alleZeilen.filter((z) => !z.n).length;
  return kopf + `
    <div class="leiste filter">
      <select data-a="nwFilter" data-feld="nwKunde" aria-label="Kunde"><option value="">Alle Kunden</option>
        ${kunden.map((k) => `<option ${k === L.nwKunde ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
      <select data-a="nwFilter" data-feld="nwPerson" aria-label="Mitarbeiter"><option value="">Alle Mitarbeiter</option>
        ${leute.map(([nr, name]) => `<option value="${esc(nr)}" ${nr === L.nwPerson ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>
      <select data-a="nwFilter" data-feld="nwStatus" aria-label="Status">
        <option value="">Mit und ohne Nachweis</option>
        <option value="mit" ${L.nwStatus === 'mit' ? 'selected' : ''}>Nur mit Nachweis</option>
        <option value="ohne" ${L.nwStatus === 'ohne' ? 'selected' : ''}>Nur ohne Nachweis</option>
        <option value="selbst" ${L.nwStatus === 'selbst' ? 'selected' : ''}>Nur selbst signiert</option>
      </select>
      <span class="rechts">
        <button type="button" class="klein-knopf" data-a="nwDrucken" ${L.nwAuswahl.size ? '' : 'disabled'}>${L.nwAuswahl.size ? `${L.nwAuswahl.size} als PDF` : 'Auswählen für PDF'}</button>
      </span>
    </div>
    ${fehlen ? `<p class="leise klein">${fehlen} ${fehlen === 1 ? 'Auftrag' : 'Aufträge'} ohne Nachweis im Monat (nur bei Mitarbeitern, für die Fotos oder Unterschrift eingeschaltet sind). Der Nachweis ist freiwillig.</p>` : ''}
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr>
        <th><input type="checkbox" data-a="nwAlle" aria-label="Alle auswählen" ${auswaehlbar.length && auswaehlbar.every((z) => L.nwAuswahl.has(z.n.id)) ? 'checked' : ''}></th>
        <th>Datum</th><th>Mitarbeiter</th><th>Kunde</th><th>Zeiten</th><th class="zahl">Std.</th><th>Nachweis</th><th class="zahl">Fotos</th><th></th></tr></thead>
      <tbody>${zeilen.map((z) => `<tr class="${!z.n ? 'leise' : z.n.signiert === 'Mitarbeiter' ? 'selbst' : ''}">
        <td>${z.n && !z.n.geloescht ? `<input type="checkbox" data-a="nwWahl" data-id="${esc(z.n.id)}" ${L.nwAuswahl.has(z.n.id) ? 'checked' : ''} aria-label="Auswählen">` : ''}</td>
        <td>${R.wochentag(z.datum).slice(0, 2)} ${R.datumKurz(z.datum)}</td><td>${esc(z.name)}</td><td><b>${esc(z.kunde)}</b></td>
        <td class="klein">${esc(z.zeiten)}</td><td class="zahl">${R.dezimal(z.ms)}</td>
        <td>${z.n ? `<span class="nw-marke ${z.n.signiert === 'Mitarbeiter' ? 'selbst' : z.n.signiert === 'Kunde' ? 'kunde' : ''}">${esc(nachweisStatusText(z.n))}</span>` : '<span class="leise">fehlt</span>'}</td>
        <td class="zahl">${z.n?.fotos.length || ''}</td>
        <td>${z.n && !z.n.geloescht ? `<span class="knoepfe-zeile"><button type="button" class="text" data-a="nwAnsehen" data-id="${esc(z.n.id)}">Ansehen</button>
          ${z.n.pdfUrl ? `<a href="${esc(z.n.pdfUrl)}" target="_blank" rel="noopener">PDF</a>` : ''}</span>` : ''}</td></tr>`).join('')
        || '<tr><td colspan="9" class="leise">Keine Aufträge in diesem Monat.</td></tr>'}</tbody>
    </table></div>
    <p class="leise klein">PDF öffnet die Datei im Google Drive. Mehrere auswählen und „als PDF“ drucken, z. B. als Anlage zur Rechnung:
      im Druckdialog „Als PDF speichern“ wählen. Fotos, Unterschriften und PDFs werden nach ${L.einstellungen?.nachweis?.aufbewahrung ?? 10} Jahren gelöscht.</p>`;
}

const nwDateiCache = new Map();
async function nachweisDatei(dateiId) {
  if (!nwDateiCache.has(dateiId)) {
    const a = await rufe({ aktion: 'nachweisDatei', dateiId });
    if (!a.ok) throw new Error(a.fehler);
    nwDateiCache.set(dateiId, `data:${a.typ};base64,${a.daten}`);
  }
  return nwDateiCache.get(dateiId);
}

const nachweisFinden = (id) => (L.nwDaten?.nachweise ?? []).find((n) => n.id === id) ?? (L.daten?.nachweise ?? []).find((n) => n.id === id);

/** Fotos und Unterschrift eines Nachweises als HTML, für Dialog und Druck. */
async function nachweisBilder(n) {
  const fotos = await Promise.all(n.fotos.map(nachweisDatei));
  const unterschrift = n.unterschrift ? await nachweisDatei(n.unterschrift) : null;
  return { fotos, unterschrift };
}

async function nachweisAnsehen(id, ziel) {
  const n = nachweisFinden(id);
  if (!n) return;
  const box = ziel ?? (() => {
    const el = $('#dialog');
    el.innerHTML = `
      <div class="formular">
        <h2>Leistungsnachweis</h2>
        <p><b>${esc(n.kunde)}</b> · ${esc(R.datumLang(n.datum))} · ${esc(n.name)}</p>
        <p class="leise">${esc(n.zeiten)} · ${R.dezimal(n.stunden * 3600e3)} Std.${n.taetigkeit ? ` · ${esc(n.taetigkeit)}` : ''}</p>
        ${n.arbeiten ? `<p class="nw-arbeiten">${esc(n.arbeiten)}</p>` : ''}
        <div class="nw-ansicht">Wird geladen …</div>
        <div class="knoepfe">
          ${n.pdfUrl ? `<a class="text" href="${esc(n.pdfUrl)}" target="_blank" rel="noopener">PDF im Drive</a>` : ''}
          <button type="button" class="fuellung" data-a="dialogZu">Schließen</button>
        </div>
      </div>`;
    el.showModal();
    return el.querySelector('.nw-ansicht');
  })();
  box.textContent = 'Wird geladen …';
  try {
    const b = await nachweisBilder(n);
    box.innerHTML = `
      ${b.fotos.length ? `<div class="nw-galerie">${b.fotos.map((f) => `<a href="${f}" target="_blank"><img src="${f}" alt="Foto"></a>`).join('')}</div>` : ''}
      ${b.unterschrift ? `<div class="nw-unterschrift"><img src="${b.unterschrift}" alt="Unterschrift"><div>${esc(n.unterzeichner)}</div></div>` : '<p class="leise">Ohne Unterschrift.</p>'}
      ${n.signiert === 'Mitarbeiter' ? `<p class="nw-selbst">Vom Mitarbeiter signiert, Grund: ${esc(n.grund)}</p>` : ''}`;
  } catch (e) {
    box.textContent = e.message;
  }
}

/** Abschnitt im Tagesdialog: Nachweise dieses Tages. */
function nachweisTagHtml(p, datum) {
  if (!modul('nachweis')) return '';
  const liste = (L.daten?.nachweise ?? []).filter((n) => n.datum === datum && n.personalnummer === p.personalnummer);
  if (!liste.length) return '';
  return `<div class="block nw-tag"><b>Leistungsnachweise</b>${liste.map((n) => `
    <div class="nw-tagzeile">
      <span><b>${esc(n.kunde)}</b>: <span class="nw-marke ${n.signiert === 'Mitarbeiter' ? 'selbst' : n.signiert === 'Kunde' ? 'kunde' : ''}">${esc(nachweisStatusText(n))}</span>
        ${n.fotos.length ? `· ${n.fotos.length} ${n.fotos.length === 1 ? 'Foto' : 'Fotos'}` : ''}</span>
      ${n.geloescht ? '' : `<button type="button" class="text" data-a="nwTagAnsehen" data-id="${esc(n.id)}">Ansehen</button>
        ${n.pdfUrl ? `<a href="${esc(n.pdfUrl)}" target="_blank" rel="noopener">PDF</a>` : ''}`}
      <div class="nw-ansicht" data-id="${esc(n.id)}"></div>
    </div>`).join('')}</div>`;
}

/** Mehrere Nachweise in einem Druckfenster, je Nachweis eine Seite. */
async function nachweiseDrucken() {
  const fenster = window.open('', '_blank');
  if (!fenster) {
    melden('Der Browser hat das Druckfenster blockiert. Bitte Pop-ups für diese Seite erlauben.');
    return;
  }
  const liste = L.nwDaten.nachweise.filter((n) => L.nwAuswahl.has(n.id)).sort((a, b) => (a.datum < b.datum ? -1 : 1));
  melden(`${liste.length} Nachweise werden vorbereitet …`);
  const firmenname = firma.firmenname || firma.appName;
  const seiten = [];
  for (const n of liste) {
    let b = { fotos: [], unterschrift: null };
    try {
      b = await nachweisBilder(n);
    } catch (e) { /* ohne Bilder drucken */ }
    const zeile = (k, v) => (v ? `<tr><th>${k}</th><td>${esc(v)}</td></tr>` : '');
    seiten.push(`
      <section class="seite">
        <div class="firma">${esc(firmenname)}</div>
        <h1>Leistungsnachweis</h1>
        <table>${zeile('Kunde', n.kunde)}${zeile('Datum', R.datumDe(n.datum))}${zeile('Zeiten', n.zeiten)}
          ${zeile('Dauer', `${R.dezimal(n.stunden * 3600e3)} Std.`)}${zeile('Tätigkeit', n.taetigkeit)}${zeile('Mitarbeiter', n.name)}</table>
        ${n.arbeiten ? `<b>Ausgeführte Arbeiten</b><div class="arbeiten">${esc(n.arbeiten)}</div>` : ''}
        ${b.fotos.length ? `<b>Fotos</b><div class="fotos">${b.fotos.map((f) => `<img src="${f}">`).join('')}</div>` : ''}
        ${b.unterschrift ? `<div class="sig"><p>Mit der Unterschrift werden die oben genannten Arbeiten und Zeiten bestätigt.</p>
          <img src="${b.unterschrift}"><div>${esc(n.unterzeichner)}, ${R.datumDe(n.datum)}</div>
          ${n.signiert === 'Mitarbeiter' ? `<div class="selbst">Vom Mitarbeiter signiert, Grund: ${esc(n.grund)}</div>` : ''}</div>` : '<p class="klein">Ohne Unterschrift.</p>'}
      </section>`);
  }
  fenster.document.write(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Leistungsnachweise</title><style>
    @page { size: A4; margin: 15mm; @bottom-right { content: "Seite " counter(page) " von " counter(pages); font: 8pt Arial, sans-serif; color: #555; } }
    body { font: 10.5pt/1.4 Arial, sans-serif; margin: 0; color: #000; }
    .seite + .seite { break-before: page; } .firma { font-size: 13pt; font-weight: bold; margin-bottom: 5mm; }
    h1 { font-size: 16pt; margin: 0 0 4mm; } table { border-collapse: collapse; margin-bottom: 5mm; }
    th { text-align: left; padding: 1mm 4mm 1mm 0; color: #333; vertical-align: top; } td { padding: 1mm 0; }
    .arbeiten { white-space: pre-wrap; border: 0.5pt solid #999; padding: 3mm; margin: 1mm 0 5mm; }
    .fotos img { width: 80mm; max-height: 70mm; object-fit: contain; margin: 1mm 3mm 3mm 0; border: 0.5pt solid #999; }
    .sig img { height: 28mm; border-bottom: 0.5pt solid #000; display: block; } .sig { break-inside: avoid; }
    .selbst { border: 1pt solid #b00; color: #b00; padding: 2mm 3mm; margin-top: 3mm; font-weight: bold; } .klein { font-size: 8.5pt; color: #444; }
  </style></head><body>${seiten.join('')}</body></html>`);
  fenster.document.close();
  fenster.focus();
  fenster.print();
}

function feiertagsListe(bundesland) {
  const jahr = Number(heute().slice(0, 4));
  return `Feiertage ${jahr} in ${esc(R.BUNDESLAENDER[bundesland])}:<br>`
    + Object.entries(R.feiertage(jahr, bundesland)).sort().map(([d, n]) => `${R.datumKurz(d)} ${esc(n)}`).join('<br>');
}

function einstellungenHtml() {
  const e = L.einstellungen;
  if (!e) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  const schalter = (id, titel, text) => `
    <label class="schalter"><span><b>${titel}</b><small>${text}</small></span>
      <input type="checkbox" name="modul_${id}" ${e.module[id] ? 'checked' : ''}></label>`;
  return `
    <div class="leiste"><h2>Einstellungen</h2>${ladezeile()}</div>
    <p class="leise">Diesen Reiter sehen nur Admins. Abgeschaltete Module verschwinden aus der App und der Büro-Seite.
      Bereits gespeicherte Daten bleiben erhalten und sind beim Wiedereinschalten wieder da.</p>
    <div class="zwei">
      <section class="karte block"><h3>Module</h3>
        <div class="schalter fest"><span><b>Grundfunktion</b><small>Arbeitsbeginn, Pause, Feierabend, Korrekturen. Immer an.</small></span></div>
        ${schalter('auftraege', 'Aufträge', 'Kunde und Tätigkeit je Auftrag. Aus: nur Arbeitsbeginn, Pause und Feierabend.')}
        ${schalter('standort', 'Standort', 'Mitarbeiter können beim Arbeitsbeginn freiwillig den Standort mitspeichern.')}
        ${schalter('live', 'Live-Ansicht', 'Das Büro sieht, wer gerade arbeitet und bei welchem Kunden.')}
        ${schalter('zeitkonto', 'Arbeitszeitkonto', 'Sollzeit, Plus- und Minusstunden, gesetzliche Pause, Rundung, Abgeltung, Auszahlung, Monatsabschluss. Einstellungen je Mitarbeiter im Reiter Mitarbeiter.')}
        <label class="feld eingerueckt"><span>Stundenkonto beginnt am</span><input type="date" name="kontobeginn" value="${esc(e.kontobeginn)}"></label>
        ${schalter('urlaub', 'Urlaub und Abwesenheiten', 'Urlaubsanspruch nach BUrlG, Urlaubskonto, krank, Berufsschule, Freizeitausgleich, Hinweis zum Verfall.')}
        <div class="eingerueckt-block">
          <label class="feld eingerueckt"><span>Urlaubskonto ab Jahr</span><input type="number" name="urlaubBeginn" min="2000" max="2100" value="${e.urlaub?.beginn ?? ''}" placeholder="${heute().slice(0, 4)}"></label>
          <label class="haken"><input type="checkbox" name="urlaubVerfall" ${e.urlaub?.verfall ? 'checked' : ''}> Resturlaub verfällt am 31.03. des Folgejahres
            <small class="leise">Nur bei Mitarbeitern, die rechtzeitig schriftlich darauf hingewiesen wurden (BAG/EuGH). Den Hinweis erstellt die Büro-Seite.</small></label>
          <label class="feld eingerueckt"><span>Erinnerung an den Hinweis ab (Tag.Monat.)</span><input name="urlaubErinnerung" value="${esc(e.urlaub?.erinnerung ?? '01.12.')}"></label>
        </div>
        ${schalter('urlaubsplaner', 'Urlaubsplaner', 'Urlaub im Voraus eintragen, Übersicht für alle, Betriebsurlaub. Braucht das Modul Urlaub.')}
        <label class="feld eingerueckt"><span>Warnung ab so vielen gleichzeitig Abwesenden</span><input type="number" name="urlaubMax" min="1" value="${e.urlaub?.maxAbwesend ?? ''}" placeholder="keine"></label>
        ${schalter('lohnexport', 'Lohnexport', 'Monatsübersicht für die Lohnbuchhaltung als CSV (DATEV, Lexware oder frei), Excel und PDF. Einrichten im Reiter Lohnexport.')}
        ${schalter('nachweis', 'Leistungsnachweis', 'Fotos und Kundenunterschrift je Kunde und Tag, freiwillig in der App. Wer es nutzt, wird je Mitarbeiter eingestellt. Braucht das Modul Aufträge.')}
        <label class="feld eingerueckt"><span>Fotos und Unterschriften aufbewahren (Jahre)</span><input type="number" name="nachweisJahre" min="1" max="30" value="${e.nachweis?.aufbewahrung ?? 10}"></label>
      </section>
      <section class="karte block"><h3>Firma</h3>
        <label class="feld"><span>Bundesland, für die Feiertage</span>
          <select name="bundesland">${Object.entries(R.BUNDESLAENDER).map(([k, n]) => `<option value="${k}" ${k === e.bundesland ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <p class="leise klein" id="ftliste">${feiertagsListe(e.bundesland)}</p>
      </section>
    </div>
    <button type="button" class="gross fuellung schmal" data-a="einstellungenSpeichern">Speichern</button>`;
}

// Kryptografischer Zufall, 6 Ziffern, auch mit führender Null.
const zufallsPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');

function listenHtml() {
  if (!L.listen) return `<p class="leise">${L.laedt ? 'Wird geladen …' : ''}</p>`;
  return `
    <div class="leiste"><h2>Kunden & Tätigkeiten</h2>${ladezeile()}</div>
    <p class="leise">Diese Vorschläge sehen alle Mitarbeiter beim Starten eines Auftrags. Eine Zeile pro Eintrag. Was ein Mitarbeiter selbst eintippt, merkt sich sein Handy zusätzlich.</p>
    <div class="zwei">
      <label class="feld"><span>Kunden / Aufträge</span><textarea name="kunden" rows="16">${esc(L.listen.kunden.join('\n'))}</textarea></label>
      <label class="feld"><span>Tätigkeiten</span><textarea name="taetigkeiten" rows="16">${esc(L.listen.taetigkeiten.join('\n'))}</textarea></label>
    </div>
    <button type="button" class="gross fuellung schmal" data-a="listenSpeichern">Speichern</button>`;
}

// ---------------------------------------------------------------- Tag ansehen und korrigieren

function tagDialog(personSchluessel, datum, neu) {
  const p = L.daten.mitarbeiter.find((m) => schluessel(m) === personSchluessel)
    ?? L.daten.tage.find((t) => schluessel(t) === personSchluessel);
  const person = { id: p.id, name: p.name, personalnummer: p.personalnummer };
  const original = neu
    ? { datum, beginn: R.zeitpunkt(datum, '07:00'), ende: R.zeitpunkt(datum, '16:00'), bemerkung: '', ort: null, korrigiert: false, nachgetragen: true, eintraege: [] }
    : structuredClone(tagVon(p, datum));
  const offen = !neu && R.istOffen(original);
  const vorschlaege = [...new Set([...(L.listen?.kunden ?? []), ...firma.kunden,
    ...L.daten.tage.flatMap((t) => t.tag.eintraege.map((e) => e.kunde))].filter(Boolean))];
  const taetigkeiten = [...new Set([...(L.listen?.taetigkeiten ?? []), ...firma.taetigkeiten].filter(Boolean))];

  const eintragZeile = (e) => `
    <tr data-id="${esc(e?.id ?? neueId())}">
      <td><select name="art"><option value="auftrag">Auftrag</option>${firma.pausenErfassen || e?.art === 'pause' ? `<option value="pause" ${e?.art === 'pause' ? 'selected' : ''}>Pause</option>` : ''}</select></td>
      <td><input name="kunde" list="kundenliste" value="${esc(e?.kunde)}"></td>
      <td><input name="taetigkeit" list="taetigkeitenliste" value="${esc(e?.taetigkeit)}"></td>
      <td><input type="time" name="beginn" value="${e ? R.hm(e.beginn) : ''}"></td>
      <td><input type="time" name="ende" value="${e?.ende != null ? R.hm(e.ende) : ''}"></td>
      <td class="leise klein nachtraginfo">${esc(R.erfasstText(e?.erfasst)) || (e ? '' : 'neu, wird als nachgetragen gekennzeichnet')}</td>
      <td><button type="button" class="text gefahr" data-a="zeileWeg" title="Eintrag löschen">✕</button></td>
    </tr>`;

  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular breit-dialog">
      <h2>${esc(person.name)} · ${esc(R.datumLang(datum))}</h2>
      ${neu ? `<p class="marke">Wird als nachgetragen gekennzeichnet</p>
        ${modul('urlaub') && p.personalnummer ? `<button type="button" class="text" data-a="abwStatt" data-pnr="${esc(p.personalnummer)}" data-datum="${datum}">Stattdessen Abwesenheit eintragen (Urlaub, krank …)</button>` : ''}` : ''}
      ${offen ? '<p class="warnung-text">Dieser Tag läuft noch auf dem Handy. Speichern Sie hier, gilt Ihre Fassung. Was der Mitarbeiter danach noch auf dem Handy ändert, wird nicht übernommen, er bekommt einen Hinweis.</p>' : ''}
      ${!neu && original.erfasst ? `<p class="leise klein">Tag ${esc(R.erfasstText(original.erfasst))}</p>` : ''}
      ${!neu && original.ort ? `<p class="leise klein">Standort beim Arbeitsbeginn: ${original.ort.breite.toFixed(5)}, ${original.ort.laenge.toFixed(5)} (±${Math.round(original.ort.genauigkeit)} m)</p>` : ''}
      <div class="tagzeiten">
        <label class="feld"><span>Arbeitsbeginn</span><input type="time" name="tagBeginn" value="${R.hm(original.beginn)}" required></label>
        <label class="feld"><span>Arbeitsende</span><input type="time" name="tagEnde" value="${original.ende != null ? R.hm(original.ende) : ''}" ${offen ? 'disabled' : ''}></label>
        ${offen ? '<label class="feld haken"><input type="checkbox" name="abschliessen"> Tag abschließen</label>' : ''}
      </div>
      <div class="tabellenrahmen"><table class="tabelle eintraege">
        <thead><tr><th>Art</th><th>${esc(firma.begriffe.kunde)}</th><th>${esc(firma.begriffe.taetigkeit)}</th><th>Beginn</th><th>Ende</th><th>Nachtrag</th><th></th></tr></thead>
        <tbody>${original.eintraege.map(eintragZeile).join('')}</tbody>
      </table></div>
      <button type="button" class="text" data-a="zeileNeu">+ Eintrag hinzufügen</button>
      <label class="feld"><span>Bemerkung</span><input name="bemerkung" value="${esc(original.bemerkung)}"></label>
      <div class="vorschau"></div>
      ${!neu ? nachweisTagHtml(p, datum) : ''}
      ${!neu && p.personalnummer ? `<details class="verlauf" data-pnr="${esc(p.personalnummer)}" data-datum="${datum}"><summary>Änderungsverlauf</summary><div class="verlaufliste leise">Wird geladen …</div></details>` : ''}
      <p class="fehler dialogfehler" role="alert"></p>
      <div class="knoepfe">
        <button type="button" class="text" data-a="dialogZu">Abbrechen</button>
        <button type="submit" class="fuellung ok">Speichern</button>
      </div>
      <datalist id="kundenliste">${vorschlaege.map((k) => `<option value="${esc(k)}">`).join('')}</datalist>
      <datalist id="taetigkeitenliste">${taetigkeiten.map((k) => `<option value="${esc(k)}">`).join('')}</datalist>
    </form>`;

  /** Liest das Formular als Tag; null-Felder und Fehler kommen getrennt zurück. */
  function lesenAusFormular() {
    const f = el.querySelector('form');
    const beginnText = f.elements.tagBeginn.value;
    if (!beginnText) return { fehler: 'Bitte den Arbeitsbeginn eintragen.' };
    const beginn = R.zeitpunkt(datum, beginnText);
    const basis = { ...original, beginn };
    const abgeschlossen = !offen || f.elements.abschliessen?.checked;
    f.elements.tagEnde.disabled = !abgeschlossen;
    if (abgeschlossen && !f.elements.tagEnde.value) return { fehler: 'Bitte das Arbeitsende eintragen.' };
    const ende = abgeschlossen ? R.aufloesen(basis, f.elements.tagEnde.value) : null;
    const zeilen = [...f.querySelectorAll('tbody tr')];
    const eintraege = [];
    for (const z of zeilen) {
      const feld = (n) => z.querySelector(`[name="${n}"]`).value.trim();
      const art = feld('art');
      z.querySelector('[name="kunde"]').disabled = art === 'pause';
      z.querySelector('[name="taetigkeit"]').disabled = art === 'pause';
      if (!feld('beginn')) return { fehler: 'Bei jedem Eintrag bitte den Beginn eintragen.' };
      const alt = original.eintraege.find((e) => e.id === z.dataset.id);
      const e = {
        id: z.dataset.id, art,
        kunde: art === 'auftrag' ? feld('kunde') : '', taetigkeit: art === 'auftrag' ? feld('taetigkeit') : '',
        beginn: R.aufloesen(basis, feld('beginn')),
        ende: feld('ende') ? R.aufloesen(basis, feld('ende')) : null,
        korrigiert: alt?.korrigiert ?? false, nachgetragen: alt ? alt.nachgetragen : true,
      };
      if (alt && (alt.beginn !== e.beginn || alt.ende !== e.ende || alt.kunde !== e.kunde || alt.taetigkeit !== e.taetigkeit || alt.art !== e.art)) e.korrigiert = true;
      eintraege.push(e);
    }
    eintraege.sort((a, b) => a.beginn - b.beginn);
    // Offen darf nur der letzte Eintrag eines offenen Tages sein; beim Abschluss endet er mit dem Tag.
    for (const [i, e] of eintraege.entries()) {
      if (e.ende == null && (ende != null ? false : i !== eintraege.length - 1)) return { fehler: 'Nur der letzte Eintrag darf ohne Ende sein.' };
      if (e.ende == null && ende != null) e.ende = Math.max(ende, e.beginn);
    }
    const geaendert = beginn !== original.beginn || ende !== original.ende
      || JSON.stringify(eintraege) !== JSON.stringify(original.eintraege);
    const tag = {
      ...original, beginn, ende, bemerkung: f.elements.bemerkung.value.trim(), eintraege,
      // Wie in der App: geänderte Tageszeiten oder gelöschte Einträge kennzeichnen den ganzen Tag.
      korrigiert: !neu && (original.korrigiert || beginn !== original.beginn || ende !== original.ende
        || original.eintraege.some((alt) => !eintraege.some((e) => e.id === alt.id))),
    };
    const jetzt = Date.now();
    for (const e of eintraege) {
      const fehler = R.pruefeEintrag(tag, e, jetzt);
      if (fehler) return { fehler: `${e.art === 'pause' ? 'Pause' : e.kunde || 'Eintrag'} ab ${R.hm(e.beginn)}: ${fehler}` };
    }
    const fehler = R.pruefeTag(tag, jetzt);
    return fehler ? { fehler } : { tag, geaendert: neu || geaendert || tag.bemerkung !== original.bemerkung };
  }

  function pruefen() {
    const r = lesenAusFormular();
    el.querySelector('.dialogfehler').textContent = r.fehler ?? '';
    el.querySelector('.ok').disabled = !!r.fehler || !r.geaendert;
    const t = r.tag;
    el.querySelector('.vorschau').innerHTML = t ? (() => {
      const ende = t.ende ?? Date.now();
      const zeile = (n, w, fett) => `<div class="kopfzeile ${fett ? 'fett' : ''}"><span>${esc(n)}</span><span>${w}</span></div>`;
      return R.jeKunde(t, ende).map(([k, ms]) => zeile(k, R.dezimal(ms))).join('')
        + (R.ohneAuftrag(t, ende) > 0 ? zeile('Ohne Auftrag', R.dezimal(R.ohneAuftrag(t, ende))) : '')
        + (R.pausenzeit(t, ende) > 0 ? zeile('Pause (abgezogen)', R.dezimal(R.pausenzeit(t, ende))) : '')
        + (modul('zeitkonto') ? (() => {
          const it = R.istTag(t, p, Date.now());
          return (it.zusatz ? zeile('Gesetzliche Pause ergänzt', R.dezimal(it.zusatz)) : '')
            + (p.rundung && (it.beginn !== t.beginn || (t.ende != null && it.ende !== t.ende))
              ? zeile(`Gerundet auf ${p.rundung} Min.`, `${R.hm(it.beginn)} – ${t.ende != null ? R.hm(it.ende) : ''}`) : '')
            + zeile('Arbeitszeit', `${R.dezimal(it.ist)} Std.`, true);
        })() : zeile('Arbeitszeit', `${R.dezimal(R.arbeitszeit(t, ende))} Std.`, true));
    })() : '';
  }

  async function speichern() {
    const r = lesenAusFormular();
    if (r.fehler || !r.tag) return;
    const tag = { ...r.tag, version: 0, imBuero: null };
    const knopf = el.querySelector('.ok');
    knopf.disabled = true;
    knopf.textContent = 'Speichert …';
    const antwort = await rufe({
      aktion: 'tagAendern',
      mitarbeiter: person,
      tag,
      ereignisse: [{
        zeit: Date.now(),
        text: `${neu ? 'Tag nachgetragen' : 'Tag korrigiert'}: ${R.hm(tag.beginn)} – ${tag.ende != null ? R.hm(tag.ende) : 'offen'} Uhr, `
          + `${tag.eintraege.length} Einträge, ${R.dezimal(R.arbeitszeit(tag, tag.ende ?? Date.now()))} Std.`,
      }],
      abschluss: tag.ende != null ? R.bericht(tag, person, firma) : null,
    });
    if (!antwort.ok) {
      el.querySelector('.dialogfehler').textContent = antwort.fehler;
      knopf.textContent = 'Speichern';
      knopf.disabled = false;
      return;
    }
    el.close();
    melden(`${person.name}, ${R.datumKurz(datum)}: gespeichert${tag.ende != null ? ', Stundenzettel erneuert' : ''}.`);
    laden();
  }

  el.dialogLogik = { pruefen, speichern, eintragZeile };
  el.showModal();
  pruefen();
}

// ---------------------------------------------------------------- Export

function csv(zeilen) {
  const t = firma.csv.trennzeichen;
  const zelle = (w) => {
    let s = String(w ?? '');
    if (/^\s*[=+\-@]/.test(s)) s = `'${s}`;
    return s.includes(t) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + zeilen.map((z) => z.map(zelle).join(t)).join('\r\n') + '\r\n';
}

function herunterladen(name, inhalt) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([inhalt], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function exportDaten() {
  const leute = new Set(leuteImZeitraum().map(schluessel));
  return L.daten.tage.filter((t) => leute.has(schluessel(t)))
    .sort((a, b) => (a.tag.datum < b.tag.datum ? -1 : a.tag.datum > b.tag.datum ? 1 : a.name.localeCompare(b.name, 'de')));
}

const dez = (ms) => R.dezimal(ms, firma.csv.dezimalzeichen);
const dateiname = (art) => `${art}_${L.daten.von}_bis_${L.daten.bis}${L.filter
  ? `_${(leuteImZeitraum()[0]?.name ?? '').replace(/[^\p{L}\p{N}]+/gu, '_')}` : ''}.csv`;

function exportTage() {
  const zeilen = [['Datum', 'Wochentag', 'Mitarbeiter', 'Personalnummer', 'Status', 'Beginn', 'Ende', 'Pausenstunden', 'Arbeitsstunden', 'Nachgetragen', 'Korrigiert', 'Bemerkung']];
  for (const { name, personalnummer, tag } of exportDaten()) {
    const ende = tag.ende ?? Date.now();
    zeilen.push([R.datumDe(tag.datum), R.wochentag(tag.datum), name, personalnummer, R.istOffen(tag) ? 'offen' : 'abgeschlossen',
      R.hm(tag.beginn), tag.ende ? R.hm(tag.ende) : '', dez(R.pausenzeit(tag, ende)), dez(R.arbeitszeit(tag, ende)),
      tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen) ? 'ja' : 'nein',
      tag.korrigiert || tag.eintraege.some((e) => e.korrigiert) ? 'ja' : 'nein', tag.bemerkung]);
  }
  herunterladen(dateiname('Tage'), csv(zeilen));
}

function exportEinzeln() {
  const zeilen = [['Datum', 'Wochentag', 'Mitarbeiter', 'Personalnummer', 'Art', 'Kunde', 'Tätigkeit', 'Beginn', 'Ende', 'Stunden', 'Nachgetragen', 'Korrigiert']];
  for (const { name, personalnummer, tag } of exportDaten()) {
    const ende = tag.ende ?? Date.now();
    for (const e of tag.eintraege) {
      zeilen.push([R.datumDe(tag.datum), R.wochentag(tag.datum), name, personalnummer, e.art === 'pause' ? 'Pause' : 'Auftrag',
        e.kunde, e.taetigkeit, R.hm(e.beginn), e.ende ? R.hm(e.ende) : '', dez(R.eintragDauer(e, ende)),
        e.nachgetragen ? 'ja' : 'nein', e.korrigiert ? 'ja' : 'nein']);
    }
    const rest = R.ohneAuftrag(tag, ende);
    if (rest > 0) zeilen.push([R.datumDe(tag.datum), R.wochentag(tag.datum), name, personalnummer, 'Ohne Auftrag', '', '', '', '', dez(rest), '', '']);
  }
  herunterladen(dateiname('Einzelnachweis'), csv(zeilen));
}

// ---------------------------------------------------------------- Bedienung

const aktionen = {
  reiter: (d) => {
    L.reiter = d.reiter;
    L.fehler = null;
    zeichnen();
    laden();
  },
  neuLaden: laden,
  abmelden,
  art: (d) => {
    L.art = d.art;
    L.versatz = 0;
    laden();
  },
  blaettern: (d) => {
    L.versatz = Number(d.schritt) === 0 ? 0 : Math.min(0, L.versatz + Number(d.schritt));
    laden();
  },
  ansicht: (d) => {
    L.ansicht = d.ansicht;
    zeichnen();
  },
  tagOeffnen: (d) => tagDialog(d.person, d.datum, false),
  tagAnlegen: (d) => tagDialog(d.person, d.datum, true),
  dialogZu: () => $('#dialog').close(),
  zeileNeu: () => {
    const el = $('#dialog');
    el.querySelector('tbody').insertAdjacentHTML('beforeend', el.dialogLogik.eintragZeile(null));
    el.querySelector('tbody tr:last-child [name="kunde"]').focus();
    el.dialogLogik.pruefen();
  },
  zeileWeg: (_, knopf) => {
    knopf.closest('tr').remove();
    $('#dialog').dialogLogik.pruefen();
  },
  exportTage,
  exportEinzeln,
  pinNeu: (_, knopf) => {
    knopf.parentElement.querySelector('input[name="pin"]').value = zufallsPin();
  },
  mitarbeiterOeffnen: (d) => mitarbeiterDialog(d.zeile),
  urlaubBlaettern: (d) => {
    L.urlaubJahr = (L.urlaubJahr ?? jetzigesJahr()) + Number(d.schritt);
    zeichnen();
  },
  urlaubPerson: (d) => urlaubPerson(d.pnr),
  abwNeu: (d) => abwesenheitDialog({ pnr: d.pnr ?? '', alle: !!d.alle }),
  abwOeffnen: (d) => {
    const quelle = L.reiter === 'stunden' ? L.daten : L.urlaub;
    const art = quelle?.abwesenheiten?.find((a) => a.personalnummer === d.pnr && a.datum === d.datum)?.art ?? 'Urlaub';
    abwesenheitDialog({ pnr: d.pnr, von: d.datum, bis: d.datum, art });
  },
  abwStatt: (d) => abwesenheitDialog({ pnr: d.pnr, von: d.datum, bis: d.datum }),
  abwBearbeiten: (d) => abwesenheitDialog({ pnr: d.pnr, von: d.von, bis: d.bis, art: d.art }),
  abwEntfernen: () => $('#dialog').dialogLogik.entfernen(),
  urlaubBuchungNeu: (d) => urlaubBuchungDialog(d.pnr ?? ''),
  urlaubStornieren: async (d, knopf) => {
    if (!confirm('Diese Urlaubsbuchung stornieren?')) return;
    knopf.disabled = true;
    const antwort = await rufe({ aktion: 'urlaubStornieren', buchungId: d.id });
    if (!antwort.ok) {
      melden(antwort.fehler);
      return;
    }
    L.urlaub.buchungen = antwort.buchungen;
    const pnr = L.urlaub.buchungen.find((b) => b.buchungId === d.id)?.personalnummer;
    zeichnen();
    if (pnr) urlaubPerson(pnr);
  },
  hinweisDrucken: async (d) => {
    const jahr = Number(d.jahr);
    const fenster = window.open('', '_blank');
    const leute = urlaubLeute(L.urlaub, jahr).filter((m) => m.aktiv && (d.pnr === '*' || m.personalnummer === d.pnr))
      .map((m) => ({ m, u: R.urlaubJahr(jahr, urlaubKontext(m)) })).filter(({ u }) => u && (u.rest > 0 || d.pnr !== '*'));
    for (const { m, u } of leute) {
      const antwort = await rufe({ aktion: 'hinweisSetzen', personalnummer: m.personalnummer, jahr, art: 'erstellt', rest: u.rest });
      if (antwort.ok) L.urlaub.hinweise = antwort.hinweise;
    }
    zeichnen();
    if (fenster) hinweiseDrucken(fenster, leute.map(({ m, u }) => hinweisBrief(m, jahr, u.rest)));
    else melden('Der Browser hat das Druckfenster blockiert. Bitte Pop-ups für diese Seite erlauben.');
  },
  hinweisUebergeben: async (d) => {
    const antwort = await rufe({ aktion: 'hinweisSetzen', personalnummer: d.pnr, jahr: Number(d.jahr), art: d.art });
    if (!antwort.ok) {
      melden(antwort.fehler);
      return;
    }
    L.urlaub.hinweise = antwort.hinweise;
    melden(d.art === 'uebergeben' ? 'Übergabe vermerkt.' : 'Zurückgenommen.');
  },
  formularAnsehen: async (d) => {
    const fenster = window.open('', '_blank');
    const antwort = await rufe({ aktion: 'formularLaden', personalnummer: d.pnr, jahr: Number(d.jahr) });
    if (!antwort.ok) {
      fenster?.close();
      melden(antwort.fehler);
      return;
    }
    const bytes = Uint8Array.from(atob(antwort.daten), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: antwort.typ }));
    if (fenster) fenster.location = url;
  },
  planBlaettern: (d) => {
    L.planMonat = Number(d.schritt) === 0 ? null : R.monatPlus(L.planMonat ?? R.monatVon(heute()), Number(d.schritt));
    L.auswahl = null;
    zeichnen();
  },
  planKlick: (d) => {
    const A = L.auswahl;
    if (!A || A.pnr !== d.pnr) {
      L.auswahl = { pnr: d.pnr, datum: d.datum };
      zeichnen();
      return;
    }
    L.auswahl = null;
    const [von, bis] = A.datum <= d.datum ? [A.datum, d.datum] : [d.datum, A.datum];
    const art = L.urlaub.abwesenheiten.find((a) => a.personalnummer === d.pnr && a.datum >= von && a.datum <= bis)?.art ?? 'Urlaub';
    zeichnen();
    abwesenheitDialog({ pnr: d.pnr, von, bis, art });
  },
  planAbbrechen: () => {
    L.auswahl = null;
    zeichnen();
  },
  drucken: () => window.print(),
  nwBlaettern: (d) => {
    L.nwMonat = R.monatPlus(L.nwMonat ?? R.monatVon(heute()), Number(d.schritt));
    laden();
  },
  nwAnsehen: (d) => nachweisAnsehen(d.id),
  nwTagAnsehen: (d) => nachweisAnsehen(d.id, document.querySelector(`#dialog .nw-ansicht[data-id="${CSS.escape(d.id)}"]`)),
  nwDrucken: nachweiseDrucken,
  exportBlaettern: (d) => {
    L.exportMonat = R.monatPlus(L.exportMonat ?? R.monatVon(heute()), Number(d.schritt));
    laden();
  },
  exportCsv: exportCsvLaden,
  exportExcel,
  exportPdf,
  exSpalte: (d) => {
    const v = exportEditLesen();
    const i = Number(d.i);
    const j = i + Number(d.schritt);
    [v.spalten[i], v.spalten[j]] = [v.spalten[j], v.spalten[i]];
    zeichnen();
  },
  exportSpeichern: async (_, knopf) => {
    const v = exportEditLesen();
    knopf.disabled = true;
    const antwort = await rufe({ aktion: 'exportEinstellen', vorlage: v });
    knopf.disabled = false;
    if (!antwort.ok) {
      melden(antwort.fehler);
      return;
    }
    L.einstellungen = antwort.einstellungen;
    L.exportEdit = null;
    melden('Vorlage gespeichert.');
  },
  kontoBlaettern: (d) => {
    L.kontoMonat = R.monatPlus(L.kontoMonat, Number(d.schritt));
    laden();
  },
  kontoPerson: (d) => {
    const [j, m] = L.kontoMonat.split('-').map(Number);
    const [hj, hm] = heute().split('-').map(Number);
    L.reiter = 'stunden';
    L.art = 'monat';
    L.versatz = (j - hj) * 12 + (m - hm);
    L.filter = d.id;
    L.ansicht = 'tage';
    laden();
  },
  buchungNeu: buchungDialog,
  buchungStornieren: async (d, knopf) => {
    if (!confirm('Diese Buchung stornieren? Sie bleibt durchgestrichen sichtbar.')) return;
    knopf.disabled = true;
    const antwort = await rufe({ aktion: 'buchungStornieren', buchungId: d.id });
    if (!antwort.ok) {
      L.fehler = antwort.fehler;
      zeichnen();
      return;
    }
    L.konto.buchungen = antwort.buchungen;
    melden('Storniert.');
  },
  monatAbschliessen,
  abschlussAufheben: async () => {
    if (!confirm(`Abschluss ${monatTitel(L.kontoMonat)} aufheben? Danach lassen sich Tage und Buchungen wieder ändern.`)) return;
    const antwort = await rufe({ aktion: 'abschlussAufheben', monat: L.kontoMonat });
    if (!antwort.ok) {
      L.fehler = antwort.fehler;
      zeichnen();
      return;
    }
    L.fehler = null;
    await laden();
    melden('Abschluss aufgehoben.');
  },
  einstellungenSpeichern: async (_, knopf) => {
    const feld = (n) => document.querySelector(`[name="${n}"]`);
    knopf.disabled = true;
    const antwort = await rufe({
      aktion: 'einstellungenSpeichern',
      einstellungen: {
        module: {
          auftraege: feld('modul_auftraege').checked, standort: feld('modul_standort').checked, live: feld('modul_live').checked,
          zeitkonto: feld('modul_zeitkonto').checked, urlaub: feld('modul_urlaub').checked, urlaubsplaner: feld('modul_urlaubsplaner').checked,
          lohnexport: feld('modul_lohnexport').checked, nachweis: feld('modul_nachweis').checked,
        },
        nachweis: { aufbewahrung: feld('nachweisJahre').value },
        bundesland: feld('bundesland').value, kontobeginn: feld('kontobeginn').value,
        urlaub: {
          beginn: feld('urlaubBeginn').value, verfall: feld('urlaubVerfall').checked, erinnerung: feld('urlaubErinnerung').value,
          maxAbwesend: feld('urlaubMax').value,
        },
      },
    });
    knopf.disabled = false;
    if (!antwort.ok) {
      L.fehler = antwort.fehler;
      zeichnen();
      return;
    }
    L.fehler = null;
    L.einstellungen = antwort.einstellungen;
    L.daten = null;
    L.konto = null;
    L.urlaub = null;
    melden('Gespeichert. Die Handys übernehmen die Einstellungen beim nächsten Öffnen der App.');
  },
  listenSpeichern: async (_, knopf) => {
    const zeilen = (n) => $(`textarea[name="${n}"]`).value.split('\n').map((x) => x.trim()).filter(Boolean);
    knopf.disabled = true;
    const antwort = await rufe({ aktion: 'listenSpeichern', kunden: zeilen('kunden'), taetigkeiten: zeilen('taetigkeiten') });
    knopf.disabled = false;
    if (!antwort.ok) {
      L.fehler = antwort.fehler;
      zeichnen();
      return;
    }
    L.listen = antwort.listen;
    melden('Gespeichert. Die Handys bekommen die neuen Vorschläge beim nächsten Öffnen der App.');
  },
};

document.addEventListener('click', (ereignis) => {
  const el = ereignis.target.closest('[data-a]');
  if (!el || el.disabled || el.tagName === 'SELECT') return;
  const aktion = aktionen[el.dataset.a];
  if (!aktion) return;
  ereignis.preventDefault();
  aktion(el.dataset, el);
});

document.addEventListener('change', (ereignis) => {
  // Vorschau der Feiertage, gespeichert wird erst mit dem Knopf
  if (ereignis.target.name === 'bundesland') $('#ftliste').innerHTML = feiertagsListe(ereignis.target.value);
  if (ereignis.target.dataset.a === 'nwFilter') {
    L[ereignis.target.dataset.feld] = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'nwWahl') {
    if (ereignis.target.checked) L.nwAuswahl.add(ereignis.target.dataset.id);
    else L.nwAuswahl.delete(ereignis.target.dataset.id);
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'nwAlle') {
    const ids = nachweisZeilenListe().filter((z) => z.n && !z.n.geloescht).map((z) => z.n.id);
    L.nwAuswahl = ereignis.target.checked ? new Set(ids) : new Set();
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'exportFilter') {
    L.exportFilter = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'exportVerlauf') L.exportVerlauf = ereignis.target.checked;
  if (ereignis.target.name === 'exVorlage') {
    exportEditLesen().vorlage = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'markiert') {
    L.markiert = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'filter') {
    L.filter = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.dataset.a === 'formularDatei') formularHochladen(ereignis.target);
  if (ereignis.target.closest('#dialog')) $('#dialog').dialogLogik?.pruefen();
});

// Änderungsverlauf erst beim Aufklappen laden
document.addEventListener('toggle', async (ereignis) => {
  const d = ereignis.target;
  if (!d.classList?.contains('verlauf') || !d.open || d.dataset.geladen) return;
  d.dataset.geladen = '1';
  const antwort = await rufe({ aktion: 'verlauf', von: d.dataset.datum, bis: d.dataset.datum, personalnummer: d.dataset.pnr });
  const ziel = d.querySelector('.verlaufliste');
  if (!antwort.ok) {
    ziel.textContent = antwort.fehler;
    return;
  }
  ziel.innerHTML = antwort.verlauf.length ? antwort.verlauf.map((a) => `<div>${a.zeit ? new Date(a.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''},
    <b>${esc(a.wer)}</b>: ${esc(a.text)}</div>`).join('') : 'Keine Änderungen gespeichert. Ältere Änderungen stehen nur im Blatt „Protokoll“.';
}, true);

document.addEventListener('input', (ereignis) => {
  if (ereignis.target.closest('#dialog')) $('#dialog').dialogLogik?.pruefen();
});

document.addEventListener('submit', (ereignis) => {
  ereignis.preventDefault();
  const f = ereignis.target;
  if (f.id === 'anmelden') anmelden(f.elements.name.value, f.elements.pin.value);
  else if (f.closest('#dialog')) $('#dialog').dialogLogik.speichern();
});

// ---------------------------------------------------------------- Start

document.documentElement.style.setProperty('--primaer', firma.primaerfarbe);
document.title = `${firma.firmenname || firma.appName} · Büro`;
zeichnen(true);
laden();
setInterval(() => {
  if (B.token && L.reiter === 'live' && document.visibilityState === 'visible' && !$('#dialog').open) laden();
}, 30000);

window.__buero = { L };
