// Typ eines hochgeladenen Arbeitsblatts am Inhalt erkennen, nicht nur an der Endung:
// - PDF: beginnt mit «%PDF-».
// - DOCX: ein ZIP-Archiv, dessen Inhaltsverzeichnis «word/document.xml» und
//   «[Content_Types].xml» enthält (ein beliebiges ZIP, XLSX oder JAR genügt nicht).
// - Foto: JPEG (der Browser wandelt jedes Foto vor dem Hochladen in JPEG um, siehe
//   public/js/sheet-image.js; dabei fallen EXIF- und GPS-Daten weg).
// - Text: gültiges UTF-8 ohne Nullbytes (PDF und ZIP erkennt die Prüfung vorher).
// Gelesen wird nur, was die Prüfung braucht (Anfang, Ende des ZIP), ausser bei Text.
import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';

/** @typedef {import('../../shared/sheets.js').SheetKind} SheetKind */

const ZIP_LOCAL = 0x04034b50;
const ZIP_END = 0x06054b50;
const ZIP_ENTRY = 0x02014b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
/** Das Ende-Verzeichnis steht in den letzten 22 Byte plus höchstens 65 535 Byte Kommentar */
const ZIP_TAIL = 22 + 65_535;
/** Grösstes Inhaltsverzeichnis, das gelesen wird (ein DOCX hat meist wenige KB) */
const MAX_DIRECTORY = 4 * 1024 * 1024;

/**
 * @param {number} fd
 * @param {number} position
 * @param {number} length
 */
function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const read = fs.readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
}

/**
 * Namen im Inhaltsverzeichnis eines ZIP-Archivs, oder null, wenn es keins ist.
 * @param {number} fd
 * @param {number} size
 * @returns {Set<string> | null}
 */
function zipNames(fd, size) {
  const tailStart = Math.max(0, size - ZIP_TAIL);
  const tail = readAt(fd, tailStart, size - tailStart);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === ZIP_END) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  let count = tail.readUInt16LE(end + 10);
  let directorySize = tail.readUInt32LE(end + 12);
  let directoryStart = tail.readUInt32LE(end + 16);
  // ZIP64 (manche Programme schreiben es auch für kleine Dateien): Werte aus dem ZIP64-Ende
  if (count === 0xffff || directorySize === 0xffffffff || directoryStart === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR) return null;
    const recordStart = Number(tail.readBigUInt64LE(locator + 8));
    if (recordStart + 56 > size) return null;
    const record = readAt(fd, recordStart, 56);
    if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_END) return null;
    count = Number(record.readBigUInt64LE(32));
    directorySize = Number(record.readBigUInt64LE(40));
    directoryStart = Number(record.readBigUInt64LE(48));
  }
  if (directorySize > MAX_DIRECTORY || directoryStart + directorySize > size) return null;
  const directory = readAt(fd, directoryStart, directorySize);
  /** @type {Set<string>} */
  const names = new Set();
  let offset = 0;
  for (let n = 0; n < count; n++) {
    if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== ZIP_ENTRY) return null;
    const nameLength = directory.readUInt16LE(offset + 28);
    const extraLength = directory.readUInt16LE(offset + 30);
    const commentLength = directory.readUInt16LE(offset + 32);
    if (offset + 46 + nameLength > directory.length) return null;
    names.add(directory.toString('utf8', offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}


/**
 * Erkennt den Typ einer gespeicherten Datei am Inhalt.
 * @param {string} file
 * @returns {SheetKind | null}
 */
export function detectSheetKind(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return null;
    const head = readAt(fd, 0, Math.min(size, 8));
    if (head.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image';
    if (head.length >= 4 && head.readUInt32LE(0) === ZIP_LOCAL) {
      const names = zipNames(fd, size);
      return names && names.has('word/document.xml') && names.has('[Content_Types].xml') ? 'docx' : null;
    }
    // Text: ganz lesen (höchstens 20 MiB). Programme, Bilder und Archive enthalten Nullbytes oder
    // kein gültiges UTF-8; Text, der mit «PK» oder «MZ» beginnt, bleibt Text.
    const text = readAt(fd, 0, size);
    return !text.includes(0) && isUtf8(text) ? 'text' : null;
  } finally {
    fs.closeSync(fd);
  }
}
