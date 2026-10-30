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
 * ZIP-Archiv mit unkomprimierten Einträgen. Mit zip64 steht das Inhaltsverzeichnis nur im
 * ZIP64-Ende (Record + Locator); das klassische Ende trägt die Platzhalter 0xFFFF/0xFFFFFFFF.
 * Aufbau am Schluss bei zip64 ohne Kommentar: … Record (56) | Locator (20) | Ende (22).
 * @param {Array<[string, string | Buffer]>} entries Name und Inhalt
 * @param {{ comment?: string, zip64?: boolean }} [options]
 */
export function zipBytes(entries, { comment = '', zip64 = false } = {}) {
  /** @type {Buffer[]} */
  const locals = [];
  /** @type {Buffer[]} */
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // benötigte Version
    local.writeUInt16LE(0x0800, 6); // Namen in UTF-8
    local.writeUInt16LE(0, 8); // gespeichert, ohne Kompression
    local.writeUInt16LE(0, 10); // Zeit
    local.writeUInt16LE(0x21, 12); // Datum 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // erstellt mit
    central.writeUInt16LE(20, 6); // benötigte Version
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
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
 * @param {{ comment?: string, zip64?: boolean }} [options]
 */
export function docxBytes(text = 'Arbeitsblatt', options = {}) {
  return zipBytes([
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '</Types>'],
    ['_rels/.rels', RELS],
    ['word/document.xml', `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
      + `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`],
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
