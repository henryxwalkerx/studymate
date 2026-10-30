// Arbeitsblätter im Browser (Schritt 9): Ein Konto lädt PDF, DOCX, Fotos und Text hoch (auswählen
// und hineinziehen), die Liste bleibt nach dem Neuladen, der Download liefert dieselben Bytes als
// Anhang; Fotos (vorher bis 50 MB) kommen als JPEG mit höchstens 2576 px und ohne EXIF an.
// Ablehnungen im Browser (Typ, Grösse, leer, nicht lesbares Foto; ohne Anfrage) und vom Server
// (falscher Inhalt je Art, Duplikat, Speicher voll, laufender Upload, abgelaufene Sitzung).
// Endung aus dem MIME-Typ, Blätter früherer Modulversionen, Löschen mit Bestätigung (bleibt offen,
// wenn die Liste neu gezeichnet wird), nur Tastatur, Abbrechen (beim Senden und beim Vorbereiten
// eines Fotos), «Checking …» nach dem Senden, fremde Konten, Gast und ohne Session, Einstieg vom
// Dashboard; Layout und Zugänglichkeit in Hell und Dunkel.
// Alle Dateien entstehen im Test (keine echten Arbeitsblätter, keine Inhalte des Modulbaukastens).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough,
  unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';
import { lastSignInLink } from './outbox.js';

const MODULE_901 = `${STUDYMATE_TEST_URL}/module/901`;
const FILES_901 = `${MODULE_901}/files`;
const JSON_HEADERS = { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/json' };
const LEAD_ACCOUNT = 'Upload worksheets for M901 - Testmodul Serverdienste einrichten. Only you can see them.';
const LEAD_NO_ACCOUNT = 'Worksheets for M901 - Testmodul Serverdienste einrichten.';
const NEEDS_ACCOUNT = 'Uploading worksheets needs an account, so your files stay with you.';
const GUEST_TEXT = `${NEEDS_ACCOUNT} As a guest you can practise, but not upload.`;
const RECEIVED = "Received – reading isn't connected yet.";
const EMPTY_LIST = 'No sheets yet. Uploaded worksheets show up here.';
const HONEST_NOTE = "StudyMate saves your sheets, but it can't read them yet. So for now, no questions are written from them.";
const DROP_HINT = 'PDF, DOCX, a photo of a sheet, or plain text - max. 20 MB';
const TYPE_HINT = 'Use a PDF, DOCX, a photo of a sheet, or plain text.';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PHOTO_BYTES = 50 * 1024 * 1024;
const MAX_EDGE = 2576;
/** Vom Server gewollt abgelehnte Uploads meldet Chromium als Ladefehler; nur diese sind erlaubt */
const EXPECTED_REJECTION = /^Failed to load resource: the server responded with a status of (409|415) /;
/** Datenbank des Test-Servers (tools/serve-studymate-test.js) */
const DB_FILE = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'studymate.db');
const SPACE_FULL = "There isn't enough space left for this file: each account can keep up to 300 MB of worksheets. Delete sheets you no longer need and try again.";
const UPLOAD_RUNNING = 'Another upload is still running, maybe in another tab. Wait for it to finish and try again.';

/**
 * Meldung, wenn der Inhalt nicht zur Endung passt (Text: kein UTF-8)
 * @param {string} name
 * @param {'PDF' | 'DOCX' | 'Photo' | 'text'} kind
 */
const mismatchText = (name, kind) => (kind === 'text'
  ? `${name} isn't plain text in UTF-8, so it wasn't uploaded. Save it as UTF-8 text and try again.`
  : `The content of ${name} isn't a real ${kind} file, so it wasn't uploaded. Save it again as ${kind} and try again.`);

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */
/** @typedef {import('@playwright/test').APIRequestContext} APIRequestContext */
/** @typedef {{ name: string, mimeType: string, buffer: Buffer }} FilePayload */
/** @typedef {{ id: string, name: string, kind: string, size: number, status: string, version: number, createdAt: string }} SheetInfo */

// ---------- Anmelden ----------

/**
 * Eindeutige Schuladresse vorname.nachname… für diesen Lauf (höchstens 3 Links pro Adresse).
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} first
 */
function schoolEmail(testInfo, first) {
  return `${first}.blatt${testInfo.project.name}${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}@stu.gbchur.ch`;
}

/**
 * Meldet einen Browser-Kontext an: Link anfordern und so einlösen wie die Bestätigungsseite
 * (wie in account.spec.js). Der Request-Kontext teilt die Cookies mit seinen Seiten.
 * @param {APIRequestContext} request
 * @param {string} email
 */
async function signInAs(request, email) {
  const sent = await request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-in/magic-link`, { headers: JSON_HEADERS, data: JSON.stringify({ email }) });
  expect(sent.status(), 'Link angefordert').toBe(200);
  const token = new URLSearchParams(new URL(lastSignInLink(email) ?? STUDYMATE_TEST_URL).hash.slice(1)).get('token') ?? '';
  const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
  const verified = await request.get(`${STUDYMATE_TEST_URL}/api/auth/magic-link/verify?${params}`, {
    headers: { 'X-StudyMate-Confirm': '1' }, maxRedirects: 0,
  });
  expect(verified.status(), 'Link eingelöst').toBe(302);
}

/**
 * Macht den Kontext zum Gast (wie «Continue without signing in»).
 * @param {APIRequestContext} request
 */
async function becomeGuest(request) {
  const res = await request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-in/anonymous`, { headers: JSON_HEADERS, data: '{}' });
  expect(res.status(), 'Gast angelegt').toBe(200);
}

// ---------- API ----------

/**
 * Lädt ein Blatt direkt über die API hoch (für Vorbereitungen; der Browser-Weg wird eigens geprüft).
 * @param {APIRequestContext} request
 * @param {string} name
 * @param {Buffer} buffer
 * @param {string} [module]
 * @returns {Promise<SheetInfo>}
 */
async function uploadViaApi(request, name, buffer, module = '901') {
  const res = await request.post(`${STUDYMATE_TEST_URL}/api/sheets?module=${module}`, {
    headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': encodeURIComponent(name) },
    data: buffer,
  });
  expect(res.status(), `${name} über die API hochgeladen`).toBe(201);
  return (await res.json()).sheet;
}

/**
 * Blätter eines Moduls (alle Versionen) und aktuelle Modulversion laut Server
 * @param {APIRequestContext} request
 * @param {string} [module]
 * @returns {Promise<{ sheets: SheetInfo[], version: number }>}
 */
async function listWithVersion(request, module = '901') {
  const res = await request.get(`${STUDYMATE_TEST_URL}/api/sheets?module=${module}`);
  expect(res.status(), 'Liste geladen').toBe(200);
  return res.json();
}

/**
 * Blätter eines Moduls laut Server
 * @param {APIRequestContext} request
 * @param {string} [module]
 */
const listViaApi = async (request, module = '901') => (await listWithVersion(request, module)).sheets;

/** @param {string} id */
const fileUrl = (id) => `${STUDYMATE_TEST_URL}/api/sheets/${id}/file`;

/**
 * Zählt Uploads, die den Browser verlassen (POST /api/sheets).
 * @param {Page} page
 */
function uploadRequests(page) {
  /** @type {string[]} */
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/sheets') posts.push(request.url());
  });
  return posts;
}

// ---------- Testdateien ----------

/**
 * Kleines, gültiges PDF mit einer Seite und einer Zeile Text (nur ASCII).
 * @param {string} text
 */
function pdfBytes(text) {
  const stream = `BT /F1 18 Tf 72 770 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  /** @type {number[]} */
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/**
 * ZIP-Archiv ohne Kompression (stored), genug für ein DOCX.
 * @param {Array<{ name: string, data: string }>} entries
 */
function zipBytes(entries) {
  /** @type {Buffer[]} */
  const locals = [];
  /** @type {Buffer[]} */
  const centrals = [];
  let offset = 0;
  const dosDate = (1 << 5) | 1; // 1. Januar 1980
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // Namen in UTF-8
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/**
 * Kleinstes gültiges Word-Dokument mit einem Absatz.
 * @param {string} text
 */
function docxBytes(text) {
  return zipBytes([
    {
      name: '[Content_Types].xml',
      data: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '</Types>',
    },
    {
      name: '_rels/.rels',
      data: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        + '</Relationships>',
    },
    {
      name: 'word/document.xml',
      data: `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
        + `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
}

/**
 * PNG in Graustufen mit Alphakanal: «Textzeilen» auf hellem Grund, oben links ein durchsichtiges
 * Quadrat mit schwarzem Farbwert (wird es nicht auf Weiss gelegt, erscheint es im JPEG schwarz).
 * Unkomprimiert (stored) ist die Datei so gross wie die Pixel, wie ein Scan mit vielen Megabyte.
 * @param {number} width
 * @param {number} height
 * @param {{ stored?: boolean }} [options]
 */
function pngBytes(width, height, { stored = false } = {}) {
  const rowLength = 1 + width * 2;
  const raw = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y++) {
    const row = y * rowLength;
    const line = y % 120 < 40;
    for (let x = 0; x < width; x++) {
      const transparent = x < 300 && y < 300;
      raw[row + 1 + x * 2] = transparent ? 0 : (line && x > 150 && x < width - 150 ? 60 : 245);
      raw[row + 2 + x * 2] = transparent ? 0 : 255;
    }
  }
  /**
   * @param {string} type
   * @param {Buffer} data
   */
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // Bit pro Kanal
  header[9] = 4; // Graustufen mit Alpha
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: stored ? 0 : 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Handyfoto: JPEG im Querformat, im Browser gezeichnet (Canvas), wie eine Kamera es liefert.
 * @param {Page} page
 * @param {number} width
 * @param {number} height
 */
async function cameraJpeg(page, width, height) {
  const dataUrl = await page.evaluate(async ([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Kein Canvas');
    context.fillStyle = '#f2efe6';
    context.fillRect(0, 0, w, h);
    context.fillStyle = '#2b2b2b';
    for (let y = 240; y < h - 240; y += 110) context.fillRect(260, y, w - 520 - ((y / 110) % 5) * 300, 34);
    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.85);
    });
    if (!(blob instanceof Blob)) throw new Error('Kein JPEG');
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(blob);
    });
  }, [width, height]);
  const text = String(dataUrl);
  return Buffer.from(text.slice(text.indexOf(',') + 1), 'base64');
}

/**
 * Fügt einem JPEG einen EXIF-Block wie von einer Handykamera hinzu: Ausrichtung 6 (um 90° drehen,
 * also eigentlich Hochformat) und ein GPS-Eintrag. Beides darf nicht auf dem Server landen.
 * @param {Buffer} jpeg
 */
function withCameraExif(jpeg) {
  // TIFF (Big Endian): IFD0 mit Orientation = 6 und Zeiger auf GPS-IFD; GPS-IFD mit GPSLatitudeRef «N»
  const tiff = Buffer.alloc(56);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(2, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(6, 18);
  tiff.writeUInt16BE(0x8825, 22);
  tiff.writeUInt16BE(4, 24);
  tiff.writeUInt32BE(1, 26);
  tiff.writeUInt32BE(38, 30);
  tiff.writeUInt32BE(0, 34);
  tiff.writeUInt16BE(1, 38);
  tiff.writeUInt16BE(0x0001, 40);
  tiff.writeUInt16BE(2, 42);
  tiff.writeUInt32BE(2, 44);
  tiff.write('N', 48, 'latin1');
  tiff.writeUInt32BE(0, 52);
  const exifHeader = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0]); // «Exif» und zwei Nullbytes
  const length = Buffer.alloc(2);
  length.writeUInt16BE(2 + exifHeader.length + tiff.length, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), length, exifHeader, tiff]);
  // Nach SOI und dem JFIF-Block (APP0) einfügen
  const app0End = jpeg[3] === 0xe0 ? 4 + jpeg.readUInt16BE(4) : 2;
  return Buffer.concat([jpeg.subarray(0, app0End), app1, jpeg.subarray(app0End)]);
}

/**
 * Bildgrösse eines JPEG aus dem SOF-Block, oder null, wenn es keins ist.
 * @param {Buffer} buffer
 */
function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) return null;
    const marker = buffer[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buffer.readUInt16BE(i + 7), height: buffer.readUInt16BE(i + 5) };
    }
    i += 2 + buffer.readUInt16BE(i + 2);
  }
  return null;
}

/** Enthält das JPEG einen EXIF-Block? @param {Buffer} buffer */
const hasExif = (buffer) => buffer.includes(Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0]));

/**
 * Grösse, wie die Liste sie zeigt: aufgerundete KB, ab 1000 KB MB mit einer Stelle (aufgerundet)
 * @param {number} bytes
 */
const shownSize = (bytes) => (bytes < 1000 * 1024
  ? `${Math.ceil(bytes / 1024)} KB`
  : `${Math.ceil((bytes / (1024 * 1024)) * 10) / 10} MB`);

/**
 * Tag des Uploads, wie die Seite ihn zeigt (im Browser gerechnet, damit dieselben Sprachdaten gelten)
 * @param {Page} page
 */
const uploadDay = (page) => page.evaluate(() => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Zurich',
}).format(new Date()));

// ---------- Seite ----------

/** @param {Page} page */
const fileInput = (page) => page.getByRole('main').locator('input[type="file"]');
/** @param {Page} page */
const listHeading = (page) => page.getByRole('main').getByRole('heading', { level: 2, name: /^Your sheets/ });
/** @param {Page} page */
const statusRegion = (page) => page.getByRole('main').getByRole('status');
/** @param {Page} page */
const alertRegion = (page) => page.getByRole('main').getByRole('alert');
/** @param {Page} page */
const progressBox = (page) => page.locator('.upload-progress');

/**
 * Eintrag eines Blatts in der Liste
 * @param {Page} page
 * @param {string} name
 */
const sheetItem = (page, name) => page.getByRole('main').getByRole('listitem')
  .filter({ has: page.locator('.sheet-name').getByText(name, { exact: true }) });

/**
 * Wählt eine Datei über das Dateifeld und wartet auf die Meldung «… is uploaded.»
 * @param {Page} page
 * @param {FilePayload | string} file
 * @param {string} storedName
 */
async function chooseAndUpload(page, file, storedName) {
  await fileInput(page).setInputFiles(file);
  await expect(statusRegion(page)).toHaveText(`${storedName} is uploaded.`, { timeout: 30_000 });
  await expect(alertRegion(page)).toHaveText('');
  await expect(progressBox(page)).toBeHidden();
}

/**
 * Tab (oder Shift+Tab), bis das Element den Fokus hat
 * @param {Page} page
 * @param {Locator} target
 * @param {string} [key]
 */
async function tabTo(page, target, key = 'Tab') {
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

/**
 * Hat das fokussierte Element einen sichtbaren Fokusrahmen (:focus-visible, mindestens 2 px)?
 * @param {Page} page
 */
const focusRingVisible = (page) => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  const style = getComputedStyle(el);
  return el.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
});

/**
 * Rahmen der Ablagefläche, solange das (unsichtbare) Dateifeld den Tastaturfokus hat
 * @param {Page} page
 */
const dropZoneRing = (page) => page.locator('.drop-zone').evaluate((zone) => {
  const style = getComputedStyle(zone);
  return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
});

/**
 * Tippziele unter 44 × 44 px. Das Dateifeld ist absichtlich nur 1 × 1 px gross und abgeschnitten
 * (.visually-hidden): Getippt wird auf sein Label, die ganze Ablagefläche (eigens geprüft).
 * @param {Page} page
 */
async function smallTargets(page) {
  const hiddenFileInput = await page.locator('input[type="file"].visually-hidden').count();
  return (await smallTapTargets(page))
    .filter((target) => !(hiddenFileInput === 1 && target.element === 'input «»' && target.width <= 1 && target.height <= 1));
}

/**
 * Zieht Dateien auf ein Element (synthetische Drag-Ereignisse mit echten File-Objekten).
 * @param {Page} page
 * @param {string} selector
 * @param {Array<{ name: string, type: string, text: string }>} files
 * @returns {Promise<{ hotWhileOver: boolean, dropHandled: boolean }>}
 */
function dropFiles(page, selector, files) {
  return page.evaluate(([sel, list]) => {
    const target = document.querySelector(sel);
    if (!target) throw new Error(`${sel} fehlt`);
    const transfer = new DataTransfer();
    for (const file of list) transfer.items.add(new File([file.text], file.name, { type: file.type }));
    /** @param {string} type */
    const fire = (type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    fire('dragenter');
    fire('dragover');
    const zone = document.querySelector('.drop-zone');
    const hotWhileOver = Boolean(zone?.classList.contains('is-hot'));
    // dispatchEvent gibt false zurück, wenn die Seite den Standard (Datei öffnen) verhindert hat
    const dropHandled = !fire('drop');
    return { hotWhileOver, dropHandled };
  }, /** @type {const} */ ([selector, files]));
}

// ---------- Tests ----------

test('Konto lädt PDF, DOCX, Handyfoto, PNG und Text hoch; Liste mit ehrlichem Stand bleibt nach Neuladen; Download liefert die Bytes als Anhang', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'anna'));
  await page.goto(FILES_901);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Scan a worksheet');
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(main.locator('.sheets-lead')).toHaveText(LEAD_ACCOUNT);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await expect(main.getByText(EMPTY_LIST, { exact: true })).toBeVisible();
  await expect(main.locator('.drop-title')).toHaveText('Choose a worksheet or drop it here');
  await expect(main.locator('.drop-hint')).toHaveText(DROP_HINT);
  await expect(main.locator('.sheets-note')).toHaveText(HONEST_NOTE);
  await expect(progressBox(page)).toBeHidden();
  // Das Dateifeld ist über die ganze Fläche beschriftet und beschrieben
  const input = fileInput(page);
  await expect(input).toHaveAccessibleName(/^Choose a worksheet or drop it here/);
  await expect(input).toHaveAccessibleDescription(new RegExp(`^${DROP_HINT}`));
  await expect(input).toHaveAttribute('accept', '.pdf,.docx,.txt,image/*');
  expect(await input.evaluate((el) => /** @type {HTMLInputElement} */ (el).multiple), 'nur eine Datei auf einmal').toBe(false);

  const today = await uploadDay(page);
  const camera = withCameraExif(await cameraJpeg(page, 4032, 3024));
  expect(hasExif(camera), 'Testfoto hat EXIF').toBe(true);
  const bigScan = pngBytes(3200, 3600, { stored: true });
  expect(bigScan.length, 'Scan über 20 MB, unter 50 MB').toBeGreaterThan(MAX_BYTES);
  expect(bigScan.length).toBeLessThan(MAX_PHOTO_BYTES);
  const uploads = [
    { file: { name: 'Arbeitsblatt-1.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Arbeitsblatt 1: Webserver einrichten') }, stored: 'Arbeitsblatt-1.pdf', kind: 'PDF', mime: 'application/pdf' },
    { file: { name: 'Übung DNS – Teil 2.docx', mimeType: DOCX_MIME, buffer: docxBytes('Übung DNS: Zonen und Einträge') }, stored: 'Übung DNS – Teil 2.docx', kind: 'DOCX', mime: DOCX_MIME },
    // Querformat 4032 × 3024 mit EXIF-Ausrichtung 6: eigentlich Hochformat → 1932 × 2576
    { file: { name: 'IMG_2041.jpeg', mimeType: 'image/jpeg', buffer: camera }, stored: 'IMG_2041.jpg', kind: 'Photo', mime: 'image/jpeg', edge: { width: 1932, height: MAX_EDGE } },
    // Unkomprimiertes PNG im Hochformat 3200 × 3600 mit Transparenz, über 20 MB (Fotos dürfen vor dem
    // Verkleinern bis 50 MB gross sein) → 2290 × 2576, durchsichtige Stellen weiss
    { file: { name: 'Tafelbild.png', mimeType: 'image/png', buffer: bigScan }, stored: 'Tafelbild.jpg', kind: 'Photo', mime: 'image/jpeg', edge: { width: 2290, height: MAX_EDGE } },
    { file: { name: 'Notizen.txt', mimeType: 'text/plain', buffer: Buffer.from('Notizen zu M901\nÄnderungen am DHCP-Server prüfen.\n', 'utf8') }, stored: 'Notizen.txt', kind: 'Plain text', mime: 'text/plain; charset=utf-8' },
  ];
  for (const [i, upload] of uploads.entries()) {
    await chooseAndUpload(page, upload.file, upload.stored);
    await expect(listHeading(page)).toHaveText(`Your sheets (${i + 1})`);
  }
  await expect(main.getByText(EMPTY_LIST)).toHaveCount(0);

  // Neueste zuerst, jede mit Art, Grösse, Tag und dem ehrlichen Stand
  const newestFirst = uploads.map((upload) => upload.stored).reverse();
  const { sheets: stored, version } = await listWithVersion(page.request);
  expect(stored.map((sheet) => sheet.name), 'Server: neueste zuerst').toEqual(newestFirst);
  expect(stored.every((sheet) => sheet.version === version), 'alle zur aktuellen Modulversion').toBe(true);
  const checkList = async () => {
    await expect(main.locator('.sheet-name')).toHaveText(newestFirst);
    for (const upload of uploads) {
      const item = sheetItem(page, upload.stored);
      const size = stored.find((sheet) => sheet.name === upload.stored)?.size ?? -1;
      if (!upload.edge) expect(size, `${upload.stored}: gespeicherte Grösse`).toBe(upload.file.buffer.length);
      await expect(item.locator('.sheet-meta')).toHaveText(`${upload.kind} · ${shownSize(size)} · uploaded ${today}`);
      await expect(item.locator('.sheet-state')).toHaveText(RECEIVED);
    }
  };
  await checkList();
  await page.reload();
  await expect(listHeading(page)).toHaveText(`Your sheets (${uploads.length})`);
  await checkList();

  for (const upload of uploads) {
    const item = sheetItem(page, upload.stored);
    const link = item.getByRole('link', { name: `Download ${upload.stored}`, exact: true });
    await expect(link).toHaveAttribute('download', '');
    const href = await link.getAttribute('href');
    expect(href, `${upload.stored}: Download-Pfad`).toMatch(/^\/api\/sheets\/[A-Za-z0-9_-]{22}\/file$/);
    const downloadPromise = page.waitForEvent('download');
    await link.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename(), `${upload.stored}: Dateiname`).toBe(upload.stored);
    const bytes = fs.readFileSync(await download.path());
    const res = await page.request.get(`${STUDYMATE_TEST_URL}${href}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-disposition'], `${upload.stored}: als Anhang`).toMatch(/^attachment;/);
    expect(res.headers()['content-type']).toBe(upload.mime);
    expect(res.headers()['content-security-policy']).toContain('sandbox');
    expect((await res.body()).equals(bytes), `${upload.stored}: Download und API gleich`).toBe(true);
    if (!upload.edge) {
      expect(bytes.equals(upload.file.buffer), `${upload.stored}: dieselben Bytes wie hochgeladen`).toBe(true);
      continue;
    }
    expect(jpegSize(bytes), `${upload.stored}: JPEG mit höchstens ${MAX_EDGE} px, Ausrichtung angewendet`).toEqual(upload.edge);
    expect(hasExif(bytes), `${upload.stored}: ohne EXIF/GPS`).toBe(false);
  }

  // Transparenz wird weiss, nicht schwarz (Pixel oben links im gespeicherten JPEG)
  const pngSheet = stored.find((sheet) => sheet.name === 'Tafelbild.jpg');
  const corner = await page.evaluate(async (url) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Kein Canvas');
    context.drawImage(bitmap, 0, 0);
    return [...context.getImageData(20, 20, 1, 1).data.slice(0, 3)];
  }, `/api/sheets/${pngSheet?.id}/file`);
  expect(Math.min(...corner), 'durchsichtige Stelle ist weiss').toBeGreaterThan(235);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Ablehnungen mit klarer Meldung: Typ, Grösse (20 MB, Fotos 50 MB), leer und unlesbares Foto im Browser (ohne Anfrage), falscher Inhalt und Duplikat vom Server', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const posts = uploadRequests(page);
  /** @type {number[]} */
  const rejected = [];
  page.on('response', (response) => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/sheets' && response.status() !== 201) rejected.push(response.status());
  });
  await signInAs(page.request, schoolEmail(testInfo, 'bruno'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  const input = fileInput(page);
  const alert = alertRegion(page);
  const status = statusRegion(page);

  /**
   * @param {FilePayload | string} file
   * @param {string} message
   */
  const expectRejected = async (file, message) => {
    await input.setInputFiles(file);
    await expect(alert).toHaveText(message);
    await expect(status).toHaveText('');
    await expect(progressBox(page)).toBeHidden();
    await expect(input).toBeEnabled();
  };

  // Im Browser abgelehnt, bevor etwas gesendet wird
  await expectRejected({ name: 'setup.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ\x90\x00 kein Arbeitsblatt', 'latin1') },
    `setup.exe is not a supported file type. ${TYPE_HINT}`);
  const tooLarge = testInfo.outputPath('Skript-komplett.pdf');
  const justOver = testInfo.outputPath('Skript-knapp.pdf');
  const atLimit = testInfo.outputPath('Skript-Grenze.pdf');
  const hugePhoto = testInfo.outputPath('Riesenscan.png');
  /**
   * @param {string} file
   * @param {number} size
   * @param {string} fill
   */
  const writePdfLike = (file, size, fill) => {
    const buffer = Buffer.alloc(size, fill);
    buffer.write('%PDF-1.4\n', 0, 'latin1');
    fs.writeFileSync(file, buffer);
  };
  writePdfLike(tooLarge, 21 * 1024 * 1024, 'a');
  writePdfLike(justOver, MAX_BYTES + 1, 'b');
  writePdfLike(atLimit, MAX_BYTES, 'c');
  fs.writeFileSync(hugePhoto, Buffer.alloc(MAX_PHOTO_BYTES + 1, 'd'));
  try {
    await expectRejected(tooLarge, 'Skript-komplett.pdf is too large (21 MB). The limit is 20 MB.');
    // Ein Byte zu viel: aufgerundet, damit es nicht wie «20 MB» aussieht
    await expectRejected(justOver, 'Skript-knapp.pdf is too large (20.1 MB). The limit is 20 MB.');
    // Fotos verkleinert der Browser vorher, deshalb dürfen sie grösser sein, aber nicht über 50 MB
    await expectRejected(hugePhoto, 'Riesenscan.png is too large (50.1 MB). Photos can be up to 50 MB.');
    await expectRejected({ name: 'Leer.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }, 'Leer.txt is empty, so there is nothing to upload.');
    // Foto, das der Browser nicht öffnen kann (HEIC ausserhalb von Safari, kaputtes JPEG)
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'), Buffer.alloc(200, 7)]);
    await expectRejected({ name: 'IMG_0007.HEIC', mimeType: 'image/heic', buffer: heic },
      "IMG_0007.HEIC can't be opened in this browser. Save the photo as JPEG or take a screenshot of it, and try again.");
    await expectRejected({ name: 'Kaputt.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('kein Bild, nur Text', 'utf8') },
      "Kaputt.jpg can't be opened in this browser. Save the photo as JPEG or take a screenshot of it, and try again.");
    expect(posts, 'keine Anfrage für Ablehnungen im Browser').toEqual([]);

    // Der Server erkennt den Inhalt: Endung stimmt, Inhalt nicht (415), die Meldung nennt die Art
    await expectRejected({ name: 'Zusammenfassung.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Nur Text, kein PDF.\n', 'utf8') },
      mismatchText('Zusammenfassung.pdf', 'PDF'));
    // Ein ZIP ohne word/document.xml (z. B. eine Tabelle) ist kein DOCX
    const xlsxLike = zipBytes([
      { name: '[Content_Types].xml', data: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
      { name: 'xl/workbook.xml', data: `${XML_HEAD}<workbook/>` },
    ]);
    await expectRejected({ name: 'Tabelle.docx', mimeType: DOCX_MIME, buffer: xlsxLike }, mismatchText('Tabelle.docx', 'DOCX'));
    // Text in Latin-1 (alter Windows-Editor) ist kein UTF-8
    await expectRejected({ name: 'Notizen.txt', mimeType: 'text/plain', buffer: Buffer.from('Notizen zur Prüfung\n', 'latin1') }, mismatchText('Notizen.txt', 'text'));
    expect(posts, 'drei Uploads bis zum Server').toHaveLength(3);
    expect(rejected, 'Server lehnt mit 415 ab').toEqual([415, 415, 415]);
    await expect(listHeading(page)).toHaveText('Your sheets (0)');
    expect(await listViaApi(page.request), 'nichts gespeichert').toEqual([]);

    // Nach einer Ablehnung klappt der nächste Upload, die Meldung verschwindet
    const sheet = pdfBytes('Blatt zum Doppeln');
    await chooseAndUpload(page, { name: 'Blatt.pdf', mimeType: 'application/pdf', buffer: sheet }, 'Blatt.pdf');
    await expect(listHeading(page)).toHaveText('Your sheets (1)');
    // Dieselbe Datei unter anderem Namen: Duplikat (409) mit dem Namen der ersten
    await expectRejected({ name: 'Blatt (1).pdf', mimeType: 'application/pdf', buffer: sheet }, "You've already uploaded this file as Blatt.pdf.");
    expect(rejected.at(-1), 'Duplikat: 409').toBe(409);
    await expect(listHeading(page)).toHaveText('Your sheets (1)');
    await expect(page.getByRole('main').locator('.sheet-name')).toHaveText(['Blatt.pdf']);

    // Genau 20 MB gehen noch
    await chooseAndUpload(page, atLimit, 'Skript-Grenze.pdf');
    await expect(sheetItem(page, 'Skript-Grenze.pdf').locator('.sheet-meta')).toHaveText(/^PDF · 20 MB · uploaded /);
    // Text, der mit «MZ» oder «PK» beginnt, ist trotzdem Text
    await chooseAndUpload(page, { name: 'MZ-Notizen.txt', mimeType: 'text/plain', buffer: Buffer.from('MZ steht hier für Mehrzweckzimmer.\n', 'utf8') }, 'MZ-Notizen.txt');
    await chooseAndUpload(page, { name: 'PK-Liste.txt', mimeType: 'text/plain', buffer: Buffer.from('PK: Projektkosten im Überblick\n', 'utf8') }, 'PK-Liste.txt');
    expect((await listViaApi(page.request)).map((entry) => entry.name))
      .toEqual(['PK-Liste.txt', 'MZ-Notizen.txt', 'Skript-Grenze.pdf', 'Blatt.pdf']);
  } finally {
    for (const file of [tooLarge, justOver, atLimit, hugePhoto]) fs.rmSync(file, { force: true });
  }
  expect(errors.filter((error) => !EXPECTED_REJECTION.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Hineinziehen: eine Datei wird hochgeladen, zwei auf einmal und falscher Typ werden abgelehnt, daneben öffnet der Browser nichts', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const posts = uploadRequests(page);
  await signInAs(page.request, schoolEmail(testInfo, 'carla'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');

  const one = await dropFiles(page, '.drop-zone', [{ name: 'Abgelegt.txt', type: 'text/plain', text: 'Hineingezogene Notizen\n' }]);
  expect(one, 'Fläche hervorgehoben, Ablegen übernommen').toEqual({ hotWhileOver: true, dropHandled: true });
  await expect(statusRegion(page)).toHaveText('Abgelegt.txt is uploaded.');
  await expect(page.locator('.drop-zone')).not.toHaveClass(/is-hot/);
  await expect(listHeading(page)).toHaveText('Your sheets (1)');

  await dropFiles(page, '.drop-zone', [
    { name: 'Eins.txt', type: 'text/plain', text: 'eins' },
    { name: 'Zwei.txt', type: 'text/plain', text: 'zwei' },
  ]);
  await expect(alertRegion(page)).toHaveText('Drop one worksheet at a time.');
  // Beim Hineinziehen gilt das accept-Attribut nicht: Die Seite prüft selbst
  await dropFiles(page, '.drop-zone', [{ name: 'Tool.exe', type: 'application/octet-stream', text: 'MZ' }]);
  await expect(alertRegion(page)).toHaveText(`Tool.exe is not a supported file type. ${TYPE_HINT}`);
  // Knapp daneben (auf die Überschrift): kein Upload, der Browser öffnet die Datei nicht
  const beside = await dropFiles(page, 'h1', [{ name: 'Daneben.txt', type: 'text/plain', text: 'daneben' }]);
  expect(beside.dropHandled, 'Standard (Datei öffnen) verhindert').toBe(true);
  await expect(page).toHaveURL(FILES_901);
  expect(posts, 'nur der eine gültige Upload ging hinaus').toHaveLength(1);
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Löschen mit Bestätigung: «Cancel» lässt das Blatt stehen, «Delete sheet» entfernt Eintrag und Datei, Fokus auf der Listenüberschrift', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'dora'));
  const first = await uploadViaApi(page.request, 'Blatt-A.pdf', pdfBytes('Blatt A'));
  await uploadViaApi(page.request, 'Blatt-B.txt', Buffer.from('Blatt B\n'));
  const third = await uploadViaApi(page.request, 'Blatt-C.txt', Buffer.from('Blatt C\n'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (3)');

  const item = sheetItem(page, 'Blatt-A.pdf');
  const deleteButton = item.getByRole('button', { name: 'Delete Blatt-A.pdf', exact: true });
  const confirmText = item.locator('.sheet-confirm-text');
  await deleteButton.click();
  await expect(confirmText).toBeVisible();
  await expect(confirmText).toHaveText('Delete Blatt-A.pdf? The file is removed from StudyMate.');
  await expect(confirmText).toBeFocused();
  await expect(deleteButton).toBeHidden();
  await expect(item.getByRole('link', { name: 'Download Blatt-A.pdf', exact: true })).toBeHidden();
  await expect(item.getByRole('button', { name: 'Delete sheet' })).toBeVisible();

  // Abbrechen: alles bleibt, der Fokus kehrt zu «Delete» zurück
  await item.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(confirmText).toBeHidden();
  await expect(deleteButton).toBeVisible();
  await expect(deleteButton).toBeFocused();
  await expect(listHeading(page)).toHaveText('Your sheets (3)');
  expect(await listViaApi(page.request)).toHaveLength(3);

  // Löschen: Eintrag und Datei weg, Meldung, Fokus auf der Überschrift
  await deleteButton.click();
  await item.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText('Blatt-A.pdf is deleted.');
  await expect(listHeading(page)).toHaveText('Your sheets (2)');
  await expect(listHeading(page)).toBeFocused();
  await expect(item).toHaveCount(0);
  expect((await listViaApi(page.request)).map((sheet) => sheet.name)).toEqual(['Blatt-C.txt', 'Blatt-B.txt']);
  expect((await page.request.get(fileUrl(first.id))).status(), 'Datei des gelöschten Blatts').toBe(404);

  // In einem anderen Tab schon gelöscht: Das Ziel ist erreicht, kein Fehler
  const gone = await page.request.delete(`${STUDYMATE_TEST_URL}/api/sheets/${third.id}`, { headers: { Origin: STUDYMATE_TEST_URL } });
  expect(gone.status()).toBe(200);
  const stale = sheetItem(page, 'Blatt-C.txt');
  await stale.getByRole('button', { name: 'Delete Blatt-C.txt', exact: true }).click();
  await stale.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText('Blatt-C.txt is deleted.');
  await expect(alertRegion(page)).toHaveText('');
  await expect(listHeading(page)).toHaveText('Your sheets (1)');

  // Das letzte Blatt: leere Liste
  const last = sheetItem(page, 'Blatt-B.txt');
  await last.getByRole('button', { name: 'Delete Blatt-B.txt', exact: true }).click();
  await last.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await expect(listHeading(page)).toBeFocused();
  await expect(page.getByRole('main').getByText(EMPTY_LIST, { exact: true })).toBeVisible();
  await page.reload();
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  expect(await listViaApi(page.request)).toEqual([]);
  // Die gewollte 404 beim schon gelöschten Blatt meldet Chromium als Ladefehler; nur die ist erlaubt
  const staleDelete = `Failed to load resource: the server responded with a status of 404 (Not Found) (${STUDYMATE_TEST_URL}/api/sheets/${third.id})`;
  expect(errors.filter((error) => error !== staleDelete), 'Konsolenfehler').toEqual([]);
});

test.describe('Nur Tastatur', () => {
  test('Datei mit Tab, Enter und Leertaste wählen und hochladen, mit «Cancel» und «Delete sheet» löschen', async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    await signInAs(page.request, schoolEmail(testInfo, 'emil'));
    await page.goto(FILES_901);
    await expect(listHeading(page)).toHaveText('Your sheets (0)');
    const input = fileInput(page);

    // Tab bis zur Ablagefläche: Der Rahmen erscheint auf der ganzen Fläche
    await tabTo(page, input);
    expect(await dropZoneRing(page), 'Fokusrahmen auf der Ablagefläche').toEqual({ style: 'solid', width: 3 });

    // Enter öffnet die Dateiauswahl
    let chooserPromise = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    let chooser = await chooserPromise;
    expect(chooser.isMultiple()).toBe(false);
    await chooser.setFiles({ name: 'Tastatur-1.txt', mimeType: 'text/plain', buffer: Buffer.from('erste Datei\n') });
    await expect(statusRegion(page)).toHaveText('Tastatur-1.txt is uploaded.');
    // Der Fokus bleibt bei der Auswahl, damit gleich die nächste folgen kann
    await expect(input).toBeFocused();

    // Leertaste ebenso
    chooserPromise = page.waitForEvent('filechooser');
    await page.keyboard.press('Space');
    chooser = await chooserPromise;
    await chooser.setFiles({ name: 'Tastatur-2.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Tastatur 2') });
    await expect(statusRegion(page)).toHaveText('Tastatur-2.pdf is uploaded.');
    await expect(input).toBeFocused();
    await expect(listHeading(page)).toHaveText('Your sheets (2)');

    // Löschen öffnen und mit «Cancel» (Leertaste) schliessen
    const item = sheetItem(page, 'Tastatur-1.txt');
    const deleteButton = item.getByRole('button', { name: 'Delete Tastatur-1.txt', exact: true });
    await tabTo(page, deleteButton);
    expect(await focusRingVisible(page), 'Fokus auf «Delete» sichtbar').toBe(true);
    await page.keyboard.press('Enter');
    await expect(item.locator('.sheet-confirm-text')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(item.getByRole('button', { name: 'Delete sheet' })).toBeFocused();
    expect(await focusRingVisible(page), 'Fokus auf «Delete sheet» sichtbar').toBe(true);
    await page.keyboard.press('Tab');
    await expect(item.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    expect(await focusRingVisible(page), 'Fokus auf «Cancel» sichtbar').toBe(true);
    await page.keyboard.press('Space');
    await expect(item.locator('.sheet-confirm')).toBeHidden();
    await expect(deleteButton).toBeFocused();

    // Und wirklich löschen
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(item.getByRole('button', { name: 'Delete sheet' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(statusRegion(page)).toHaveText('Tastatur-1.txt is deleted.');
    await expect(listHeading(page)).toHaveText('Your sheets (1)');
    await expect(listHeading(page)).toBeFocused();
    // Von der Überschrift geht es mit Tab zum nächsten Blatt weiter
    await page.keyboard.press('Tab');
    await expect(sheetItem(page, 'Tastatur-2.pdf').getByRole('link', { name: 'Download Tastatur-2.pdf', exact: true })).toBeFocused();
    expect(await listViaApi(page.request)).toHaveLength(1);
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
});

test('Upload abbrechen: «Cancel upload» während der Anfrage, «Upload cancelled.», nichts in der Liste', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'fritz'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');

  // Die Anfrage festhalten, bis abgebrochen ist
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let reached = 0;
  await page.route((url) => url.pathname === '/api/sheets', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    reached++;
    await held;
    await route.abort().catch(() => {});
  });
  const big = Buffer.alloc(2 * 1024 * 1024, 'x');
  big.write('%PDF-1.4\n', 0, 'latin1');
  await fileInput(page).setInputFiles({ name: 'Langsam.pdf', mimeType: 'application/pdf', buffer: big });
  const box = progressBox(page);
  await expect(box).toBeVisible();
  await expect(box.locator('.upload-name')).toHaveText('Uploading Langsam.pdf…');
  await expect(statusRegion(page)).toHaveText('Uploading Langsam.pdf…');
  await expect(fileInput(page)).toBeDisabled();
  await expect.poll(() => reached, 'Anfrage unterwegs').toBe(1);
  await box.getByRole('button', { name: 'Cancel upload' }).click();
  await expect(statusRegion(page)).toHaveText('Upload cancelled.');
  await expect(alertRegion(page)).toHaveText('');
  await expect(box).toBeHidden();
  await expect(fileInput(page)).toBeEnabled();
  await expect(fileInput(page)).toBeFocused();
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  release();
  await page.unrouteAll({ behavior: 'wait' });

  await page.reload();
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  expect(await listViaApi(page.request)).toEqual([]);
  // Danach geht derselbe Upload normal
  await chooseAndUpload(page, { name: 'Langsam.pdf', mimeType: 'application/pdf', buffer: big }, 'Langsam.pdf');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Upload abbrechen, während ein Foto noch vorbereitet wird: «Upload cancelled.», keine Anfrage', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const posts = uploadRequests(page);
  // Das Umwandeln des Fotos festhalten (nur im Test), damit «Cancel upload» sicher in diese Phase fällt
  await page.addInitScript(() => {
    /** @type {any} */
    const w = window;
    const original = w.createImageBitmap.bind(w);
    w.heldBitmaps = new Promise((resolve) => {
      w.releaseBitmaps = resolve;
    });
    w.createImageBitmap = async (/** @type {any[]} */ ...args) => {
      await w.heldBitmaps;
      return original(...args);
    };
  });
  await signInAs(page.request, schoolEmail(testInfo, 'greta'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await fileInput(page).setInputFiles({ name: 'Tafel.png', mimeType: 'image/png', buffer: pngBytes(400, 600) });
  const box = progressBox(page);
  await expect(box.locator('.upload-name')).toHaveText('Preparing Tafel.png…');
  await box.getByRole('button', { name: 'Cancel upload' }).click();
  await page.evaluate(() => /** @type {any} */ (window).releaseBitmaps());
  await expect(box).toBeHidden();
  await expect(fileInput(page)).toBeEnabled();
  await expect(statusRegion(page),'Abbruch wird bestätigt (nicht «Preparing …» stehen lassen)').toHaveText('Upload cancelled.');
  expect(posts, 'nach dem Abbruch nichts gesendet').toEqual([]);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Nach dem Senden: «Checking …» ohne «Cancel upload»; lag der Fokus auf «Cancel upload», geht er auf «Checking …», danach zur Dateiauswahl', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'hanna'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  // Langsam senden (256 KB/s) und die Antwort des Servers festhalten (nur Chromium, über CDP)
  const cdp = await page.context().newCDPSession(page);
  /** @type {string[]} */
  const paused = [];
  cdp.on('Fetch.requestPaused', (event) => {
    paused.push(event.requestId);
  });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 256 * 1024 });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/sheets?module=*', requestStage: 'Response' }] });

  const big = Buffer.alloc(1024 * 1024, 'k');
  big.write('%PDF-1.4\n', 0, 'latin1');
  await fileInput(page).setInputFiles({ name: 'Pruefen.pdf', mimeType: 'application/pdf', buffer: big });
  const box = progressBox(page);
  const cancel = box.getByRole('button', { name: 'Cancel upload' });
  await expect(cancel).toBeVisible();
  await cancel.focus();
  await expect(box.locator('.upload-percent'), 'Fortschritt als Zahl').toHaveText(/^\d+%$/);
  // Alles gesendet, der Server prüft: Abbrechen gibt es nicht mehr
  await expect(box.locator('.upload-name')).toHaveText('Checking Pruefen.pdf…', { timeout: 20_000 });
  await expect(cancel).toBeHidden();
  await expect(box.locator('.upload-percent')).toHaveText('100%');
  await expect.poll(() => paused.length, 'Antwort festgehalten').toBe(1);
  await page.screenshot({ path: screenshotPath('sheets', `${testInfo.project.name}-checking.png`), fullPage: true });
  const focusedWhileChecking = await page.evaluate(() => {
    const el = document.activeElement;
    return el ? `${el.tagName.toLowerCase()}${el.className ? `.${el.className.split(' ').join('.')}` : ''}${el instanceof HTMLInputElement && el.disabled ? ' (disabled)' : ''}` : 'null';
  });
  // Die Dateiauswahl ist während der Prüfung gesperrt: Der Fokus steht auf dem Text des Fortschritts
  // (nicht auf body), die Live-Region sagt «Checking …» an
  await expect(box.locator('.upload-name'), `Fokus auf «Checking …» (fokussiert: ${focusedWhileChecking})`).toBeFocused();
  await expect(statusRegion(page)).toHaveText('Checking Pruefen.pdf…');

  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  for (const requestId of paused) await cdp.send('Fetch.continueResponse', { requestId });
  await cdp.send('Fetch.disable');
  await expect(statusRegion(page)).toHaveText('Pruefen.pdf is uploaded.');
  await expect(box).toBeHidden();
  await expect(fileInput(page)).toBeFocused();
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Offene Lösch-Bestätigung bleibt offen, wenn währenddessen ein Upload fertig wird; der Fokus bleibt auf demselben Knopf', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'ida'));
  await uploadViaApi(page.request, 'Alt.pdf', pdfBytes('Alt'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (1)');

  // Upload festhalten, bis die Bestätigung offen ist
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let reached = 0;
  await page.route((url) => url.pathname === '/api/sheets', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    reached++;
    await held;
    await route.continue();
  });
  await fileInput(page).setInputFiles({ name: 'Neu.txt', mimeType: 'text/plain', buffer: Buffer.from('neu\n') });
  await expect(progressBox(page)).toBeVisible();
  await expect.poll(() => reached).toBe(1);

  const item = sheetItem(page, 'Alt.pdf');
  await item.getByRole('button', { name: 'Delete Alt.pdf', exact: true }).click();
  await expect(item.locator('.sheet-confirm-text')).toBeFocused();
  await page.keyboard.press('Tab');
  const confirmButton = item.getByRole('button', { name: 'Delete sheet' });
  await expect(confirmButton).toBeFocused();

  release();
  await expect(statusRegion(page)).toHaveText('Neu.txt is uploaded.');
  await expect(listHeading(page)).toHaveText('Your sheets (2)');
  await expect(item.locator('.sheet-confirm')).toBeVisible();
  await expect(item.getByRole('button', { name: 'Delete Alt.pdf', exact: true })).toBeHidden();
  await expect(confirmButton).toBeFocused();
  await expect(sheetItem(page, 'Neu.txt').locator('.sheet-confirm')).toBeHidden();
  await page.unrouteAll({ behavior: 'wait' });

  await page.keyboard.press('Enter');
  await expect(statusRegion(page)).toHaveText('Alt.pdf is deleted.');
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  await expect(listHeading(page)).toBeFocused();
  expect((await listViaApi(page.request)).map((sheet) => sheet.name)).toEqual(['Neu.txt']);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Blätter einer früheren Modulversion stehen mit Hinweis in der Liste und lassen sich herunterladen und löschen', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'jan'));
  const old = await uploadViaApi(page.request, 'Alte-Fassung.pdf', pdfBytes('Alte Fassung'));
  await uploadViaApi(page.request, 'Neue-Fassung.pdf', pdfBytes('Neue Fassung'));
  const { version } = await listWithVersion(page.request);
  expect(version, 'aktuelle Version von M901 (Testdaten)').toBe(2);
  // Das erste Blatt gehört zur Fassung davor (wie nach einem Import einer neuen Modulversion)
  const db = new DatabaseSync(DB_FILE);
  try {
    db.prepare('UPDATE sheet SET module_version = ? WHERE id = ?').run(version - 1, old.id);
  } finally {
    db.close();
  }
  const { sheets } = await listWithVersion(page.request);
  expect(sheets.map((sheet) => [sheet.name, sheet.version])).toEqual([['Neue-Fassung.pdf', 2], ['Alte-Fassung.pdf', 1]]);

  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (2)');
  const today = await uploadDay(page);
  const oldItem = sheetItem(page, 'Alte-Fassung.pdf');
  await expect(oldItem.locator('.sheet-meta')).toHaveText(`PDF · 1 KB · uploaded ${today} · for an earlier version of M901`);
  await expect(sheetItem(page, 'Neue-Fassung.pdf').locator('.sheet-meta')).toHaveText(`PDF · 1 KB · uploaded ${today}`);
  expect((await page.request.get(fileUrl(old.id))).status(), 'Download der älteren Fassung').toBe(200);

  await oldItem.getByRole('button', { name: 'Delete Alte-Fassung.pdf', exact: true }).click();
  await oldItem.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText('Alte-Fassung.pdf is deleted.');
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  expect((await listViaApi(page.request)).map((sheet) => sheet.name)).toEqual(['Neue-Fassung.pdf']);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Erkennt der Browser die Art nur am MIME-Typ, bekommt der Name die passende Endung', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'kim'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await chooseAndUpload(page, { name: 'scan', mimeType: 'application/pdf', buffer: pdfBytes('Ohne Endung') }, 'scan.pdf');
  await chooseAndUpload(page, { name: 'notes.log', mimeType: 'text/plain', buffer: Buffer.from('Protokoll der Übung\n', 'utf8') }, 'notes.log.txt');
  await chooseAndUpload(page, { name: 'Bericht', mimeType: DOCX_MIME, buffer: docxBytes('Bericht') }, 'Bericht.docx');
  const sheets = await listViaApi(page.request);
  expect(sheets.map((sheet) => [sheet.name, sheet.kind])).toEqual([['Bericht.docx', 'docx'], ['notes.log.txt', 'text'], ['scan.pdf', 'pdf']]);
  await expect(page.getByRole('main').locator('.sheet-name')).toHaveText(['Bericht.docx', 'notes.log.txt', 'scan.pdf']);
  await expect(sheetItem(page, 'notes.log.txt').locator('.sheet-meta')).toHaveText(/^Plain text · 1 KB · uploaded /);
  // Ohne Endung und ohne bekannten MIME-Typ: kein Arbeitsblatt
  await fileInput(page).setInputFiles({ name: 'README', mimeType: 'application/octet-stream', buffer: Buffer.from('Liesmich\n') });
  await expect(alertRegion(page)).toHaveText(`README is not a supported file type. ${TYPE_HINT}`);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Foto nur an der Endung erkannt (ohne MIME-Typ, z. B. HEIC unter Windows), über 50 MB: Meldung nennt die Grenze für Fotos', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const posts = uploadRequests(page);
  await signInAs(page.request, schoolEmail(testInfo, 'lars'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  // Im Browser erzeugt: 50 MB + 1 Byte, Typ leer (so liefern manche Systeme HEIC- und WebP-Dateien)
  await page.evaluate((size) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(size)], 'IMG_0042.HEIC', { type: '' }));
    const zone = document.querySelector('.drop-zone');
    if (!zone) throw new Error('Ablagefläche fehlt');
    for (const type of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, MAX_PHOTO_BYTES + 1);
  await expect(alertRegion(page)).toHaveText(/^IMG_0042\.HEIC is too large \(50\.1 MB\)\./);
  await page.screenshot({ path: screenshotPath('sheets', `${testInfo.project.name}-photo-limit-message.png`), fullPage: true });
  await expect(alertRegion(page)).toHaveText('IMG_0042.HEIC is too large (50.1 MB). Photos can be up to 50 MB.');
  expect(posts).toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Läuft schon ein Upload (z. B. in einem anderen Tab), sagt die Seite das; danach geht es wieder', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'lea'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');

  // «Anderer Tab»: ein Upload mit derselben Session, der erst einen Teil gesendet hat
  const cookie = (await page.context().cookies(STUDYMATE_TEST_URL)).map((entry) => `${entry.name}=${entry.value}`).join('; ');
  const other = http.request(`${STUDYMATE_TEST_URL}/api/sheets?module=901`, {
    method: 'POST',
    headers: {
      Origin: STUDYMATE_TEST_URL, Cookie: cookie, 'Content-Type': 'application/octet-stream',
      'X-Sheet-Name': 'Anderer-Tab.pdf', 'Content-Length': String(1024 * 1024),
    },
  });
  other.on('error', () => {});
  other.write(Buffer.from('%PDF-1.4\n', 'latin1'));
  // Ein Byte, das kein Text ist: 409, solange der andere Upload läuft, sonst 415 (nichts gespeichert)
  const probe = async () => (await page.request.post(`${STUDYMATE_TEST_URL}/api/sheets?module=901`, {
    headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': 'probe.txt' },
    data: Buffer.from([0]),
  })).status();
  try {
    await expect.poll(probe, 'anderer Upload läuft').toBe(409);
    const file = { name: 'Zweiter-Tab.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Zweiter Tab') };
    await fileInput(page).setInputFiles(file);
    await expect(alertRegion(page)).toHaveText(UPLOAD_RUNNING);
    await expect(statusRegion(page)).toHaveText('');
    await expect(listHeading(page)).toHaveText('Your sheets (0)');
    other.destroy();
    await expect.poll(probe, 'anderer Upload beendet').toBe(415);
    await chooseAndUpload(page, file, 'Zweiter-Tab.pdf');
  } finally {
    other.destroy();
  }
  expect((await listViaApi(page.request)).map((sheet) => sheet.name)).toEqual(['Zweiter-Tab.pdf']);
  expect(errors.filter((error) => !EXPECTED_REJECTION.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Sitzung abgelaufen: Auch bei einer grossen Datei kommt die echte Meldung an, nicht «didn\'t go through»', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'mia'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  // Abgemeldet (z. B. in einem anderen Tab): Der Server lehnt mit 401 ab, bevor er den Body liest
  await page.context().clearCookies();
  const big = Buffer.alloc(8 * 1024 * 1024, 's');
  big.write('%PDF-1.4\n', 0, 'latin1');
  await fileInput(page).setInputFiles({ name: 'Gross.pdf', mimeType: 'application/pdf', buffer: big });
  await expect(alertRegion(page)).toHaveText('Your session has ended. Reload the page and sign in again.', { timeout: 20_000 });
  await expect(progressBox(page)).toBeHidden();
  const unauthorized = /^Failed to load resource: the server responded with a status of 401 /;
  expect(errors.filter((error) => !unauthorized.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Speicher voll (300 MB pro Konto): klare Meldung; nach dem Löschen eines Blatts geht es wieder', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'nora'));
  try {
    // 15 × 20 MB = 300 MB, über die API (verschiedener Inhalt, also keine Duplikate)
    for (let i = 0; i < 15; i++) {
      const buffer = Buffer.alloc(MAX_BYTES, 0x61 + i);
      buffer.write('%PDF-1.4\n', 0, 'latin1');
      await uploadViaApi(page.request, `Gross-${String(i + 1).padStart(2, '0')}.pdf`, buffer);
    }
    await page.goto(FILES_901);
    await expect(listHeading(page)).toHaveText('Your sheets (15)');
    const small = { name: 'Noch-eins.txt', mimeType: 'text/plain', buffer: Buffer.from('klein\n') };
    await fileInput(page).setInputFiles(small);
    await expect(alertRegion(page)).toHaveText(SPACE_FULL);
    await expect(listHeading(page)).toHaveText('Your sheets (15)');

    const item = sheetItem(page, 'Gross-01.pdf');
    await item.getByRole('button', { name: 'Delete Gross-01.pdf', exact: true }).click();
    await item.getByRole('button', { name: 'Delete sheet' }).click();
    await expect(listHeading(page)).toHaveText('Your sheets (14)');
    await chooseAndUpload(page, small, 'Noch-eins.txt');
    await expect(listHeading(page)).toHaveText('Your sheets (15)');
  } finally {
    // Platz wieder freigeben (300 MB im Testordner)
    for (const sheet of await listViaApi(page.request)) {
      await page.request.delete(`${STUDYMATE_TEST_URL}/api/sheets/${sheet.id}`, { headers: { Origin: STUDYMATE_TEST_URL } });
    }
  }
  expect(errors.filter((error) => !EXPECTED_REJECTION.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Zweites Konto sieht keine fremden Blätter: Liste leer, fremder Download und fremdes Löschen 404; Gast 403/404, ohne Session 401', async ({ page, browser, playwright }, testInfo) => {
  const errors = collectPageErrors(page);
  const owner = await browser.newContext();
  const guest = await browser.newContext();
  const anonymous = await playwright.request.newContext();
  try {
    await signInAs(owner.request, schoolEmail(testInfo, 'erste'));
    const secret = pdfBytes('Nur fuer die erste Person');
    const sheet = await uploadViaApi(owner.request, 'Privat.pdf', secret);
    expect((await owner.request.get(fileUrl(sheet.id))).status(), 'eigene Datei').toBe(200);
    // Blätter gehören zu einem Modul: In 904 ist die Liste leer
    expect(await listViaApi(owner.request, '904')).toEqual([]);

    await signInAs(page.request, schoolEmail(testInfo, 'zweite'));
    await page.goto(FILES_901);
    await expect(listHeading(page)).toHaveText('Your sheets (0)');
    await expect(page.getByRole('main').getByText(EMPTY_LIST, { exact: true })).toBeVisible();
    await expect(page.getByText('Privat.pdf')).toHaveCount(0);
    expect(await listViaApi(page.request)).toEqual([]);

    // Fremde Datei: sieht aus wie eine unbekannte (404), auch für HEAD und Löschen
    const foreign = await page.request.get(fileUrl(sheet.id));
    expect(foreign.status(), 'fremder Download').toBe(404);
    expect(await foreign.json()).toEqual({ error: 'sheet_not_found' });
    expect((await page.request.head(fileUrl(sheet.id))).status(), 'fremder HEAD').toBe(404);
    const foreignDelete = await page.request.delete(`${STUDYMATE_TEST_URL}/api/sheets/${sheet.id}`, { headers: { Origin: STUDYMATE_TEST_URL } });
    expect(foreignDelete.status(), 'fremdes Löschen').toBe(404);
    expect((await owner.request.get(fileUrl(sheet.id))).status(), 'Datei der ersten Person bleibt').toBe(200);
    expect((await listViaApi(owner.request)).map((entry) => entry.name)).toEqual(['Privat.pdf']);

    // Dieselbe Datei ist für die zweite Person kein Duplikat
    await chooseAndUpload(page, { name: 'Auch-meins.pdf', mimeType: 'application/pdf', buffer: secret }, 'Auch-meins.pdf');
    expect((await listViaApi(owner.request)).map((entry) => entry.name), 'erste Person sieht das neue Blatt nicht').toEqual(['Privat.pdf']);

    // Gast: kein Upload (403), fremde und eigene Dateien gibt es nicht (404)
    await becomeGuest(guest.request);
    const guestUpload = await guest.request.post(`${STUDYMATE_TEST_URL}/api/sheets?module=901`, {
      headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': 'Gast.pdf' },
      data: pdfBytes('Gast'),
    });
    expect(guestUpload.status(), 'Gast lädt nichts hoch').toBe(403);
    expect(await guestUpload.json()).toEqual({ error: 'account_required' });
    expect((await guest.request.get(fileUrl(sheet.id))).status(), 'Gast: fremde Datei').toBe(404);

    // Ohne Session: 401
    expect((await anonymous.get(fileUrl(sheet.id))).status(), 'ohne Session: Download').toBe(401);
    expect((await anonymous.get(`${STUDYMATE_TEST_URL}/api/sheets?module=901`)).status(), 'ohne Session: Liste').toBe(401);
  } finally {
    await owner.close();
    await guest.close();
    await anonymous.dispose();
  }
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Dateiname wird als Text gezeigt, nie als HTML', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  /** @type {string[]} */
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await signInAs(page.request, schoolEmail(testInfo, 'hugo'));
  // Ohne «/»: Der Server nimmt nur den Teil nach dem letzten Pfadtrenner
  const name = '<img src=x onerror=alert(1)><b>fett<b> & co.txt';
  await uploadViaApi(page.request, name, Buffer.from('harmlos\n'));
  await page.goto(FILES_901);
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  await expect(page.locator('.sheet-name')).toHaveText(name);
  await expect(page.locator('.sheet-list img, .sheet-list b')).toHaveCount(0);
  await expect(sheetItem(page, name).getByRole('button', { name: `Delete ${name}`, exact: true })).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

for (const state of /** @type {const} */ (['no-session', 'guest', 'account'])) {
  test(`Dashboard «${state}»: «Scan a worksheet» führt zur Seite mit dem passenden Zustand`, async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    if (state === 'guest') await becomeGuest(page.request);
    if (state === 'account') await signInAs(page.request, schoolEmail(testInfo, 'ines'));
    await page.goto(MODULE_901);
    const main = page.getByRole('main');
    const link = main.getByRole('link', { name: 'Scan a worksheet' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/module/901/files');
    await link.click();
    await expect(page).toHaveURL(FILES_901);
    const heading = main.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText('Scan a worksheet');
    await expect(heading).toBeFocused();
    await expect(page).toHaveTitle('Worksheets M901 · StudyMate');

    if (state === 'account') {
      await expect(main.locator('.sheets-lead')).toHaveText(LEAD_ACCOUNT);
      await expect(fileInput(page)).toHaveCount(1);
      await expect(listHeading(page)).toHaveText('Your sheets (0)');
    } else {
      await expect(main.locator('.sheets-lead')).toHaveText(LEAD_NO_ACCOUNT);
      await expect(main.getByText(state === 'guest' ? GUEST_TEXT : NEEDS_ACCOUNT, { exact: true })).toBeVisible();
      await expect(fileInput(page)).toHaveCount(0);
      await expect(listHeading(page)).toHaveCount(0);
      await expect(main.getByRole('status')).toHaveText('');
      const signIn = main.getByRole('link', { name: 'Sign in with your school email' });
      await expect(signIn).toHaveAttribute('href', '/login');
      await signIn.click();
      await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login`);
      await page.goBack();
      await expect(page).toHaveURL(FILES_901);
    }
    // Zurück zum Dashboard
    await main.getByRole('link', { name: 'Back to module' }).first().click();
    await expect(page).toHaveURL(MODULE_901);
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test('Ohne Fragen (904) gibt es den Einstieg auch; nicht vorbereitete und unbekannte Module erklären sich', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/904`);
  await expect(page.getByRole('main').getByRole('link', { name: 'Scan a worksheet' })).toHaveAttribute('href', '/module/904/files');
  for (const [number, text] of [
    ['902', "M902 is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet."],
    ['903', "M903 isn't part of the GBC pilot yet."],
  ]) {
    await page.goto(`${STUDYMATE_TEST_URL}/module/${number}/files`);
    const main = page.getByRole('main');
    await expect(main.getByText(text, { exact: true })).toBeVisible();
    await expect(fileInput(page)).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Back to module' }).last()).toHaveAttribute('href', `/module/${number}`);
    await expect(page.locator('h1')).toHaveCount(1);
  }
  expect(errors, 'Konsolenfehler').toEqual([]);
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Layout und Zugänglichkeit (${scheme}): ohne Session, Gast, leere Liste, Liste, Löschen bestätigen, Hochladen, Ablehnung`, async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    const project = testInfo.project.name;
    // Alle Breiten nur in Hell (die Farben ändern keine Masse); in Dunkel die Ränder
    const widths = scheme === 'light' ? widthsFor(project) : [project === 'phone' ? 320 : 1920];
    /** @param {string} name */
    const check = async (name) => {
      await settle(page);
      // Von oben aufnehmen: Sonst steht die feste Kopfzeile im Ganzseitenbild mitten im Inhalt (der Fokus bleibt)
      await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
      await page.screenshot({ path: screenshotPath('sheets', `${project}-${scheme}-${name}.png`), fullPage: true });
      await expect(page.locator('h1'), `${name}: genau eine h1`).toHaveCount(1);
      expect(await widthsWithOverflow(page, widths), `${name}: Scrollleiste`).toEqual([]);
      expect(await smallTargets(page), `${name}: Tippziele unter 44 × 44 px`).toEqual([]);
      expect(await axeViolations(page), `${name}: axe`).toEqual([]);
      expect(await overlappingElements(page), `${name}: Überlappungen`).toEqual([]);
      expect(await unlabeledFields(page), `${name}: Felder ohne Beschriftung`).toEqual([]);
      const tab = await tabThrough(page, 40);
      expect(tab.stops, `${name}: Tab erreicht Bedienelemente`).toBeGreaterThan(1);
      expect(tab.invisible, `${name}: Fokus ohne sichtbaren Rahmen`).toEqual([]);
      expect(tab.obscured, `${name}: Fokus unter der Kopfzeile`).toEqual([]);
      // Das Dateifeld selbst ist unsichtbar: Der Fokusrahmen muss auf der Ablagefläche liegen
      if (await fileInput(page).count() === 1 && await fileInput(page).isEnabled()) {
        await tabTo(page, fileInput(page));
        expect(await dropZoneRing(page), `${name}: Fokusrahmen auf der Ablagefläche`).toEqual({ style: 'solid', width: 3 });
        const zone = await page.locator('.drop-zone').boundingBox();
        expect(Math.min(zone?.width ?? 0, zone?.height ?? 0), `${name}: Ablagefläche als Tippziel`).toBeGreaterThanOrEqual(44);
      }
    };

    await page.goto(FILES_901);
    await expect(page.getByRole('main').getByText(NEEDS_ACCOUNT, { exact: true })).toBeVisible();
    await check('no-session');

    await becomeGuest(page.request);
    await page.goto(FILES_901);
    await expect(page.getByRole('main').getByText(GUEST_TEXT, { exact: true })).toBeVisible();
    await check('guest');

    await signInAs(page.request, schoolEmail(testInfo, `layout${scheme}`));
    await page.goto(FILES_901);
    await expect(listHeading(page)).toHaveText('Your sheets (0)');
    await check('empty');

    await uploadViaApi(page.request, 'Arbeitsblatt_Netzwerkkonfiguration_mit_sehr_langem_Dateinamen_ohne_Leerzeichen_2026_final.pdf', pdfBytes('Lang'));
    await uploadViaApi(page.request, 'Übung DNS – Teil 2.docx', docxBytes('DNS'));
    await uploadViaApi(page.request, 'Notizen.txt', Buffer.from('Notizen\n'));
    await page.goto(FILES_901);
    await expect(listHeading(page)).toHaveText('Your sheets (3)');
    await check('list');

    const item = sheetItem(page, 'Übung DNS – Teil 2.docx');
    await item.getByRole('button', { name: 'Delete Übung DNS – Teil 2.docx', exact: true }).click();
    await expect(item.locator('.sheet-confirm-text')).toBeFocused();
    await check('delete-confirm');

    // Hochladen läuft (Anfrage festgehalten), dann abbrechen
    await page.reload();
    await expect(listHeading(page)).toHaveText('Your sheets (3)');
    /** @type {() => void} */
    let release = () => {};
    const held = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    await page.route((url) => url.pathname === '/api/sheets', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await held;
      await route.abort().catch(() => {});
    });
    await fileInput(page).setInputFiles({ name: 'Unterwegs.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Unterwegs') });
    await expect(progressBox(page)).toBeVisible();
    await check('uploading');
    await progressBox(page).getByRole('button', { name: 'Cancel upload' }).click();
    await expect(statusRegion(page)).toHaveText('Upload cancelled.');
    release();
    await page.unrouteAll({ behavior: 'wait' });

    await fileInput(page).setInputFiles({ name: 'setup.exe', mimeType: 'application/x-msdownload', buffer: Buffer.from('MZ') });
    await expect(alertRegion(page)).toHaveText(`setup.exe is not a supported file type. ${TYPE_HINT}`);
    await check('rejected');
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}
