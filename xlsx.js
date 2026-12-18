// Schreibt eine einfache Excel-Datei (.xlsx) direkt im Browser, ohne fremde Bibliothek.
// Blätter: [{ name, zeilen: [[Wert, ...], ...], breiten: [Zeichen, ...] }]. Zahlen bleiben Zahlen,
// die erste Zeile ist fett. Die Datei ist ein ZIP ohne Kompression.

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // In XML verbotene Steuerzeichen entfernen
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

const spalte = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function blattXml(b) {
  const zeilen = b.zeilen.map((z, r) => `<row r="${r + 1}">${z.map((w, c) => {
    const ref = `${spalte(c)}${r + 1}`;
    const stil = r === 0 ? ' s="1"' : '';
    if (w == null || w === '') return '';
    if (typeof w === 'number' && Number.isFinite(w)) return `<c r="${ref}"${stil}><v>${w}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${stil}><is><t xml:space="preserve">${xml(w)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const breiten = (b.breiten ?? []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `${breiten ? `<cols>${breiten}</cols>` : ''}<sheetData>${zeilen}</sheetData></worksheet>`;
}

/** Blattnamen: höchstens 31 Zeichen, ohne : \ / ? * [ ], eindeutig. */
function namen(blaetter) {
  const vergeben = new Set();
  return blaetter.map((b, i) => {
    let n = String(b.name || `Blatt${i + 1}`).replace(/[:\\/?*[\]]/g, ' ').slice(0, 31).trim() || `Blatt${i + 1}`;
    let k = 2;
    while (vergeben.has(n.toLowerCase())) n = `${n.slice(0, 27)} (${k++})`;
    vergeben.add(n.toLowerCase());
    return n;
  });
}

const crcTabelle = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(daten) {
  let c = 0xffffffff;
  for (let i = 0; i < daten.length; i++) c = crcTabelle[(c ^ daten[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ZIP ohne Kompression: [{ name, text }] → Uint8Array */
export function zip(dateien) {
  const enc = new TextEncoder();
  const teile = [];
  const verzeichnis = [];
  let pos = 0;
  for (const d of dateien) {
    const name = enc.encode(d.name);
    const inhalt = typeof d.text === 'string' ? enc.encode(d.text) : d.text;
    const crc = crc32(inhalt);
    const kopf = new DataView(new ArrayBuffer(30));
    kopf.setUint32(0, 0x04034b50, true);
    kopf.setUint16(4, 20, true);
    kopf.setUint16(6, 0x0800, true); // UTF-8-Namen
    kopf.setUint32(14, crc, true);
    kopf.setUint32(18, inhalt.length, true);
    kopf.setUint32(22, inhalt.length, true);
    kopf.setUint16(26, name.length, true);
    teile.push(new Uint8Array(kopf.buffer), name, inhalt);
    const z = new DataView(new ArrayBuffer(46));
    z.setUint32(0, 0x02014b50, true);
    z.setUint16(4, 20, true);
    z.setUint16(6, 20, true);
    z.setUint16(8, 0x0800, true);
    z.setUint32(16, crc, true);
    z.setUint32(20, inhalt.length, true);
    z.setUint32(24, inhalt.length, true);
    z.setUint16(28, name.length, true);
    z.setUint32(42, pos, true);
    verzeichnis.push(new Uint8Array(z.buffer), name);
    pos += 30 + name.length + inhalt.length;
  }
  const groesse = verzeichnis.reduce((s, x) => s + x.length, 0);
  const ende = new DataView(new ArrayBuffer(22));
  ende.setUint32(0, 0x06054b50, true);
  ende.setUint16(8, dateien.length, true);
  ende.setUint16(10, dateien.length, true);
  ende.setUint32(12, groesse, true);
  ende.setUint32(16, pos, true);
  const alle = [...teile, ...verzeichnis, new Uint8Array(ende.buffer)];
  const ergebnis = new Uint8Array(alle.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of alle) {
    ergebnis.set(x, o);
    o += x.length;
  }
  return ergebnis;
}

export function xlsx(blaetter) {
  const n = namen(blaetter);
  const dateien = [
    { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + blaetter.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '</Types>' },
    { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>' },
    { name: 'xl/workbook.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
      + n.map((name, i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
      + '</sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + blaetter.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${blaetter.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + '</Relationships>' },
    { name: 'xl/styles.xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
      + '</styleSheet>' },
    ...blaetter.map((b, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: blattXml(b) })),
  ];
  return zip(dateien);
}
