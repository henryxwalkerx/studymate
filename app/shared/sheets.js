// Regeln für Arbeitsblätter, die hochgeladen werden dürfen; Browser und Server nutzen dieselben.
// Übernommen aus studymate/src/app/module/[id]/(shell)/files/_components/worksheet-file.ts.
// Der Browser prüft vorab (schnelle, klare Meldung), der Server prüft alles noch einmal und
// erkennt den Typ zusätzlich am Inhalt (server/sheets/detect.js).

/** Grösste erlaubte Datei: 20 MiB, wie im Prototyp («max. 20 MB») */
export const MAX_SHEET_BYTES = 20 * 1024 * 1024;

/** Fotos dürfen vor dem Verkleinern grösser sein; hochgeladen wird erst das JPEG (meist 1–3 MB) */
export const MAX_PHOTO_INPUT_BYTES = 50 * 1024 * 1024;

/** Fotos bringt der Browser auf höchstens so viele Pixel an der langen Seite (Grenze der Claude-API) */
export const MAX_IMAGE_EDGE = 2576;

/** Für das accept-Attribut der Dateiauswahl */
export const SHEET_ACCEPT = '.pdf,.docx,.txt,image/*';

/** Längster Dateiname, der gespeichert wird (Zeichen) */
export const MAX_NAME_LENGTH = 200;

/** @typedef {'pdf' | 'docx' | 'text' | 'image'} SheetKind */

/** @type {Record<SheetKind, string>} */
export const SHEET_KIND_LABEL = {
  pdf: 'PDF',
  docx: 'DOCX',
  text: 'Plain text',
  image: 'Photo',
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'tif', 'tiff']);

/**
 * Endung ohne Punkt, kleingeschrieben: «Blatt.PDF» → «pdf»
 * @param {string} fileName
 */
export function extensionOf(fileName) {
  const dot = fileName.lastIndexOf('.');
  return dot <= 0 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/**
 * Art der Datei nach Name und MIME-Typ. Beim Hineinziehen gilt das accept-Attribut nicht, und
 * manche Systeme liefern keinen MIME-Typ; deshalb zählt auch die Endung.
 * @param {{ name: string, type?: string }} file
 * @returns {SheetKind | null}
 */
export function sheetKind(file) {
  const type = (file.type ?? '').toLowerCase();
  const extension = extensionOf(file.name);
  if (type === 'application/pdf' || extension === 'pdf') return 'pdf';
  if (type === DOCX_MIME || extension === 'docx') return 'docx';
  if (type === 'text/plain' || extension === 'txt') return 'text';
  if (type.startsWith('image/') || IMAGE_EXTENSIONS.has(extension)) return 'image';
  return null;
}

/** Endung, die der Server für eine Art erwartet (Fotos kommen immer als JPEG) */
/** @type {Record<SheetKind, string>} */
export const SHEET_EXTENSION = { pdf: 'pdf', docx: 'docx', text: 'txt', image: 'jpg' };

/**
 * Art nach der Endung allein (Server: Der MIME-Typ des Browsers ist dort nur eine Behauptung).
 * @param {string} fileName
 * @returns {SheetKind | null}
 */
export function kindFromName(fileName) {
  return sheetKind({ name: fileName });
}

/** @typedef {'type' | 'size' | 'empty'} SheetRejection */

/**
 * Prüft Typ, Grösse und Inhalt im Browser. Der Typ kommt zuerst: Er ist der wichtigere Grund.
 * Fotos dürfen bis MAX_PHOTO_INPUT_BYTES gross sein, weil der Browser sie vor dem Hochladen
 * verkleinert; für alles andere gilt MAX_SHEET_BYTES (wie auf dem Server).
 * @param {{ name: string, type?: string, size: number }} file
 * @returns {{ ok: true, kind: SheetKind } | { ok: false, reason: SheetRejection }}
 */
export function checkSheetFile(file) {
  const kind = sheetKind(file);
  if (!kind) return { ok: false, reason: 'type' };
  if (file.size > (kind === 'image' ? MAX_PHOTO_INPUT_BYTES : MAX_SHEET_BYTES)) return { ok: false, reason: 'size' };
  if (file.size === 0) return { ok: false, reason: 'empty' };
  return { ok: true, kind };
}

/**
 * Dateiname zum Speichern und Anzeigen: ohne Pfad, ohne Steuerzeichen, höchstens
 * MAX_NAME_LENGTH Zeichen (die Endung bleibt erhalten). Leer → null.
 * @param {string} name
 * @returns {string | null}
 */
export function cleanSheetName(name) {
  // eslint-disable-next-line no-control-regex -- Steuerzeichen gehören nicht in einen Dateinamen
  const base = name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim() ?? '';
  if (base === '' || base === '.' || base === '..') return null;
  const chars = [...base];
  if (chars.length <= MAX_NAME_LENGTH) return base;
  const extension = extensionOf(base);
  const tail = extension && extension.length < 12 ? `.${extension}` : '';
  return `${chars.slice(0, MAX_NAME_LENGTH - [...tail].length).join('')}${tail}`;
}

const oneDecimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

/**
 * Dateigrösse für Menschen, z. B. «850 KB» oder «19.7 MB». Aufgerundet, damit eine Datei knapp
 * über dem Limit nicht als «20 MB» erscheint.
 * @param {number} bytes
 */
export function formatFileSize(bytes) {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1000 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${oneDecimal.format(Math.ceil((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}
