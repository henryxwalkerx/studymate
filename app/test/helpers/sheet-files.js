// Kleine, synthetische Dateien für die Tests der Arbeitsblätter: PDF, JPEG (wie vom Handy nach
// der Umwandlung im Browser), PNG, EXE und ZIP-Archive (echtes Mini-DOCX, XLSX-ähnlich, beliebig).
// Die ZIP-Archive sind «stored» (ohne Kompression) mit korrekter CRC, also echte Archive.
import zlib from 'node:zlib';

/**
 * Minimales PDF; text landet im Inhalt (für die Prüfung, dass kein Inhalt ins Log gelangt).
 * @param {string} [text]
 */
export function pdfBytes(text = 'Testblatt') {
  return Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'utf8');
}

/**
 * Minimales JPEG (JFIF) mit Kommentarsegment, so wie der Browser ein Handyfoto umwandelt.
 * @param {string} [comment]
 */
export function jpegBytes(comment = 'Foto') {
  const text = Buffer.from(comment, 'utf8');
  const com = Buffer.alloc(4);
  com.writeUInt16BE(0xfffe, 0);
  com.writeUInt16BE(text.length + 2, 2);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]), // APP0 JFIF
    com, text,
    Buffer.from([0xff, 0xd9]), // EOI
  ]);
}

/** PNG-Signatur mit IHDR-Anfang (ein Foto, das nicht umgewandelt wurde) */
export function pngBytes() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01]);
}

/** HEIC vom iPhone (ftyp-Box), wie es ohne Umwandlung ankäme */
export function heicBytes() {
  return Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1')]);
}

/** Anfang einer Windows-EXE («MZ») */
export function exeBytes() {
  return Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), Buffer.from('This program cannot be run in DOS mode.', 'latin1')]);
}

/**
 * @typedef {object} ZipEntryOptions
 * @property {boolean} [deflate] komprimiert (Methode 8, wie Word es schreibt) statt «stored»
 * @property {number} [declaredSize] entpackte Grösse im Inhaltsverzeichnis (gelogen bei einer Zip-Bombe)
 */

/**
 * ZIP-Archiv, standardmässig mit unkomprimierten Einträgen. Mit zip64 steht das
 * Inhaltsverzeichnis nur im ZIP64-Ende (Record + Locator); das klassische Ende trägt die
 * Platzhalter 0xFFFF/0xFFFFFFFF. Aufbau am Schluss bei zip64 ohne Kommentar: … Record (56) |
 * Locator (20) | Ende (22). Mit zip64Entries tragen auch die Einträge ihre Grössen und ihre Lage
 * nur im ZIP64-Zusatzfeld (0x0001), wie bei Archiven über 4 GiB.
 * @param {Array<[string, string | Buffer] | [string, string | Buffer, ZipEntryOptions]>} entries Name, Inhalt, Optionen
 * @param {{ comment?: string, zip64?: boolean, zip64Entries?: boolean }} [options]
 */
export function zipBytes(entries, { comment = '', zip64 = false, zip64Entries = false } = {}) {
  /** @type {Buffer[]} */
  const locals = [];
  /** @type {Buffer[]} */
  const centrals = [];
  let offset = 0;
  for (const [name, content, entryOptions = {}] of entries) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = entryOptions.deflate ? zlib.deflateRawSync(raw) : raw;
    const size = entryOptions.declaredSize ?? raw.length;
    const method = entryOptions.deflate ? 8 : 0;
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(raw);
    // ZIP64-Zusatzfelder: lokal Grösse und komprimierte Grösse, im Verzeichnis dazu die Lage
    const localExtra = Buffer.alloc(zip64Entries ? 20 : 0);
    const centralExtra = Buffer.alloc(zip64Entries ? 28 : 0);
    if (zip64Entries) {
      localExtra.writeUInt16LE(0x0001, 0);
      localExtra.writeUInt16LE(16, 2);
      localExtra.writeBigUInt64LE(BigInt(size), 4);
      localExtra.writeBigUInt64LE(BigInt(data.length), 12);
      centralExtra.writeUInt16LE(0x0001, 0);
      centralExtra.writeUInt16LE(24, 2);
      centralExtra.writeBigUInt64LE(BigInt(size), 4);
      centralExtra.writeBigUInt64LE(BigInt(data.length), 12);
      centralExtra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(zip64Entries ? 45 : 20, 4); // benötigte Version
    local.writeUInt16LE(0x0800, 6); // Namen in UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // Zeit
    local.writeUInt16LE(0x21, 12); // Datum 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(zip64Entries ? 0xffffffff : data.length, 18);
    local.writeUInt32LE(zip64Entries ? 0xffffffff : size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(zip64Entries ? 45 : 20, 4); // erstellt mit
    central.writeUInt16LE(zip64Entries ? 45 : 20, 6); // benötigte Version
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(zip64Entries ? 0xffffffff : data.length, 20);
    central.writeUInt32LE(zip64Entries ? 0xffffffff : size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt32LE(zip64Entries ? 0xffffffff : offset, 42);
    locals.push(local, nameBytes, localExtra, data);
    centrals.push(central, nameBytes, centralExtra);
    offset += 30 + nameBytes.length + localExtra.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const commentBytes = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  if (!zip64) return Buffer.concat([...locals, directory, end, commentBytes]);

  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4); // Grösse des restlichen Records
  record.writeUInt16LE(45, 12); // erstellt mit
  record.writeUInt16LE(45, 14); // benötigte Version
  record.writeBigUInt64LE(BigInt(entries.length), 24);
  record.writeBigUInt64LE(BigInt(entries.length), 32);
  record.writeBigUInt64LE(BigInt(directory.length), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(offset + directory.length), 8); // Position des Records
  locator.writeUInt32LE(1, 16); // Anzahl Disks
  return Buffer.concat([...locals, directory, record, locator, end, commentBytes]);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const RELS = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  + '</Relationships>';

/**
 * Kleinstes gültiges DOCX: Inhaltstypen, Beziehungen, Dokument mit einem Absatz.
 * @param {string} [text]
 * @param {{ comment?: string, zip64?: boolean, zip64Entries?: boolean, body?: string, document?: ZipEntryOptions }} [options]
 *   body: eigenes XML im w:body statt eines Absatzes mit text; document: Optionen für word/document.xml
 */
export function docxBytes(text = 'Arbeitsblatt', { body, document = {}, ...options } = {}) {
  return zipBytes([
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '</Types>', { deflate: document.deflate }],
    ['_rels/.rels', RELS, { deflate: document.deflate }],
    ['word/document.xml', `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
      + `<w:body>${body ?? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`}</w:body></w:document>`, document],
  ], options);
}

/** XLSX-ähnliches Archiv: Inhaltstypen ja, aber kein word/document.xml */
export function xlsxLikeBytes() {
  return zipBytes([
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`],
    ['_rels/.rels', RELS],
    ['xl/workbook.xml', `${XML_HEAD}<workbook/>`],
  ]);
}

/** Beliebiges ZIP (z. B. ein umbenanntes Archiv) */
export function plainZipBytes() {
  return zipBytes([['notizen.txt', 'Nur ein Archiv']]);
}

/**
 * PDF-Bombe: eine Seite, deren Inhaltsstrom (FlateDecode) nur ein paar hundert KB gross ist, sich
 * aber auf megabytes MB Leerzeichen entpackt. Komprimiert wird gestückelt (wenig Speicher im Test).
 * @param {number} megabytes
 */
export async function pdfBombBytes(megabytes) {
  const deflate = zlib.createDeflate({ level: 9 });
  /** @type {Buffer[]} */
  const chunks = [];
  deflate.on('data', (chunk) => chunks.push(chunk));
  const ended = new Promise((resolve) => deflate.on('end', resolve));
  const block = Buffer.alloc(1024 * 1024, 0x20);
  for (let i = 0; i < megabytes; i++) {
    if (!deflate.write(block)) await new Promise((resolve) => deflate.once('drain', resolve));
  }
  deflate.end();
  await ended;
  const data = Buffer.concat(chunks);
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>'),
    Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]),
  ];
  /** @type {Buffer[]} */
  const parts = [Buffer.from('%PDF-1.4\n')];
  /** @type {number[]} */
  const offsets = [];
  let length = parts[0].length;
  objects.forEach((object, i) => {
    offsets.push(length);
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
    parts.push(part);
    length += part.length;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** @param {string} text Text als PDF-String (Klammern und Backslash maskiert, Latin-1 wie WinAnsi) */
const pdfString = (text) => `(${text.replace(/[\\()]/g, (char) => `\\${char}`)})`;

/**
 * Echtes PDF mit Textebene (Helvetica, WinAnsi), wie ein Textverarbeitungsprogramm es schreibt:
 * Katalog, Seitenbaum, Schrift, je Seite ein Inhaltsstrom, Querverweistabelle mit stimmenden
 * Offsets. Eine leere Seite hat keinen Text (wie ein Scan, der nur aus Bildern besteht).
 * @param {string[][]} pages Zeilen pro Seite
 */
export function textPdfBytes(pages) {
  /** @type {string[]} */
  const objects = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((lines, i) => {
    const content = lines.length === 0 ? ''
      : `BT /F1 12 Tf 14 TL 50 800 Td ${lines.map((line) => `${pdfString(line)} Tj T*`).join(' ')} ET`;
    objects[pageIds[i]] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] '
      + `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i] + 1} 0 R >>`;
    objects[pageIds[i] + 1] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
  });
  let pdf = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  /** @type {number[]} */
  const offsets = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
