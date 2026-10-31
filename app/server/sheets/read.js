// Arbeitsblätter lesen, ohne KI: Text aus Text-PDFs (pdf.js ohne eval), DOCX (eigenes Entpacken
// mit Schutz vor Zip-Bomben) und Textdateien. PDFs mit kaum Text gelten als Scan: Sie gehen
// später als PDF an die KI (höchstens MAX_SCAN_PAGES Seiten). Fotos liest erst die KI.
// Läuft im Kindprozess (read-worker.js) mit Zeit- und Speichergrenze, gestartet über readSheet().
import { execFile, fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

/** Mehr Zeichen gehen nicht an die KI (ein Blatt hat selten über 30 000) */
export const MAX_TEXT_CHARS = 200_000;
/** Gescannte PDFs: höchstens so viele Seiten */
export const MAX_SCAN_PAGES = 40;
/** Durchschnittlich weniger Zeichen pro Seite: Das PDF ist ein Scan (Bilder statt Text) */
const SCAN_CHARS_PER_PAGE = 40;
/** Grösster entpackter Inhalt eines DOCX (Schutz vor Zip-Bomben) */
const MAX_DOCX_XML = 20 * 1024 * 1024;
const READ_TIMEOUT_MS = 60_000;
/** Arbeitsspeicher des Kindprozesses insgesamt (RSS); die Heap-Grenze von V8 allein reicht nicht,
 * weil pdf.js entpackte Daten ausserhalb des Heaps hält */
const MAX_RSS_BYTES = 512 * 1024 * 1024;
const RSS_CHECK_MS = 200;
const WORKER = path.join(import.meta.dirname, 'read-worker.js');

/**
 * @typedef {{ mode: 'text', text: string, pages: number | null } | { mode: 'pdf', pages: number } | { mode: 'image' }} ReadResult
 *   text: Text für die KI; pdf: das PDF selbst geht an die KI (Scan); image: das Foto geht an die KI
 */

export class ReadError extends Error {
  /** @param {'unreadable' | 'empty' | 'too_long' | 'too_many_pages' | 'timeout' | 'too_large'} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// ---------- ZIP (nur was ein DOCX braucht) ----------

/**
 * Einträge des Inhaltsverzeichnisses mit Lage der Daten; ZIP64 eingeschlossen.
 * @param {Buffer} zip
 * @returns {Map<string, { method: number, compressedSize: number, size: number, offset: number }>}
 */
function zipEntries(zip) {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ReadError('unreadable');
  let count = zip.readUInt16LE(end + 10);
  let start = zip.readUInt32LE(end + 16);
  if (count === 0xffff || start === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || zip.readUInt32LE(locator) !== 0x07064b50) throw new ReadError('unreadable');
    const record = Number(zip.readBigUInt64LE(locator + 8));
    if (record + 56 > zip.length || zip.readUInt32LE(record) !== 0x06064b50) throw new ReadError('unreadable');
    count = Number(zip.readBigUInt64LE(record + 32));
    start = Number(zip.readBigUInt64LE(record + 48));
  }
  /** @type {Map<string, { method: number, compressedSize: number, size: number, offset: number }>} */
  const entries = new Map();
  let at = start;
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new ReadError('unreadable');
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    let compressedSize = zip.readUInt32LE(at + 20);
    let size = zip.readUInt32LE(at + 24);
    let offset = zip.readUInt32LE(at + 42);
    // ZIP64-Zusatzfeld (0x0001): die Werte, die oben 0xFFFFFFFF sind, in fester Reihenfolge
    for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength;) {
      const id = zip.readUInt16LE(x);
      const length = zip.readUInt16LE(x + 2);
      if (id === 0x0001) {
        let y = x + 4;
        if (size === 0xffffffff) { size = Number(zip.readBigUInt64LE(y)); y += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(zip.readBigUInt64LE(y)); y += 8; }
        if (offset === 0xffffffff) offset = Number(zip.readBigUInt64LE(y));
      }
      x += 4 + length;
    }
    entries.set(name, { method: zip.readUInt16LE(at + 10), compressedSize, size, offset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Inhalt eines Eintrags, höchstens limit Byte entpackt (sonst Abbruch: Zip-Bombe).
 * @param {Buffer} zip
 * @param {{ method: number, compressedSize: number, size: number, offset: number }} entry
 * @param {number} limit
 */
function zipEntryData(zip, entry, limit) {
  if (entry.size > limit || entry.offset + 30 > zip.length || zip.readUInt32LE(entry.offset) !== 0x04034b50) throw new ReadError('unreadable');
  const dataStart = entry.offset + 30 + zip.readUInt16LE(entry.offset + 26) + zip.readUInt16LE(entry.offset + 28);
  const data = zip.subarray(dataStart, dataStart + entry.compressedSize);
  if (data.length !== entry.compressedSize) throw new ReadError('unreadable');
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw new ReadError('unreadable');
  try {
    return inflateRawSync(data, { maxOutputLength: limit });
  } catch {
    throw new ReadError('unreadable');
  }
}

/** @param {string} text */
const decodeXml = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[/** @type {string} */ (entity).toLowerCase()];
  if (named) return named;
  const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
  // Ohne einzelne Surrogate (D800–DFFF): Sie sind kein gültiger Text
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
});

/**
 * Text eines DOCX: Absätze als Zeilen, Tabulatoren und Umbrüche bleiben.
 * @param {Buffer} docx
 */
export function docxText(docx) {
  const entry = zipEntries(docx).get('word/document.xml');
  if (!entry) throw new ReadError('unreadable');
  const xml = zipEntryData(docx, entry, MAX_DOCX_XML).toString('utf8');
  let text = '';
  // [^<>]* statt [^>]*: Ein Attributteil endet spätestens beim nächsten «<» (sonst quadratisch bei «<w:t <w:t …»)
  for (const match of xml.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<\/w:p>/g)) {
    if (match[1] !== undefined) text += decodeXml(match[1]);
    else if (match[0] === '<w:tab/>') text += '\t';
    else text += '\n';
  }
  return text;
}

/**
 * Text eines PDF; mit kaum Text ein Scan.
 * @param {Buffer} pdfBytes
 * @returns {Promise<ReadResult>}
 */
export async function pdfContent(pdfBytes) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  let pages;
  let text;
  try {
    // Der pdf.js-Build von unpdf enthält weder eval noch new Function: Kein Code aus dem PDF läuft
    const pdf = await getDocumentProxy(new Uint8Array(pdfBytes), { verbosity: 0 });
    ({ totalPages: pages, text } = await extractText(pdf, { mergePages: true }));
  } catch {
    throw new ReadError('unreadable');
  }
  // Ohne eine einzige Seite gibt es nichts zu lesen (und nichts an die KI zu schicken)
  if (pages === 0) throw new ReadError('empty');
  const clean = text.replace(/[ \t]+\n/g, '\n').trim();
  if (clean.length >= SCAN_CHARS_PER_PAGE * Math.max(1, pages)) return { mode: 'text', text: clean, pages };
  if (pages > MAX_SCAN_PAGES) throw new ReadError('too_many_pages');
  return { mode: 'pdf', pages };
}

/**
 * Liest ein Blatt (im Kindprozess aufrufen).
 * @param {string} file
 * @param {import('../../shared/sheets.js').SheetKind} kind
 * @returns {Promise<ReadResult>}
 */
export async function readSheetContent(file, kind) {
  if (kind === 'image') return { mode: 'image' };
  const bytes = fs.readFileSync(file);
  /** @type {ReadResult} */
  let result;
  if (kind === 'pdf') result = await pdfContent(bytes);
  else if (kind === 'docx') result = { mode: 'text', text: docxText(bytes).trim(), pages: null };
  else result = { mode: 'text', text: bytes.toString('utf8').replace(/^\ufeff/, '').trim(), pages: null };
  if (result.mode === 'text') {
    if (result.text.length === 0) throw new ReadError('empty');
    if (result.text.length > MAX_TEXT_CHARS) throw new ReadError('too_long');
  }
  return result;
}

/** Immer nur ein Leser gleichzeitig: Zwei Speicherfresser auf einmal sollen nicht vorkommen */
let readerQueue = Promise.resolve();

/**
 * Arbeitsspeicher (RSS) eines Prozesses in Byte, oder null (z. B. schon beendet).
 * @param {number} pid
 * @returns {Promise<number | null>}
 */
function rssOf(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 1_000 }, (error, stdout) => {
      const kb = Number(String(stdout).trim());
      resolve(error || !Number.isFinite(kb) || kb <= 0 ? null : kb * 1024);
    });
  });
}

/**
 * Liest ein Blatt in einem Kindprozess: höchstens 60 Sekunden, V8-Heap höchstens 256 MB und der
 * ganze Prozess höchstens MAX_RSS_BYTES (wird regelmässig gemessen, darüber SIGKILL), immer nur
 * einer gleichzeitig. Ein kaputtes oder bösartiges Blatt kann so den Server nicht lahmlegen.
 * @param {string} file
 * @param {import('../../shared/sheets.js').SheetKind} kind
 * @param {{ timeoutMs?: number, maxRssBytes?: number }} [options]
 * @returns {Promise<ReadResult>}
 */
export function readSheet(file, kind, options = {}) {
  const run = readerQueue.then(() => readInChild(file, kind, options));
  readerQueue = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * @param {string} file
 * @param {import('../../shared/sheets.js').SheetKind} kind
 * @param {{ timeoutMs?: number, maxRssBytes?: number }} options
 * @returns {Promise<ReadResult>}
 */
function readInChild(file, kind, { timeoutMs = READ_TIMEOUT_MS, maxRssBytes = MAX_RSS_BYTES }) {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [], {
      execArgv: ['--max-old-space-size=256'],
      env: { PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'json',
    });
    let settled = false;
    /** @param {() => void} settle */
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      child.kill('SIGKILL');
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new ReadError('timeout'))), timeoutMs);
    // Speicher messen: zu viel heisst zu gross zum Lesen
    const watchdog = setInterval(async () => {
      if (settled || child.pid === undefined) return;
      const rss = await rssOf(child.pid);
      if (rss !== null && rss > maxRssBytes) finish(() => reject(new ReadError('too_large')));
    }, RSS_CHECK_MS);
    child.on('message', (/** @type {any} */ message) => {
      finish(() => (message?.ok ? resolve(message.result) : reject(new ReadError(message?.code ?? 'unreadable'))));
    });
    child.on('error', () => finish(() => reject(new ReadError('unreadable'))));
    child.on('exit', () => finish(() => reject(new ReadError('unreadable'))));
    child.send({ file, kind });
  });
}
