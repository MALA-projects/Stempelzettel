// Datenmodell, Summen, Prüfregeln und Stundenzettel. Ohne Oberfläche, damit es sich testen lässt.
// Übernommen aus der Android-App (domain/ und export/ReportBuilder.kt).
//
// Ein Tag:     { datum: 'JJJJ-MM-TT', beginn, ende|null, bemerkung, ort|null, korrigiert, nachgetragen,
//                eintraege: [...], version, imBuero|null }
// Ein Eintrag: { id, art: 'auftrag'|'pause', kunde, taetigkeit, beginn, ende|null, korrigiert, nachgetragen }
// Zeiten sind Millisekunden seit 1970, wie Date.now().

/** Längere Tage gelten als "vergessen auszustempeln" bzw. Tippfehler. */
export const MAX_TAG = 16 * 3600 * 1000;
const MINUTE = 60 * 1000;

/** Gestempelt wird minutengenau, damit Ende - Beginn im Büro exakt die Stunden ergibt. */
export const stempel = (ms) => Math.floor(ms / MINUTE) * MINUTE;

const dauer = (von, bis) => Math.max(0, bis - von);
export const eintragDauer = (e, jetzt) => dauer(e.beginn, e.ende ?? jetzt);

export const istOffen = (tag) => tag.ende == null;
export const laufend = (tag) => [...tag.eintraege].reverse().find((e) => e.ende == null) ?? null;

const summe = (tag, art, jetzt) =>
  tag.eintraege.filter((e) => e.art === art).reduce((s, e) => s + eintragDauer(e, jetzt), 0);

export const pausenzeit = (tag, jetzt) => summe(tag, 'pause', jetzt);
export const auftragszeit = (tag, jetzt) => summe(tag, 'auftrag', jetzt);

/** Arbeitszeit ohne Pausen. */
export const arbeitszeit = (tag, jetzt) => dauer(tag.beginn, tag.ende ?? jetzt) - pausenzeit(tag, jetzt);

/** Arbeitszeit, die keinem Kunden zugeordnet ist (Fahrt, Lager, Büro ...). */
export const ohneAuftrag = (tag, jetzt) => arbeitszeit(tag, jetzt) - auftragszeit(tag, jetzt);

/** Stunden je Kunde, wie auf dem Papier-Stundenzettel: [[kunde, ms], ...] */
export function jeKunde(tag, jetzt) {
  const summen = new Map();
  for (const e of tag.eintraege) {
    if (e.art !== 'auftrag') continue;
    summen.set(e.kunde, (summen.get(e.kunde) ?? 0) + eintragDauer(e, jetzt));
  }
  return [...summen];
}

/** Beendet, was gerade läuft. */
export function laufendesBeenden(tag, bei, vonHand = false) {
  return {
    ...tag,
    eintraege: tag.eintraege.map((e) =>
      e.ende == null ? { ...e, ende: Math.max(bei, e.beginn), korrigiert: e.korrigiert || vonHand } : e),
  };
}

export const vergessen = (tag, jetzt) => istOffen(tag) && jetzt - tag.beginn > MAX_TAG;

function letzterStempel(tag) {
  return Math.max(tag.beginn, ...tag.eintraege.flatMap((e) => (e.ende == null ? [e.beginn] : [e.beginn, e.ende])));
}

/** Vorschlag für das Tagesende: jetzt, bei vergessenen Tagen der letzte bekannte Stempel. */
export const vorschlagEnde = (tag, jetzt) =>
  vergessen(tag, jetzt) ? letzterStempel(tag) : Math.max(stempel(jetzt), letzterStempel(tag));

// ---- Datum und Uhrzeit (Ortszeit des Geräts) ----

const zwei = (n) => String(n).padStart(2, '0');

export function datumVon(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

export function hm(ms) {
  const d = new Date(ms);
  return `${zwei(d.getHours())}:${zwei(d.getMinutes())}`;
}

/** 'JJJJ-MM-TT' + 'HH:MM' als Zeitpunkt; [plusTage] für "nach Mitternacht". */
export function zeitpunkt(datum, uhrzeit, plusTage = 0) {
  const [j, m, t] = datum.split('-').map(Number);
  const [h, mi] = uhrzeit.split(':').map(Number);
  return new Date(j, m - 1, t + plusTage, h, mi).getTime();
}

export function tagePlus(datum, n) {
  const [j, m, t] = datum.split('-').map(Number);
  return datumVon(new Date(j, m - 1, t + n, 12).getTime());
}

/** Uhrzeit innerhalb des Arbeitstages; eine Zeit vor Arbeitsbeginn bedeutet "nach Mitternacht". */
export function aufloesen(tag, uhrzeit) {
  const gleicherTag = zeitpunkt(tag.datum, uhrzeit);
  return gleicherTag < tag.beginn ? zeitpunkt(tag.datum, uhrzeit, 1) : gleicherTag;
}

// ---- Prüfungen: liefern null oder einen Fehlertext ----

export function pruefeTag(tag, jetzt) {
  const ersterEintrag = tag.eintraege.length ? Math.min(...tag.eintraege.map((e) => e.beginn)) : null;
  if (tag.beginn > jetzt) return 'Der Arbeitsbeginn liegt in der Zukunft.';
  if (ersterEintrag != null && tag.beginn > ersterEintrag) return `Der erste Eintrag beginnt schon um ${hm(ersterEintrag)}.`;
  if (tag.ende == null) return null;
  if (tag.ende - tag.beginn > MAX_TAG) return `Der Arbeitstag wäre länger als ${MAX_TAG / 3600000} Stunden.`;
  if (tag.ende > jetzt) return 'Das Arbeitsende liegt in der Zukunft.';
  if (tag.ende < letzterStempel(tag)) return `Der letzte Eintrag geht bis ${hm(letzterStempel(tag))}.`;
  return null;
}

/** Prüft einen nachgetragenen Arbeitsbeginn gegen die übrigen Tage. */
export function pruefeNeuenTag(tag, andere, jetzt) {
  if (andere.some((t) => t.datum === tag.datum)) return 'Für diesen Tag gibt es schon einen Stundenzettel.';
  if (andere.some((t) => t.beginn <= tag.beginn && tag.beginn < (t.ende ?? Infinity))) {
    return 'Zu dieser Zeit lief noch der vorige Arbeitstag.';
  }
  return pruefeTag(tag, jetzt);
}

export function pruefeEintrag(tag, eintrag, jetzt) {
  const grenze = tag.ende ?? Math.min(jetzt, tag.beginn + MAX_TAG);
  const ende = eintrag.ende;
  const kollision = tag.eintraege.filter((e) => e.id !== eintrag.id).find((e) =>
    eintrag.beginn < (e.ende ?? Infinity) && e.beginn < (ende ?? Infinity));
  if (eintrag.art === 'auftrag' && !eintrag.kunde.trim()) return 'Bitte einen Kunden angeben.';
  if (eintrag.beginn < tag.beginn || eintrag.beginn > grenze || (ende != null && ende > grenze)) {
    return `Die Zeiten müssen zwischen ${hm(tag.beginn)} und ${hm(grenze)} liegen.`;
  }
  if (ende != null && ende < eintrag.beginn) return 'Das Ende liegt vor dem Beginn.';
  if (kollision) return `Überschneidet sich mit „${kollision.kunde || 'Pause'}“ ab ${hm(kollision.beginn)}.`;
  return null;
}

// ---- Anzeige ----

/** Laufende Zeiten als Uhr: 5:30 */
export function uhr(ms) {
  const min = Math.floor(ms / MINUTE);
  return `${Math.floor(min / 60)}:${zwei(min % 60)}`;
}

/** Abgerechnete Zeiten dezimal wie auf dem Stundenzettel. Minuten / 60, kaufmännisch gerundet. */
export function stundenWert(ms) {
  return Math.round((Math.floor(ms / MINUTE) * 100) / 60) / 100;
}

export const dezimal = (ms, zeichen = ',') => stundenWert(ms).toFixed(2).replace('.', zeichen);

const datumsTeile = (datum) => {
  const [j, m, t] = datum.split('-').map(Number);
  return new Date(j, m - 1, t, 12);
};
export const wochentag = (datum) => datumsTeile(datum).toLocaleDateString('de-DE', { weekday: 'long' });
export const datumLang = (datum) =>
  datumsTeile(datum).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
export const datumKurz = (datum) => `${datum.slice(8, 10)}.${datum.slice(5, 7)}.`;
export const datumDe = (datum) => `${datum.slice(8, 10)}.${datum.slice(5, 7)}.${datum.slice(0, 4)}`;

// ---- Stundenzettel für das Büro ----

const jaNein = (wert) => (wert ? 'ja' : 'nein');

/** Freitext, der mit = + - @ beginnt, würde Excel sonst als Formel ausführen. */
const text = (wert) => (/^\s*[=+\-@]/.test(wert ?? '') ? `'${wert}` : wert ?? '');

const dateiSicher = (name) => name.trim().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');

/**
 * Der abgeschlossene Tag so, wie ihn das Google-Skript erwartet: fertige CSV, Mailtext und Einzelwerte
 * für die Sammeltabelle. Gleiches Format wie aus der Android-App.
 */
export function bericht(tag, person, firma) {
  if (tag.ende == null) throw new Error('Nur abgeschlossene Tage können gemeldet werden.');
  const ende = tag.ende;
  const csvFirma = firma.csv;
  const dez = csvFirma.dezimalzeichen;
  const zahl = (wert, stellen) => wert.toFixed(stellen).replace('.', dez);
  const ort = tag.ort;

  const gemeinsam = (feld) => ({
    datum: datumDe(tag.datum),
    wochentag: wochentag(tag.datum),
    mitarbeiter: text(person.name),
    personalnummer: text(person.personalnummer),
  })[feld];

  const tagZelle = (feld) => ({
    art: 'Arbeitstag',
    beginn: hm(tag.beginn),
    ende: hm(ende),
    gesamtstunden: dezimal(arbeitszeit(tag, ende), dez),
    breitengrad: ort ? zahl(ort.breite, 6) : '',
    laengengrad: ort ? zahl(ort.laenge, 6) : '',
    gps_genauigkeit: ort ? zahl(ort.genauigkeit, 0) : '',
    nachgetragen: jaNein(tag.nachgetragen),
    korrigiert: jaNein(tag.korrigiert),
    bemerkung: text(tag.bemerkung),
  })[feld] ?? gemeinsam(feld) ?? '';

  const eintragZelle = (feld, e) => {
    const auftrag = e.art === 'auftrag';
    return ({
      art: auftrag ? 'Auftrag' : 'Pause',
      kunde: text(e.kunde),
      taetigkeit: text(e.taetigkeit),
      beginn: hm(e.beginn),
      ende: hm(e.ende ?? ende),
      einzelstunden: auftrag ? dezimal(eintragDauer(e, ende), dez) : '',
      pausenstunden: auftrag ? '' : dezimal(eintragDauer(e, ende), dez),
      nachgetragen: jaNein(e.nachgetragen),
      korrigiert: jaNein(e.korrigiert),
    })[feld] ?? gemeinsam(feld) ?? '';
  };

  const trenner = csvFirma.trennzeichen;
  const zitieren = (wert) =>
    wert.includes(trenner) || /["\r\n]/.test(wert) ? `"${wert.replace(/"/g, '""')}"` : wert;
  const spalten = csvFirma.spalten;
  const tabelle = [
    spalten.map((s) => s.titel),
    spalten.map((s) => tagZelle(s.feld)),
    ...tag.eintraege.map((e) => spalten.map((s) => eintragZelle(s.feld, e))),
  ];
  // BOM und CRLF, damit Excel Umlaute und Zeilen beim Doppelklick richtig liest.
  const csv = '﻿' + tabelle.map((zeile) => zeile.map(zitieren).join(trenner)).join('\r\n') + '\r\n';

  const zeilen = [
    {
      art: 'Arbeitstag', beginn: hm(tag.beginn), ende: hm(ende), gesamtstunden: stundenWert(arbeitszeit(tag, ende)),
      nachgetragen: !!tag.nachgetragen, korrigiert: !!tag.korrigiert, bemerkung: tag.bemerkung ?? '',
      breite: ort ? ort.breite : null, laenge: ort ? ort.laenge : null,
    },
    ...tag.eintraege.map((e) => {
      const auftrag = e.art === 'auftrag';
      return {
        art: auftrag ? 'Auftrag' : 'Pause', kunde: e.kunde, taetigkeit: e.taetigkeit,
        beginn: hm(e.beginn), ende: hm(e.ende ?? ende),
        [auftrag ? 'einzelstunden' : 'pausenstunden']: stundenWert(eintragDauer(e, ende)),
        nachgetragen: !!e.nachgetragen, korrigiert: !!e.korrigiert,
      };
    }),
  ];

  return {
    datum: tag.datum,
    mitarbeiter: person.name,
    personalnummer: person.personalnummer,
    // Mit Personalnummer, damit sich zwei Mitarbeiter gleichen Namens nicht überschreiben.
    dateiname: ['Stundenzettel', tag.datum, dateiSicher(person.name), dateiSicher(person.personalnummer)]
      .filter(Boolean).join('_') + '.csv',
    csv,
    betreff: firma.mailBetreff.replace('{mitarbeiter}', person.name).replace('{datum}', datumDe(tag.datum)),
    text: mailText(tag, person, ende),
    zeilen,
  };
}

function mailText(tag, person, ende) {
  const z = [
    `Mitarbeiter: ${person.name}`,
    `Datum: ${wochentag(tag.datum)}, ${datumDe(tag.datum)}`,
    `Arbeitszeit: ${hm(tag.beginn)} - ${hm(ende)} Uhr`,
    '',
  ];
  for (const [kunde, ms] of jeKunde(tag, ende)) z.push(`${kunde}: ${dezimal(ms)} Std.`);
  const rest = ohneAuftrag(tag, ende);
  if (rest > 0) z.push(`Ohne Auftrag: ${dezimal(rest)} Std.`);
  z.push(`Gesamt: ${dezimal(arbeitszeit(tag, ende))} Std.`);
  const pause = pausenzeit(tag, ende);
  if (pause > 0) z.push(`Pause (nicht enthalten): ${dezimal(pause)} Std.`);
  const spaeter = [
    ...(tag.nachgetragen ? ['Arbeitstag'] : []),
    ...tag.eintraege.filter((e) => e.nachgetragen)
      .map((e) => `${e.kunde || 'Pause'} (${hm(e.beginn)} - ${hm(e.ende ?? ende)})`),
  ];
  if (spaeter.length) z.push(`Nachgetragen: ${spaeter.join(', ')}`);
  if (tag.bemerkung?.trim()) z.push('', `Bemerkung: ${tag.bemerkung}`);
  return z.join('\n') + '\n';
}

export function kalenderwoche(datum) {
  const [j, m, t] = datum.split('-').map(Number);
  const d = new Date(Date.UTC(j, m - 1, t));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const jahresbeginn = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - jahresbeginn) / 864e5 + 1) / 7);
}

/** Montag der Woche, in der [datum] liegt. */
export function montagVon(datum) {
  const [j, m, t] = datum.split('-').map(Number);
  return tagePlus(datum, -((new Date(j, m - 1, t).getDay() + 6) % 7));
}

/** Für die Live-Ansicht: Was macht jemand gerade? art: problem | arbeitet | pause | fertig | aus */
export function liveStatus(tag, heute) {
  if (!tag) return { art: 'aus', text: 'Heute noch nicht eingestempelt' };
  if (!istOffen(tag)) return { art: 'fertig', text: `Feierabend um ${hm(tag.ende)} Uhr` };
  if (tag.datum !== heute) return { art: 'problem', text: `Tag vom ${datumKurz(tag.datum)} nicht abgeschlossen` };
  const l = laufend(tag);
  if (l?.art === 'pause') return { art: 'pause', text: `Pause seit ${hm(l.beginn)} Uhr` };
  if (l) return { art: 'arbeitet', text: `${l.kunde}${l.taetigkeit ? ` (${l.taetigkeit})` : ''} seit ${hm(l.beginn)} Uhr` };
  return { art: 'arbeitet', text: `Eingestempelt seit ${hm(tag.beginn)} Uhr, kein Auftrag` };
}

// ---------------------------------------------------------------- Feiertage und Sollzeit

export const BUNDESLAENDER = {
  BW: 'Baden-Württemberg', BY: 'Bayern', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg',
  HE: 'Hessen', MV: 'Mecklenburg-Vorpommern', NI: 'Niedersachsen', NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz', SL: 'Saarland', SN: 'Sachsen', ST: 'Sachsen-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thüringen',
};

/** Ostersonntag nach der Gaußschen Osterformel (gregorianisch). */
export function ostersonntag(jahr) {
  const a = jahr % 19;
  const b = Math.floor(jahr / 100);
  const c = jahr % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31);
  const tag = ((h + l - 7 * m + 114) % 31) + 1;
  return `${jahr}-${zwei(monat)}-${zwei(tag)}`;
}

const feiertagsCache = new Map();

/**
 * Gesetzliche Feiertage eines Jahres im Bundesland als { 'yyyy-mm-dd': 'Name' }.
 * Nur landesweite Feiertage. Regionale (z. B. Fronleichnam in Teilen Sachsens) fehlen bewusst.
 */
export function feiertage(jahr, land = 'NW') {
  const schluessel = `${jahr}|${land}`;
  if (feiertagsCache.has(schluessel)) return feiertagsCache.get(schluessel);
  const o = ostersonntag(jahr);
  const f = {};
  const fest = (mmtt, name, laender) => { if (!laender || laender.includes(land)) f[`${jahr}-${mmtt}`] = name; };
  const ostern = (tage, name, laender) => { if (!laender || laender.includes(land)) f[tagePlus(o, tage)] = name; };
  fest('01-01', 'Neujahr');
  fest('01-06', 'Heilige Drei Könige', ['BW', 'BY', 'ST']);
  if (jahr >= 2019) fest('03-08', 'Internationaler Frauentag', jahr >= 2023 ? ['BE', 'MV'] : ['BE']);
  ostern(-2, 'Karfreitag');
  ostern(0, 'Ostersonntag', ['BB']);
  ostern(1, 'Ostermontag');
  fest('05-01', 'Tag der Arbeit');
  ostern(39, 'Christi Himmelfahrt');
  ostern(49, 'Pfingstsonntag', ['BB']);
  ostern(50, 'Pfingstmontag');
  ostern(60, 'Fronleichnam', ['BW', 'BY', 'HE', 'NW', 'RP', 'SL']);
  fest('08-15', 'Mariä Himmelfahrt', ['SL']);
  if (jahr >= 2019) fest('09-20', 'Weltkindertag', ['TH']);
  fest('10-03', 'Tag der Deutschen Einheit');
  fest('10-31', 'Reformationstag', jahr === 2017 ? null : jahr >= 2018
    ? ['BB', 'HB', 'HH', 'MV', 'NI', 'SN', 'ST', 'SH', 'TH'] : ['BB', 'MV', 'SN', 'ST', 'TH']);
  fest('11-01', 'Allerheiligen', ['BW', 'BY', 'NW', 'RP', 'SL']);
  if (land === 'SN') {
    // Buß- und Bettag: der Mittwoch vor dem 23. November
    const d = new Date(jahr, 10, 22, 12);
    f[`${jahr}-11-${zwei(22 - ((d.getDay() - 3 + 7) % 7))}`] = 'Buß- und Bettag';
  }
  fest('12-25', '1. Weihnachtstag');
  fest('12-26', '2. Weihnachtstag');
  feiertagsCache.set(schluessel, f);
  return f;
}

/** Name des Feiertags an [datum] oder null. */
export const feiertag = (datum, land) => feiertage(Number(datum.slice(0, 4)), land)[datum] ?? null;

/** Wochentag 1 (Montag) bis 7 (Sonntag). */
export function wochentagNr(datum) {
  const [j, m, t] = datum.split('-').map(Number);
  return new Date(j, m - 1, t, 12).getDay() || 7;
}

/** Ist die Person an [datum] beschäftigt (zwischen Eintritt und Austritt)? */
export const beschaeftigt = (person, datum) =>
  (!person.eintritt || datum >= person.eintritt) && (!person.austritt || datum <= person.austritt);

/**
 * Sollzeit eines Tages in ms: Wochenstunden verteilt auf die Arbeitstage. 0 an freien Tagen, Feiertagen
 * und außerhalb der Beschäftigung. null, wenn keine Wochenstunden hinterlegt sind.
 */
export function sollTag(person, datum, land) {
  if (person.wochenstunden == null) return null;
  const arbeitstage = person.arbeitstage?.length ? person.arbeitstage : [1, 2, 3, 4, 5];
  if (!beschaeftigt(person, datum) || !arbeitstage.includes(wochentagNr(datum)) || feiertag(datum, land)) return 0;
  return Math.round((person.wochenstunden / arbeitstage.length) * 3600e3);
}

// ---------------------------------------------------------------- Arbeitszeitkonto (Stufe 2)

const MIN = 60e3;
const STD = 3600e3;

/**
 * Zusätzliche Pause, die nach § 4 ArbZG noch abzuziehen ist (ms).
 * [arbeit]: Anwesenheit ohne gestempelte Pausen. [anrechenbar]: gestempelte Pausen in Blöcken ab 15 Minuten.
 * Über 6 Std. Arbeit 30 Minuten, über 9 Std. 45 Minuten. Gedeckelt: Es wird nie mehr abgezogen, als nötig
 * ist, um unter die Grenze zu kommen (6:10 Std. anwesend ergibt 10 Minuten, nicht 30).
 */
export function gesetzlichePause(arbeit, anrechenbar = 0) {
  const bis6 = Math.max(0, arbeit - 6 * STD);
  const mit30 = Math.max(0, 30 * MIN - anrechenbar, arbeit - 9 * STD);
  const mit45 = Math.max(0, 45 * MIN - anrechenbar);
  return Math.min(bis6, mit30, mit45);
}

/** Beginn ab-, Ende aufrunden: immer zugunsten des Mitarbeiters. [minuten] 0 = keine Rundung. */
export function gerundet(beginn, ende, minuten) {
  if (!minuten) return { beginn, ende };
  const raster = minuten * MIN;
  // Auf volle Minuten der Ortszeit beziehen, damit 07:08 bei 15 Minuten 07:00 ergibt.
  const versatz = new Date(beginn).getTimezoneOffset() * MIN;
  const ab = (t) => Math.floor((t - versatz) / raster) * raster + versatz;
  const auf = (t) => Math.ceil((t - versatz) / raster) * raster + versatz;
  return { beginn: ab(beginn), ende: ende == null ? null : auf(ende) };
}

/**
 * Was an einem Tag als Arbeitszeit zählt: gerundete Anwesenheit, gestempelte Pausen, gesetzlich ergänzte
 * Pause, Ist-Zeit. Läuft der Tag noch, zählt bis [jetzt], ohne Rundung des Endes.
 */
export function istTag(tag, person, jetzt) {
  const ende = tag.ende ?? jetzt;
  const r = gerundet(tag.beginn, tag.ende, person?.rundung ?? 0);
  const anwesend = Math.max(0, (r.ende ?? ende) - r.beginn);
  const pause = pausenzeit(tag, ende);
  const anrechenbar = tag.eintraege
    .filter((e) => e.art === 'pause' && eintragDauer(e, ende) >= 15 * MIN)
    .reduce((s, e) => s + eintragDauer(e, ende), 0);
  const zusatz = gesetzlichePause(Math.max(0, anwesend - pause), anrechenbar);
  return {
    beginn: r.beginn, ende: r.ende, anwesend, pause, zusatz,
    ist: Math.max(0, anwesend - pause - zusatz),
  };
}

const monatEnde = (monat) => {
  const [j, m] = monat.split('-').map(Number);
  return `${monat}-${zwei(new Date(j, m, 0).getDate())}`;
};
export const monatVon = (datum) => datum.slice(0, 7);
export const monatsTage = (monat) => ({ von: `${monat}-01`, bis: monatEnde(monat) });
export const monatPlus = (monat, n) => {
  const [j, m] = monat.split('-').map(Number);
  const d = new Date(j, m - 1 + n, 1, 12);
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}`;
};

/**
 * Plus/Minus eines Tages. Zählt nur ab Kontobeginn bzw. Eintritt und bis gestern; heute erst, wenn der Tag
 * abgeschlossen ist. Ohne erlaubte Überstunden wird ein Plus nicht angerechnet.
 */
function kontoTag(datum, tag, k) {
  const { person, land, heute, beginn, jetzt } = k;
  const abwesenheit = k.abwesenheiten?.get(datum) ?? null;
  if (datum < beginn || datum > heute) return null;
  if (datum === heute && (!tag || tag.ende == null) && !abwesenheit) return null;
  const regel = abwesenheit ? ABWESENHEITEN[abwesenheit] ?? ABWESENHEITEN.Sonstige : null;
  const soll = regel?.ohneSoll ? 0 : sollTag(person, datum, land) ?? 0;
  // Urlaub, krank usw. schreiben das Tagessoll gut, Freizeitausgleich nicht (er baut Plusstunden ab).
  const gutschrift = regel?.gutschrift ? soll : 0;
  const gearbeitet = tag ? istTag(tag, person, jetzt).ist : 0;
  const ist = gearbeitet + gutschrift;
  const diff = ist - soll;
  const erlaubt = person.ueberstunden !== false;
  return {
    datum, soll, ist, gearbeitet, gutschrift, abwesenheit, diff, feiertag: feiertag(datum, land),
    angerechnet: diff > 0 && !erlaubt ? 0 : diff,
    nichtAngerechnet: diff > 0 && !erlaubt ? diff : 0,
  };
}

/**
 * Stundenkonto eines Mitarbeiters für einen Monat.
 * k: { person, tage: Map datum → tag (auch die Tage der angrenzenden Wochen), buchungen, land, heute,
 *      kontobeginn, jetzt }
 * Buchungen: { datum, art: 'Auszahlung' | 'Korrektur' | 'Startsaldo', stunden, storniert }
 * Abgeltung: person.abgeltung 'Woche' oder 'Monat' mit person.abgeltungStunden. Eine Woche gehört zu dem Monat,
 * in dem ihr Donnerstag liegt.
 */
export function kontoMonat(monat, k) {
  const ctx = { ...k, beginn: [k.kontobeginn, k.person.eintritt].filter(Boolean).sort().pop() ?? '0000-00-00' };
  const { von, bis } = monatsTage(monat);
  const tage = [];
  for (let d = von; d <= bis; d = tagePlus(d, 1)) {
    const t = kontoTag(d, k.tage.get(d) ?? null, ctx);
    if (t) tage.push(t);
  }
  const sum = (liste, f) => liste.reduce((s, x) => s + x[f], 0);
  const p = k.person;
  const grenze = (p.abgeltungStunden ?? 0) * STD;
  let abgegolten = 0;
  if (p.abgeltung === 'Monat' && grenze > 0) {
    abgegolten = Math.min(grenze, Math.max(0, sum(tage, 'angerechnet')));
  } else if (p.abgeltung === 'Woche' && grenze > 0) {
    // Alle Wochen, deren Donnerstag in diesem Monat liegt
    for (let montag = montagVon(von); tagePlus(montag, 3) <= bis; montag = tagePlus(montag, 7)) {
      if (tagePlus(montag, 3) < von) continue;
      let woche = 0;
      for (let i = 0; i < 7; i++) {
        const d = tagePlus(montag, i);
        woche += kontoTag(d, k.tage.get(d) ?? null, ctx)?.angerechnet ?? 0;
      }
      abgegolten += Math.min(grenze, Math.max(0, woche));
    }
  }
  const buchungen = (k.buchungen ?? []).filter((b) => !b.storniert && b.datum >= von && b.datum <= bis);
  const ausgezahlt = buchungen.filter((b) => b.art === 'Auszahlung').reduce((s, b) => s + b.stunden * STD, 0);
  const korrekturen = buchungen.filter((b) => b.art !== 'Auszahlung').reduce((s, b) => s + b.stunden * STD, 0);
  const angerechnet = sum(tage, 'angerechnet');
  return {
    monat, tage,
    soll: sum(tage, 'soll'), ist: sum(tage, 'ist'), diff: sum(tage, 'diff'), gutschrift: sum(tage, 'gutschrift'),
    angerechnet, nichtAngerechnet: sum(tage, 'nichtAngerechnet'),
    abgegolten, ausgezahlt, korrekturen,
    aenderung: angerechnet - abgegolten - ausgezahlt + korrekturen,
  };
}

/**
 * Saldo am Ende von [monat]: letzter Monatsabschluss (oder 0 zu Kontobeginn) plus alle offenen Monate.
 * abschluss: { monat, saldo (ms) } oder null. Gibt { saldoVor, monat: kontoMonat(...), saldo } zurück.
 */
export function kontoStand(monat, abschluss, k) {
  let start = abschluss ? monatPlus(abschluss.monat, 1) : monatVon([k.kontobeginn, k.person.eintritt].filter(Boolean).sort().pop() ?? monat);
  let saldo = abschluss ? abschluss.saldo : 0;
  for (let m = start; m < monat; m = monatPlus(m, 1)) saldo += kontoMonat(m, k).aenderung;
  const dieser = kontoMonat(monat, k);
  return { saldoVor: saldo, monat: dieser, saldo: saldo + dieser.aenderung };
}

/** Stunden mit Vorzeichen, z. B. +1,50 oder −0,25. */
export const plusMinus = (ms) => (Math.round(ms / 36e3) === 0 ? '0,00' : `${ms > 0 ? '+' : '−'}${dezimal(Math.abs(ms))}`);

/** Soll, Ist und Plus/Minus über beliebige Tage (z. B. eine Woche), nach denselben Regeln wie das Konto. */
export function kontoSpanne(von, bis, k) {
  const ctx = { ...k, beginn: [k.kontobeginn, k.person.eintritt].filter(Boolean).sort().pop() ?? '0000-00-00' };
  let soll = 0;
  let ist = 0;
  for (let d = von; d <= bis; d = tagePlus(d, 1)) {
    const t = kontoTag(d, k.tage.get(d) ?? null, ctx);
    if (t) {
      soll += t.soll;
      ist += t.ist;
    }
  }
  return { soll, ist, diff: ist - soll };
}

// ---------------------------------------------------------------- Urlaub und Abwesenheiten (Stufe 3)

/** Arten von Abwesenheit. gutschrift: Tagessoll gilt als gearbeitet. ohneSoll: Tag hat kein Soll. */
export const ABWESENHEITEN = {
  Urlaub: { kurz: 'U', gutschrift: true },
  Krank: { kurz: 'K', gutschrift: true },
  Berufsschule: { kurz: 'BS', gutschrift: true },
  Freizeitausgleich: { kurz: 'FZA', gutschrift: false },
  Unbezahlt: { kurz: 'UB', gutschrift: false, ohneSoll: true },
  Sonstige: { kurz: 'S', gutschrift: true },
};

const tageImMonat = (j, m) => new Date(j, m, 0).getDate();

/** Gleicher Tag n Monate später; gibt es den nicht (31.01. + 1), der letzte Tag des Monats. */
export function monatsfrist(datum, n) {
  const [j, m, t] = datum.split('-').map(Number);
  const ziel = new Date(j, m - 1 + n, 1, 12);
  const tag = Math.min(t, tageImMonat(ziel.getFullYear(), ziel.getMonth() + 1));
  return `${ziel.getFullYear()}-${zwei(ziel.getMonth() + 1)}-${zwei(tag)}`;
}

/**
 * Letzter Tag einer Frist von n Monaten ab [von] (§ 188 BGB): der Tag vor dem gleichen Tag n Monate später;
 * gibt es den nicht (Beginn 31.01.), der letzte Tag des Monats.
 */
function fristEnde(von, n) {
  const ziel = monatsfrist(von, n);
  return ziel.slice(8) === von.slice(8) ? tagePlus(ziel, -1) : ziel;
}

/** Volle Beschäftigungsmonate zwischen von und bis (beide eingeschlossen), wie § 5 BUrlG sie zählt. */
export function vollMonate(von, bis) {
  let n = 0;
  while (n < 12 && fristEnde(von, n + 1) <= bis) n++;
  return n;
}

const tageText = (x) => String(Math.round(x * 100) / 100).replace('.', ',');
/** § 5 Abs. 2 BUrlG: Bruchteile ab einem halben Tag werden aufgerundet, kleinere bleiben stehen. */
const urlaubRunden = (x) => (x - Math.floor(x) >= 0.5 - 1e-9 ? Math.ceil(x) : Math.round(x * 100) / 100);

/**
 * Urlaubsanspruch eines Jahres nach BUrlG.
 * Gesetzlich: 24 Werktage bei 6-Tage-Woche, also 4 Tage je Arbeitstag in der Woche (20 bei Mo-Fr).
 * Voller gesetzlicher Anspruch, wenn die Wartezeit von 6 Monaten im Jahr erfüllt ist und der Mitarbeiter
 * nicht in der ersten Jahreshälfte ausscheidet. Sonst 1/12 je vollem Monat. Der Mehrurlaub laut Vertrag
 * wird bei Ein- oder Austritt im Jahr anteilig gekürzt (person.mehrKuerzen, Standard ja).
 */
export function urlaubsAnspruch(person, jahr) {
  const proWoche = person.arbeitstage?.length || 5;
  const gesetzlich = 4 * Math.min(proWoche, 6);
  const vertrag = person.urlaubstage ?? gesetzlich;
  const mehr = Math.max(0, vertrag - gesetzlich);
  const jStart = `${jahr}-01-01`;
  const jEnde = `${jahr}-12-31`;
  const von = person.eintritt && person.eintritt > jStart ? person.eintritt : jStart;
  const bis = person.austritt && person.austritt < jEnde ? person.austritt : jEnde;
  if (von > bis) return { tage: 0, gesetzlich: 0, gesetzlichTeil: 0, text: `${jahr} nicht beschäftigt.` };
  if (von === jStart && bis === jEnde) {
    return {
      tage: vertrag, gesetzlich, gesetzlichTeil: gesetzlich,
      text: `${tageText(vertrag)} Tage laut Vertrag${vertrag < gesetzlich ? `, Achtung: weniger als der gesetzliche Mindesturlaub von ${gesetzlich} Tagen` : ''}.`,
    };
  }
  const monate = vollMonate(von, bis);
  const wartezeitErfuellt = person.eintritt ? fristEnde(person.eintritt, 6) <= bis : true;
  const voll = wartezeitErfuellt && bis > `${jahr}-06-30`;
  const gesetzlichTeil = voll ? gesetzlich : (gesetzlich * monate) / 12;
  const mehrTeil = person.mehrKuerzen === false && voll ? mehr : (mehr * monate) / 12;
  const summe = gesetzlichTeil + mehrTeil;
  const tage = urlaubRunden(summe);
  const anlass = [von > jStart ? `Eintritt ${datumDe(von)}` : '', bis < jEnde ? `Austritt ${datumDe(bis)}` : ''].filter(Boolean).join(', ');
  const teile = [voll ? `${gesetzlich} Tage gesetzlich` : `${monate}/12 von ${gesetzlich} Tagen gesetzlich`];
  if (mehr) teile.push(person.mehrKuerzen === false && voll ? `${tageText(mehr)} Tage Mehrurlaub` : `${monate}/12 von ${tageText(mehr)} Tagen Mehrurlaub`);
  return {
    tage, gesetzlich, gesetzlichTeil,
    text: `${anlass}: ${teile.join(' + ')} = ${tageText(summe)}${tage !== Math.round(summe * 100) / 100 ? ` → ${tageText(tage)}` : ''} Tage.`,
  };
}

/**
 * Urlaubskonto eines Jahres: Anspruch + Übertrag + Korrektur − Urlaubstage (genommen und geplant) − ausgezahlt
 * − verfallen = Rest.
 * k: { person, abwesenheiten: Map datum → Art, buchungen: [{ jahr, art, tage, storniert }],
 *      hinweise: [{ jahr, bestaetigt }], verfall: bool, heute, beginnJahr }
 * Buchungsarten: Übertrag (Resturlaub zum Start), Anspruch (überschreibt die Berechnung), Auszahlung, Korrektur.
 * Verfall: Der Übertrag aus dem Vorjahr verfällt am 31.03., soweit er bis dahin nicht genommen ist, aber nur,
 * wenn der Hinweis für das Vorjahr bestätigt ist (BAG/EuGH).
 */
export function urlaubJahr(jahr, k) {
  if (!k.beginnJahr || jahr < k.beginnJahr) return null;
  const b = (k.buchungen ?? []).filter((x) => !x.storniert && Number(x.jahr) === jahr);
  const summe = (art) => b.filter((x) => x.art === art).reduce((s, x) => s + Number(x.tage), 0);
  const berechnet = urlaubsAnspruch(k.person, jahr);
  const ueberschrieben = b.filter((x) => x.art === 'Anspruch').pop();
  const anspruch = ueberschrieben ? Number(ueberschrieben.tage) : berechnet.tage;
  const vorjahr = jahr > k.beginnJahr ? urlaubJahr(jahr - 1, k) : null;
  const uebertrag = (vorjahr ? vorjahr.rest : 0) + summe('Übertrag');
  const tage = [...k.abwesenheiten].filter(([d, a]) => a === 'Urlaub' && d.startsWith(`${jahr}-`)).map(([d]) => d).sort();
  const genommen = tage.filter((d) => d <= k.heute).length;
  let verfallen = 0;
  let verfaelltAm = 0;
  let ohneHinweis = 0;
  if (k.verfall && uebertrag > 0) {
    const bisMaerz = tage.filter((d) => d <= `${jahr}-03-31`).length;
    const offen = Math.max(0, uebertrag - bisMaerz);
    if (offen > 0) {
      const hinweis = (k.hinweise ?? []).some((h) => Number(h.jahr) === jahr - 1 && h.bestaetigt);
      if (!hinweis) ohneHinweis = offen;
      else if (k.heute > `${jahr}-03-31`) verfallen = offen;
      else verfaelltAm = offen;
    }
  }
  const ausgezahlt = summe('Auszahlung');
  const korrektur = summe('Korrektur');
  const rest = Math.round((anspruch + uebertrag + korrektur - tage.length - ausgezahlt - verfallen) * 100) / 100;
  return {
    jahr, anspruch, berechnet, ueberschrieben: ueberschrieben ?? null, uebertrag, korrektur,
    tage, genommen, geplant: tage.length - genommen, ausgezahlt, verfallen,
    verfaelltAm, ohneHinweis, rest,
  };
}

/** Werktage (mit Soll) zwischen von und bis, ohne Wochenenden, freie Tage und Feiertage. */
export function arbeitstageZwischen(person, von, bis, land) {
  const tage = [];
  for (let d = von; d <= bis; d = tagePlus(d, 1)) {
    const soll = sollTag({ ...person, wochenstunden: 1 }, d, land);
    if (soll) tage.push(d);
  }
  return tage;
}

/** Fasst Tage zu Zeiträumen zusammen: ["2027-01-04", "2027-01-05"] → [["2027-01-04", "2027-01-05"]]. */
export function zeitraeume(tage, luecke = 4) {
  const liste = [];
  for (const d of [...tage].sort()) {
    const letzte = liste.at(-1);
    if (letzte && tagePlus(letzte[1], luecke) >= d) letzte[1] = d;
    else liste.push([d, d]);
  }
  return liste;
}

// ---------------------------------------------------------------- Nachträge (Stufe 4, CR 3)

/** Merkt bei Nachträgen, wann und von wem sie eingegeben wurden, falls noch nicht geschehen. */
export function erfassungStempeln(tag, am, von) {
  if (tag.nachgetragen && !tag.erfasst) tag.erfasst = { am, von };
  for (const e of tag.eintraege) if (e.nachgetragen && !e.erfasst) e.erfasst = { am, von };
  return tag;
}

/** "nachgetragen am 18.12. um 19:42 von Anna" */
export const erfasstText = (x) => (x?.am ? `nachgetragen am ${datumKurz(datumVon(x.am))} um ${hm(x.am)} von ${x.von}` : '');

/** Hat der Tag Nachträge bzw. Korrekturen? */
export const hatNachtrag = (tag) => !!(tag.nachgetragen || tag.eintraege.some((e) => e.nachgetragen));
export const hatKorrektur = (tag) => !!(tag.korrigiert || tag.eintraege.some((e) => e.korrigiert));

// ---------------------------------------------------------------- Lohnexport (Stufe 4, CR 2 und 5)

/** Alle Werte, die der Export kennt: [feld, Titel, Einheit]. Einheit std = Millisekunden, als Stunden ausgegeben. */
export const EXPORTFELDER = [
  ['personalnummer', 'Personalnummer', 'text'], ['name', 'Name', 'text'], ['monat', 'Monat', 'text'],
  ['arbeitstage', 'Arbeitstage', 'tage'], ['soll', 'Soll-Stunden', 'std'], ['gearbeitet', 'Gearbeitete Stunden', 'std'],
  ['gutschrift', 'Gutschrift Abwesenheit', 'std'], ['ist', 'Ist-Stunden gesamt', 'std'], ['pausen', 'Pausen', 'std'],
  ['plusMinus', 'Plus/Minus Monat', 'std'], ['nichtAngerechnet', 'Nicht angerechnet', 'std'], ['abgegolten', 'Überstunden abgegolten', 'std'],
  ['ausgezahlt', 'Überstunden ausgezahlt', 'std'], ['korrekturen', 'Korrektur Zeitkonto', 'std'], ['saldo', 'Stundenkonto', 'std'],
  ['samstag', 'Stunden Samstag', 'std'], ['sonntag', 'Stunden Sonntag', 'std'], ['feiertag', 'Stunden Feiertag', 'std'],
  ['urlaub', 'Urlaubstage', 'tage'], ['krank', 'Krankheitstage', 'tage'], ['berufsschule', 'Berufsschultage', 'tage'],
  ['freizeitausgleich', 'Freizeitausgleich (Tage)', 'tage'], ['unbezahlt', 'Unbezahlt (Tage)', 'tage'], ['sonstige', 'Sonstige Abwesenheit (Tage)', 'tage'],
  ['resturlaub', 'Resturlaub', 'tage'], ['urlaubAusgezahlt', 'Urlaub ausgezahlt (Jahr)', 'tage'],
  ['nachtraege', 'Tage mit Nachträgen', 'tage'], ['korrigiert', 'Korrigierte Tage', 'tage'],
];
const ABW_FELD = { Urlaub: 'urlaub', Krank: 'krank', Berufsschule: 'berufsschule', Freizeitausgleich: 'freizeitausgleich', Unbezahlt: 'unbezahlt', Sonstige: 'sonstige' };
/** Werte, für die DATEV und Lexware eine Lohnart brauchen. */
export const LOHNART_FELDER = ['gearbeitet', 'gutschrift', 'ausgezahlt', 'samstag', 'sonntag', 'feiertag', 'urlaub', 'krank', 'berufsschule', 'unbezahlt', 'urlaubAusgezahlt'];
export const EXPORT_VORLAGEN = { frei: 'Frei (eine Zeile je Mitarbeiter)', datev: 'DATEV (Bewegungsdaten je Lohnart)', lexware: 'Lexware (Bewegungsdaten je Lohnart)' };

export function exportStandard() {
  const aktiv = ['personalnummer', 'name', 'monat', 'arbeitstage', 'soll', 'ist', 'plusMinus', 'ausgezahlt', 'saldo', 'urlaub', 'krank'];
  return {
    vorlage: 'frei', trennzeichen: ';', dezimalzeichen: ',',
    spalten: EXPORTFELDER.map(([feld, titel]) => ({ feld, titel, aktiv: aktiv.includes(feld) })),
    lohnarten: { datev: {}, lexware: {} },
  };
}

/** Gespeicherte Vorlage mit dem Standard ergänzen, z. B. wenn neue Felder dazugekommen sind. */
export function exportVorlage(gespeichert) {
  const s = exportStandard();
  if (!gespeichert) return s;
  const spalten = (gespeichert.spalten ?? []).filter((x) => EXPORTFELDER.some(([f]) => f === x.feld));
  for (const x of s.spalten) if (!spalten.some((y) => y.feld === x.feld)) spalten.push({ ...x, aktiv: false });
  return {
    ...s, ...gespeichert, spalten,
    lohnarten: { datev: { ...gespeichert.lohnarten?.datev }, lexware: { ...gespeichert.lohnarten?.lexware } },
  };
}

/**
 * Monatswerte eines Mitarbeiters für die Lohnbuchhaltung, dazu jeder Tag.
 * k wie bei kontoMonat (person, tage, abwesenheiten, land, heute, kontobeginn, jetzt, buchungen).
 */
export function lohnMonat(monat, k) {
  const km = kontoMonat(monat, k);
  const { von, bis } = monatsTage(monat);
  const w = {
    personalnummer: k.person.personalnummer ?? '', name: k.person.name ?? '', monat,
    arbeitstage: 0, soll: km.soll, gearbeitet: 0, gutschrift: km.gutschrift, ist: km.ist, pausen: 0, plusMinus: km.diff,
    nichtAngerechnet: km.nichtAngerechnet, abgegolten: km.abgegolten, ausgezahlt: km.ausgezahlt, korrekturen: km.korrekturen,
    saldo: null, samstag: 0, sonntag: 0, feiertag: 0,
    urlaub: 0, krank: 0, berufsschule: 0, freizeitausgleich: 0, unbezahlt: 0, sonstige: 0,
    resturlaub: null, urlaubAusgezahlt: null, nachtraege: 0, korrigiert: 0,
  };
  const kt = new Map(km.tage.map((t) => [t.datum, t]));
  const tage = [];
  for (let d = von; d <= bis; d = tagePlus(d, 1)) {
    const tag = k.tage.get(d) ?? null;
    const abw = k.abwesenheiten?.get(d) ?? null;
    const t = kt.get(d) ?? null;
    if (abw) w[ABW_FELD[abw] ?? 'sonstige']++;
    let it = null;
    if (tag) {
      it = istTag(tag, k.person, k.jetzt);
      w.arbeitstage++;
      w.gearbeitet += it.ist;
      w.pausen += it.pause + it.zusatz;
      const wt = wochentagNr(d);
      if (feiertag(d, k.land)) w.feiertag += it.ist;
      else if (wt === 7) w.sonntag += it.ist;
      else if (wt === 6) w.samstag += it.ist;
      if (hatNachtrag(tag)) w.nachtraege++;
      if (hatKorrektur(tag)) w.korrigiert++;
    }
    if (!tag && !abw && !t?.soll) continue;
    tage.push({ datum: d, tag, ist: it, abwesenheit: abw, soll: t?.soll ?? null, diff: t?.diff ?? null, feiertag: feiertag(d, k.land) });
  }
  return { werte: w, tage, konto: km };
}

/** Ein Wert für CSV oder Anzeige: Stunden mit 2 Nachkommastellen, Tage ohne überflüssige Nullen. */
export function exportWert(feld, wert, dezimalzeichen = ',') {
  const einheit = EXPORTFELDER.find(([f]) => f === feld)?.[2] ?? 'text';
  if (wert == null) return '';
  if (einheit === 'std') return (Math.round(wert / 36e3) / 100).toFixed(2).replace('.', dezimalzeichen);
  if (einheit === 'tage') return String(Math.round(wert * 100) / 100).replace('.', dezimalzeichen);
  return String(wert);
}

/**
 * CSV nach Vorlage. frei: eine Zeile je Mitarbeiter mit den gewählten Spalten.
 * datev/lexware: eine Zeile je Mitarbeiter und Lohnart (Personalnummer, Lohnart, Menge), nur Werte ungleich 0.
 * Gibt { text, fehlend } zurück; fehlend = Felder mit Werten, aber ohne Lohnart.
 */
export function exportCsv(liste, vorlage) {
  const t = vorlage.trennzeichen || ';';
  const dz = vorlage.dezimalzeichen || ',';
  const feldText = (x) => {
    const s = String(x ?? '');
    return /["\n\r]/.test(s) || s.includes(t) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const zeilen = [];
  const fehlend = new Set();
  if (vorlage.vorlage === 'frei') {
    const spalten = vorlage.spalten.filter((s) => s.aktiv);
    zeilen.push(spalten.map((s) => s.titel));
    for (const w of liste) zeilen.push(spalten.map((s) => exportWert(s.feld, w[s.feld], dz)));
  } else {
    const lohnarten = vorlage.lohnarten?.[vorlage.vorlage] ?? {};
    zeilen.push(['Personalnummer', 'Name', 'Lohnart', 'Menge', 'Einheit', 'Monat', 'Bezeichnung']);
    for (const w of liste) {
      for (const feld of LOHNART_FELDER) {
        const wert = w[feld];
        if (!wert) continue;
        const la = String(lohnarten[feld] ?? '').trim();
        if (!la) {
          fehlend.add(EXPORTFELDER.find(([f]) => f === feld)[1]);
          continue;
        }
        const einheit = EXPORTFELDER.find(([f]) => f === feld)[2] === 'std' ? 'Std' : 'Tage';
        zeilen.push([w.personalnummer, w.name, la, exportWert(feld, wert, dz), einheit, w.monat, EXPORTFELDER.find(([f]) => f === feld)[1]]);
      }
    }
  }
  return { text: `\uFEFF${zeilen.map((z) => z.map(feldText).join(t)).join('\r\n')}\r\n`, fehlend: [...fehlend] };
}
