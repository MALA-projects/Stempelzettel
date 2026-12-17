// Alles Firmenspezifische der Web-App. Entspricht firma.json der Android-App.
// Nach einer Änderung in sw.js die VERSION erhöhen, damit die Handys die neue Fassung laden.
export default {
  appName: 'Stempelzettel',
  // Überschrift in der App, leer = appName
  firmenname: '',
  primaerfarbe: '#1F5D8C',

  // Web-App-URL des Google-Skripts (endet auf /exec). Ein Schlüssel ist hier nicht nötig:
  // Jeder meldet sich mit Name und PIN aus dem Blatt "Mitarbeiter" an.
  skriptUrl: 'https://script.google.com/macros/s/AKfycbwGx5W9FPmEh0OYuxgTG6PSRh1jMwrtcaBGwV0WUt0uo1gg9gRdFkpvvOBeoWiLK4rC/exec',

  // Platzhalter: {mitarbeiter}, {datum}
  mailBetreff: 'Stundenzettel {mitarbeiter} - {datum}',

  gpsAnbieten: true,
  pausenErfassen: true,
  taetigkeitErfassen: true,

  begriffe: {
    kunde: 'Kunde / Auftrag',
    taetigkeit: 'Tätigkeit',
  },

  // Feste Vorschläge. Eigene Eingaben merkt sich die App.
  kunden: [],
  taetigkeiten: ['Montage', 'Reparatur', 'Wartung', 'Aufmaß'],

  csv: {
    trennzeichen: ';',
    dezimalzeichen: ',',
    spalten: [
      { feld: 'datum', titel: 'Datum' },
      { feld: 'wochentag', titel: 'Wochentag' },
      { feld: 'mitarbeiter', titel: 'Mitarbeiter' },
      { feld: 'personalnummer', titel: 'Personalnummer' },
      { feld: 'art', titel: 'Art' },
      { feld: 'kunde', titel: 'Kunde' },
      { feld: 'taetigkeit', titel: 'Tätigkeit' },
      { feld: 'beginn', titel: 'Beginn' },
      { feld: 'ende', titel: 'Ende' },
      { feld: 'einzelstunden', titel: 'Einzelstunden' },
      { feld: 'pausenstunden', titel: 'Pausenstunden' },
      { feld: 'gesamtstunden', titel: 'Gesamtstunden' },
      { feld: 'breitengrad', titel: 'GPS Breite' },
      { feld: 'laengengrad', titel: 'GPS Länge' },
      { feld: 'gps_genauigkeit', titel: 'GPS Genauigkeit (m)' },
      { feld: 'nachgetragen', titel: 'Nachgetragen' },
      { feld: 'korrigiert', titel: 'Manuell korrigiert' },
      { feld: 'bemerkung', titel: 'Bemerkung' },
    ],
  },
};
