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
const modul = (name) => L.einstellungen?.module?.[name] ?? true;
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
  for (const t of L.daten.tage) if (!leute.has(schluessel(t))) leute.set(schluessel(t), { name: t.name, personalnummer: t.personalnummer, aktiv: false });
  return [...leute.values()]
    .filter((p) => !L.filter || schluessel(p) === L.filter)
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

const tagVon = (p, datum) => L.daten.tage.find((t) => schluessel(t) === schluessel(p) && t.tag.datum === datum)?.tag ?? null;
const stunden = (tag) => R.arbeitszeit(tag, tag.ende ?? Date.now());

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
      Auf einen Tag klicken zum Ansehen und Korrigieren, auf ein leeres Feld zum Nachtragen.</p>`;
}

function zelleHtml(p, datum, tag) {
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
    ${R.dezimal(stunden(tag))}${nachgetragen ? '<span class="mk">N</span>' : ''}${korrigiert ? '<span class="mk">K</span>' : ''}</button>`;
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
        summe += stunden(tag);
        spalten[i] += stunden(tag);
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
  let summe = 0;
  let pausen = 0;
  const zeilen = tageZwischen(z.von, z.bis).map((d) => {
    const tag = tagVon(p, d);
    if (!tag) {
      if (wochenende(d) || !R.beschaeftigt(p, d)) return '';
      const ft = R.feiertag(d, land());
      if (ft) return `<tr class="leise"><td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td colspan="7">${esc(ft)}</td></tr>`;
      return `<tr class="leise"><td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td colspan="7">${d <= heute()
        ? `<button type="button" class="text" data-a="tagAnlegen" data-person="${esc(schluessel(p))}" data-datum="${d}">Tag nachtragen</button>` : ''}</td></tr>`;
    }
    const ende = tag.ende ?? Date.now();
    summe += R.arbeitszeit(tag, ende);
    pausen += R.pausenzeit(tag, ende);
    const hinweise = [R.istOffen(tag) ? 'offen' : '', tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen) ? 'Nachträge' : '',
      tag.korrigiert || tag.eintraege.some((e) => e.korrigiert) ? 'korrigiert' : ''].filter(Boolean).join(', ');
    return `<tr class="klickbar" data-a="tagOeffnen" data-person="${esc(schluessel(p))}" data-datum="${d}">
      <td>${R.wochentag(d).slice(0, 2)} ${R.datumKurz(d)}</td><td>${R.hm(tag.beginn)}</td><td>${tag.ende ? R.hm(tag.ende) : '–'}</td>
      <td class="zahl">${R.dezimal(R.pausenzeit(tag, ende))}</td><td class="zahl"><b>${R.dezimal(R.arbeitszeit(tag, ende))}</b></td>
      <td>${R.jeKunde(tag, ende).map(([k, ms]) => `${esc(k)} ${R.dezimal(ms)}`).join(' · ')}</td>
      <td>${esc(hinweise)}</td><td>${esc(tag.bemerkung)}</td></tr>`;
  }).join('');
  return `
    <h2>${esc(p.name)}${p.personalnummer ? ` <small class="leise">Nr. ${esc(p.personalnummer)}</small>` : ''}</h2>
    <div class="tabellenrahmen"><table class="tabelle">
      <thead><tr><th>Tag</th><th>Beginn</th><th>Ende</th><th class="zahl">Pause</th><th class="zahl">Arbeitszeit</th><th>Aufträge</th><th>Hinweise</th><th>Bemerkung</th></tr></thead>
      <tbody>${zeilen}</tbody>
      <tfoot><tr><th colspan="3">Summe</th><td class="zahl">${R.dezimal(pausen)}</td><td class="zahl summe">${R.dezimal(summe)}</td><td colspan="3"></td></tr></tfoot>
    </table></div>`;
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
        <th>Eintritt</th><th>Austritt</th><th class="zahl">Std./Woche</th><th>Arbeitstage</th><th class="zahl">Soll/Tag</th></tr></thead>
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
  });
  function pruefen() {
    const w = werte();
    const std = w.wochenstunden === '' ? null : Number(w.wochenstunden);
    el.querySelector('.soll').textContent = std == null ? 'Ohne Wochenstunden wird keine Sollzeit gerechnet.'
      : w.arbeitstage.length ? `Sollzeit pro Arbeitstag: ${R.dezimal((std / w.arbeitstage.length) * 3600e3)} Std. Feiertage zählen nicht als Arbeitstag.`
        : 'Bitte mindestens einen Arbeitstag wählen.';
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
    el.close();
    melden(`${werte().name.trim()} gespeichert.`);
  }
  el.dialogLogik = { pruefen, speichern: () => speichern(false) };
  el.showModal();
  pruefen();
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
  const folgt = (titel, text) => `
    <div class="schalter folgt"><span><b>${titel}</b><small>${text}</small></span><span class="marke">folgt</span></div>`;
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
        ${folgt('Arbeitszeitkonto', 'Sollzeit, Überstunden, Rundung, Abgeltung, Auszahlung')}
        ${folgt('Urlaub und Abwesenheiten', 'Urlaubsanspruch, Urlaubskonto, krank, Verfall')}
        ${folgt('Urlaubsplaner', 'Urlaub im Voraus eintragen')}
        ${folgt('Lohnexport', 'DATEV, Lexware oder frei, Excel und PDF')}
        ${folgt('Leistungsnachweis', 'Fotos und Kundenunterschrift je Auftrag')}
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
      <td><button type="button" class="text gefahr" data-a="zeileWeg" title="Eintrag löschen">✕</button></td>
    </tr>`;

  const el = $('#dialog');
  el.innerHTML = `
    <form class="formular breit-dialog">
      <h2>${esc(person.name)} · ${esc(R.datumLang(datum))}</h2>
      ${neu ? '<p class="marke">Wird als nachgetragen gekennzeichnet</p>' : ''}
      ${offen ? '<p class="warnung-text">Dieser Tag läuft noch auf dem Handy. Speichern Sie hier, gilt Ihre Fassung. Was der Mitarbeiter danach noch auf dem Handy ändert, wird nicht übernommen, er bekommt einen Hinweis.</p>' : ''}
      ${!neu && original.ort ? `<p class="leise klein">Standort beim Arbeitsbeginn: ${original.ort.breite.toFixed(5)}, ${original.ort.laenge.toFixed(5)} (±${Math.round(original.ort.genauigkeit)} m)</p>` : ''}
      <div class="tagzeiten">
        <label class="feld"><span>Arbeitsbeginn</span><input type="time" name="tagBeginn" value="${R.hm(original.beginn)}" required></label>
        <label class="feld"><span>Arbeitsende</span><input type="time" name="tagEnde" value="${original.ende != null ? R.hm(original.ende) : ''}" ${offen ? 'disabled' : ''}></label>
        ${offen ? '<label class="feld haken"><input type="checkbox" name="abschliessen"> Tag abschließen</label>' : ''}
      </div>
      <div class="tabellenrahmen"><table class="tabelle eintraege">
        <thead><tr><th>Art</th><th>${esc(firma.begriffe.kunde)}</th><th>${esc(firma.begriffe.taetigkeit)}</th><th>Beginn</th><th>Ende</th><th></th></tr></thead>
        <tbody>${original.eintraege.map(eintragZeile).join('')}</tbody>
      </table></div>
      <button type="button" class="text" data-a="zeileNeu">+ Eintrag hinzufügen</button>
      <label class="feld"><span>Bemerkung</span><input name="bemerkung" value="${esc(original.bemerkung)}"></label>
      <div class="vorschau"></div>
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
        + zeile('Arbeitszeit', `${R.dezimal(R.arbeitszeit(t, ende))} Std.`, true);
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
  einstellungenSpeichern: async (_, knopf) => {
    const feld = (n) => document.querySelector(`[name="${n}"]`);
    knopf.disabled = true;
    const antwort = await rufe({
      aktion: 'einstellungenSpeichern',
      einstellungen: {
        module: { auftraege: feld('modul_auftraege').checked, standort: feld('modul_standort').checked, live: feld('modul_live').checked },
        bundesland: feld('bundesland').value,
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
  if (ereignis.target.dataset.a === 'filter') {
    L.filter = ereignis.target.value;
    zeichnen();
  }
  if (ereignis.target.closest('#dialog')) $('#dialog').dialogLogik?.pruefen();
});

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
