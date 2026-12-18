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
