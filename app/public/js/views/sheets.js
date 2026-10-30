// Arbeitsblätter eines Moduls: hochladen (auswählen oder hineinziehen), Liste «Your sheets»,
// herunterladen und löschen. Aufbau und Texte wie im Prototyp (Screen «Scan a worksheet»), im
// Lernfluss-Look. Ehrlich zum Stand: StudyMate speichert die Blätter, liest sie aber noch nicht
// (das kommt mit Schritt 10); die Liste sagt das bei jedem Blatt.
// Nur mit Konto: Gäste laden nichts hoch (F8). Der Browser prüft Typ und Grösse vorab und bringt
// Fotos per Canvas auf JPEG (ohne EXIF/GPS); der Server prüft alles noch einmal, auch den Inhalt.
// Hochgeladen wird mit XMLHttpRequest, weil nur das einen echten Fortschritt meldet.
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import {
  MAX_PHOTO_INPUT_BYTES, MAX_SHEET_BYTES, SHEET_ACCEPT, SHEET_EXTENSION, SHEET_KIND_LABEL, checkSheetFile, formatFileSize,
  kindFromName, sheetKind,
} from '../../../shared/sheets.js';
import { html, renderHtml } from '../html.js';
import { icons } from '../icons.js';
import { ImageUnreadableError, photoAsJpeg } from '../sheet-image.js';
import { unavailableMessage } from './module.js';

export const title = 'Worksheets';

const LIMIT_TEXT = formatFileSize(MAX_SHEET_BYTES);
const uploadedDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Zurich' });

/** @typedef {import('./module.js').ModuleLookup} ModuleLookup */

/**
 * @typedef {object} Sheet
 * @property {string} id
 * @property {string} name
 * @property {import('../../../shared/sheets.js').SheetKind} kind
 * @property {number} size
 * @property {'received' | 'reading' | 'matching' | 'writing' | 'ready' | 'failed'} status
 * @property {number} version Modulversion beim Hochladen
 * @property {string} createdAt
 */

/** Ehrlicher Stand eines Blatts; bis Schritt 10 gibt es nur «received» */
const STATUS_TEXT = {
  received: "Received – reading isn't connected yet.",
  reading: 'Reading your sheet…',
  matching: 'Matching it to the learning objectives…',
  writing: 'Writing questions…',
  ready: 'Ready.',
  failed: "Couldn't be read.",
};

/**
 * Meldung zu einer Ablehnung des Servers.
 * @param {string} code
 * @param {string} name
 * @param {import('../../../shared/sheets.js').SheetKind} kind
 * @param {Record<string, unknown>} body
 */
function uploadErrorText(code, name, kind, body) {
  switch (code) {
    case 'too_large': return `${name} is too large. The limit is ${LIMIT_TEXT}.`;
    case 'empty': return `${name} is empty, so there is nothing to upload.`;
    case 'unsupported_type': return `${name} is not a supported file type. Use a PDF, DOCX, a photo of a sheet, or plain text.`;
    case 'content_mismatch': return kind === 'text'
      ? `${name} isn't plain text in UTF-8, so it wasn't uploaded. Save it as UTF-8 text and try again.`
      : `The content of ${name} isn't a real ${SHEET_KIND_LABEL[kind]} file, so it wasn't uploaded. Save it again as ${SHEET_KIND_LABEL[kind]} and try again.`;
    case 'duplicate': return `You've already uploaded this file${typeof body.name === 'string' ? ` as ${body.name}` : ''}.`;
    case 'storage_full': return "There isn't enough space left for this file: each account can keep up to 300 MB of worksheets. Delete sheets you no longer need and try again.";
    case 'upload_in_progress': return 'Another upload is still running, maybe in another tab. Wait for it to finish and try again.';
    case 'invalid_name': return "This file name can't be used. Rename the file and try again.";
    case 'not_signed_in': return 'Your session has ended. Reload the page and sign in again.';
    case 'account_required': return 'Uploading worksheets needs an account. Sign in with your school email and try again.';
    case 'module_not_ready': return "This module isn't available in StudyMate right now, so the sheet wasn't uploaded.";
    default: return "The upload didn't go through. Check your connection and try again.";
  }
}

/**
 * Lädt eine Datei hoch und meldet den Fortschritt (0–1).
 * @param {string} number
 * @param {File} file
 * @param {(share: number) => void} onProgress
 * @param {() => void} onSent alles gesendet: Ab jetzt prüft der Server, Abbrechen geht nicht mehr
 * @param {AbortSignal} signal
 * @returns {Promise<{ status: number, body: Record<string, any> }>} status 0: Netzfehler, -1: abgebrochen
 */
function sendSheet(number, file, onProgress, onSent, signal) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/sheets?module=${number}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Sheet-Name', encodeURIComponent(file.name));
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    xhr.upload.addEventListener('load', onSent);
    xhr.addEventListener('load', () => {
      let body = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // keine JSON-Antwort
      }
      resolve({ status: xhr.status, body });
    });
    xhr.addEventListener('error', () => resolve({ status: 0, body: {} }));
    xhr.addEventListener('abort', () => resolve({ status: -1, body: {} }));
    signal.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** Enthält der gezogene Inhalt Dateien (und nicht etwa markierten Text)? */
const carriesFiles = (/** @type {DataTransfer | null} */ data) => Boolean(data?.types.includes('Files'));

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  const number = params.id;
  const label = moduleLabel(number);
  const controller = new AbortController();
  const { signal } = controller;
  document.title = `Worksheets ${label} · StudyMate`;

  renderHtml(root, html`
    <div class="page module-page sheets-page">
      <a class="back-link" href="${modulePath(number)}">Back to module</a>
      <h1 class="display-title module-title" tabindex="-1">Scan a worksheet</h1>
      <p class="lead sheets-lead">${label}</p>
      <p class="module-status sheets-status" role="status">Loading your worksheets…</p>
      <p class="search-message search-error module-alert" role="alert"></p>
      <div class="sheets-body"></div>
    </div>
  `);
  const lead = /** @type {HTMLElement} */ (root.querySelector('.sheets-lead'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.sheets-status'));
  const alert = /** @type {HTMLElement} */ (root.querySelector('.module-alert'));
  const body = /** @type {HTMLElement} */ (root.querySelector('.sheets-body'));

  // Eine knapp neben die Fläche fallengelassene Datei würde der Browser sonst selbst öffnen
  /** @param {DragEvent} event */
  const blockStrayDrop = (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    if (event.target instanceof Element && event.target.closest('.drop-zone')) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  window.addEventListener('dragover', blockStrayDrop, { signal });
  window.addEventListener('drop', blockStrayDrop, { signal });

  const load = async () => {
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {ModuleLookup} */ (await res.json());
      const titleText = data.module?.title ?? data.catalogTitle;
      if (data.state !== 'ready' || !data.module) {
        status.textContent = '';
        renderHtml(body, html`
          <p>${unavailableMessage(data.state, label)}</p>
          <div class="module-actions"><a class="btn btn-primary" href="${modulePath(number)}">Back to module</a></div>`);
        return;
      }
      if (!data.canSave || data.isGuest) {
        status.textContent = '';
        renderHtml(lead, html`Worksheets for ${label} - <span lang="de">${titleText}</span>.`);
        renderHtml(body, html`
          <p>${data.isGuest
            ? 'Uploading worksheets needs an account, so your files stay with you. As a guest you can practise, but not upload.'
            : 'Uploading worksheets needs an account, so your files stay with you.'}</p>
          <div class="module-actions">
            <a class="btn btn-primary" href="/login">Sign in with your school email</a>
            <a class="text-link" href="${modulePath(number)}">Back to module</a>
          </div>`);
        return;
      }
      const listRes = await fetch(`/api/sheets?module=${number}`, { cache: 'no-store', signal });
      if (!listRes.ok) throw new Error(`Status ${listRes.status}`);
      const { sheets, version } = /** @type {{ sheets: Sheet[], version: number }} */ (await listRes.json());
      status.textContent = '';
      renderHtml(lead, html`Upload worksheets for ${label} - <span lang="de">${titleText}</span>. Only you can see them.`);
      showUploader({ body, status, alert, number, sheets, version, signal });
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      status.textContent = '';
      alert.textContent = "StudyMate can't be reached. Check your connection and try again.";
      renderHtml(body, html`<div class="module-actions"><button class="btn btn-secondary" type="button" data-action="retry">Try again</button></div>`);
      body.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
        root.querySelector('h1')?.focus();
        alert.textContent = '';
        status.textContent = 'Loading your worksheets…';
        renderHtml(body, html``);
        void load();
      });
    }
  };
  void load();
  return () => controller.abort();
}

/**
 * Ablagefläche, Fortschritt und Liste.
 * @param {object} options
 * @param {HTMLElement} options.body
 * @param {HTMLElement} options.status Live-Region (role=status)
 * @param {HTMLElement} options.alert Live-Region (role=alert)
 * @param {string} options.number
 * @param {Sheet[]} options.sheets
 * @param {number} options.version aktuelle Modulversion (ältere Blätter bekommen einen Hinweis)
 * @param {AbortSignal} options.signal
 */
function showUploader({ body, status, alert, number, sheets, version, signal }) {
  let list = [...sheets];
  /** @type {AbortController | null} */
  let upload = null;
  /** Blatt, dessen Lösch-Bestätigung offen ist; bleibt offen, wenn die Liste neu gezeichnet wird */
  /** @type {string | null} */
  let confirming = null;

  renderHtml(body, html`
    <label class="drop-zone">
      <input class="visually-hidden sheet-input" type="file" accept="${SHEET_ACCEPT}"
        aria-describedby="drop-hint sheets-note">
      <span class="drop-icon">${icons.upload}</span>
      <span class="drop-title">Choose a worksheet or drop it here</span>
      <span class="drop-hint" id="drop-hint">PDF, DOCX, a photo of a sheet, or plain text - max. ${LIMIT_TEXT}</span>
    </label>
    <p class="sheets-note" id="sheets-note">StudyMate saves your sheets, but it can't read them yet. So for now, no questions are
      written from them.</p>
    <div class="upload-progress" hidden>
      <p class="upload-name" tabindex="-1"></p>
      <progress class="practice-progress upload-bar" max="1" value="0" aria-hidden="true"></progress>
      <p class="upload-percent" aria-hidden="true"></p>
      <button class="btn btn-secondary upload-cancel" type="button" data-action="cancel-upload">Cancel upload</button>
    </div>
    <section class="sheet-section" aria-labelledby="sheets-title">
      <h2 class="panel-title" id="sheets-title" tabindex="-1"></h2>
      <div class="sheet-list-area"></div>
    </section>
  `);
  const zone = /** @type {HTMLLabelElement} */ (body.querySelector('.drop-zone'));
  const input = /** @type {HTMLInputElement} */ (body.querySelector('.sheet-input'));
  const progressBox = /** @type {HTMLElement} */ (body.querySelector('.upload-progress'));
  const progressName = /** @type {HTMLElement} */ (body.querySelector('.upload-name'));
  const progressBar = /** @type {HTMLProgressElement} */ (body.querySelector('.upload-bar'));
  const progressPercent = /** @type {HTMLElement} */ (body.querySelector('.upload-percent'));
  const listTitle = /** @type {HTMLElement} */ (body.querySelector('#sheets-title'));
  const listArea = /** @type {HTMLElement} */ (body.querySelector('.sheet-list-area'));
  const cancelButton = /** @type {HTMLButtonElement} */ (body.querySelector('.upload-cancel'));

  /**
   * Liste neu zeichnen. Lag der Fokus in der Liste, steht er danach auf demselben Bedienelement
   * desselben Blatts (z. B. wenn ein Upload fertig wird, während eine Bestätigung offen ist).
   */
  const renderList = () => {
    const focused = listArea.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.closest('.sheet')?.getAttribute('data-id') ?? null;
    const focusedTarget = focused?.getAttribute('data-action') ?? (focused?.classList.contains('sheet-confirm-text') ? 'confirm-text' : null);
    if (confirming && !list.some((sheet) => sheet.id === confirming)) confirming = null;
    listTitle.textContent = `Your sheets (${list.length})`;
    renderHtml(listArea, list.length === 0
      ? html`<p class="sheet-empty">No sheets yet. Uploaded worksheets show up here.</p>`
      : html`
        <ul class="sheet-list">
          ${list.map((sheet) => html`
            <li class="sheet" data-id="${sheet.id}">
              <span class="sheet-icon">${icons.file}</span>
              <div class="sheet-body">
                <p class="sheet-name"><bdi>${sheet.name}</bdi></p>
                <p class="sheet-meta">${SHEET_KIND_LABEL[sheet.kind]} · ${formatFileSize(sheet.size)} · uploaded ${uploadedDay.format(new Date(sheet.createdAt))}${sheet.version === version ? '' : ` · for an earlier version of ${moduleLabel(number)}`}</p>
                <p class="sheet-state">${STATUS_TEXT[sheet.status]}</p>
                <div class="sheet-actions" ${sheet.id === confirming ? html`hidden` : ''}>
                  <a class="text-link" href="${`/api/sheets/${sheet.id}/file`}" download>Download<span class="visually-hidden"> ${sheet.name}</span></a>
                  <button class="btn btn-ghost" type="button" data-action="delete">Delete<span class="visually-hidden"> ${sheet.name}</span></button>
                </div>
                <div class="sheet-confirm" ${sheet.id === confirming ? '' : html`hidden`}>
                  <p class="sheet-confirm-text" tabindex="-1"><strong>Delete <bdi>${sheet.name}</bdi>?</strong> The file is removed from StudyMate.</p>
                  <div class="sheet-actions">
                    <button class="btn btn-danger" type="button" data-action="confirm-delete">Delete sheet</button>
                    <button class="btn btn-secondary" type="button" data-action="cancel-delete">Cancel</button>
                  </div>
                </div>
              </div>
            </li>`)}
        </ul>`);
    if (focusedId && focusedTarget) {
      const item = listArea.querySelector(`.sheet[data-id="${CSS.escape(focusedId)}"]`);
      const target = focusedTarget === 'confirm-text'
        ? item?.querySelector('.sheet-confirm-text')
        : item?.querySelector(`[data-action="${CSS.escape(focusedTarget)}"]`);
      if (target instanceof HTMLElement) target.focus();
      else listTitle.focus();
    }
  };
  renderList();

  /** @param {boolean} busy */
  const setBusy = (busy) => {
    input.disabled = busy;
    zone.classList.toggle('is-busy', busy);
    progressBox.hidden = !busy;
    cancelButton.hidden = false;
  };

  /** @param {File} picked */
  const handleFile = async (picked) => {
    alert.textContent = '';
    status.textContent = '';
    const check = checkSheetFile(picked);
    if (!check.ok) {
      const isPhoto = check.reason === 'size' && sheetKind(picked) === 'image';
      alert.textContent = {
        type: `${picked.name} is not a supported file type. Use a PDF, DOCX, a photo of a sheet, or plain text.`,
        size: isPhoto
          ? `${picked.name} is too large (${formatFileSize(picked.size)}). Photos can be up to ${formatFileSize(MAX_PHOTO_INPUT_BYTES)}.`
          : `${picked.name} is too large (${formatFileSize(picked.size)}). The limit is ${LIMIT_TEXT}.`,
        empty: `${picked.name} is empty, so there is nothing to upload.`,
      }[check.reason];
      return;
    }
    upload = new AbortController();
    setBusy(true);
    progressName.textContent = check.kind === 'image' ? `Preparing ${picked.name}…` : `Uploading ${picked.name}…`;
    progressBar.value = 0;
    progressPercent.textContent = '';
    status.textContent = progressName.textContent;
    try {
      let file = picked;
      // Der Server entscheidet nach der Endung: Erkennt der Browser den Typ nur am MIME-Typ
      // (z. B. «scan» ohne Endung, «notes.log» als Text), bekommt der Name die passende Endung
      if (check.kind !== 'image' && kindFromName(picked.name) !== check.kind) {
        file = new File([picked], `${picked.name}.${SHEET_EXTENSION[check.kind]}`, { type: picked.type });
      }
      if (check.kind === 'image') {
        try {
          file = await photoAsJpeg(picked);
        } catch (error) {
          if (!(error instanceof ImageUnreadableError)) throw error;
          status.textContent = '';
          alert.textContent = `${picked.name} can't be opened in this browser. Save the photo as JPEG or take a screenshot of it, and try again.`;
          return;
        }
        if (upload.signal.aborted) {
          status.textContent = 'Upload cancelled.';
          return;
        }
        progressName.textContent = `Uploading ${file.name}…`;
      }
      const uploadedFile = file;
      const result = await sendSheet(number, file, (share) => {
        progressBar.value = share;
        progressPercent.textContent = `${Math.floor(share * 100)}%`;
      }, () => {
        // Alles gesendet: Jetzt prüft und speichert der Server. Abbrechen ginge nicht mehr sicher
        // (das Blatt könnte trotzdem gespeichert werden), also gibt es den Knopf nicht mehr. Das
        // Dateifeld ist noch gesperrt: Der Fokus geht auf den Text des Fortschritts.
        progressName.textContent = `Checking ${uploadedFile.name}…`;
        status.textContent = progressName.textContent;
        if (cancelButton.contains(document.activeElement)) progressName.focus();
        cancelButton.hidden = true;
      }, upload.signal);
      if (signal.aborted) return;
      if (result.status === -1) {
        status.textContent = 'Upload cancelled.';
        return;
      }
      if (result.status === 201) {
        list = [result.body.sheet, ...list.filter((sheet) => sheet.id !== result.body.sheet.id)];
        renderList();
        status.textContent = `${file.name} is uploaded.`;
        return;
      }
      status.textContent = '';
      alert.textContent = uploadErrorText(String(result.body.error ?? ''), file.name, check.kind, result.body);
    } finally {
      upload = null;
      setBusy(false);
      // Der Fokus bleibt bei der Auswahl, auch wenn er während des Hochladens auf «Cancel» lag
      if (!signal.aborted && (document.activeElement === document.body || progressBox.contains(document.activeElement))) input.focus();
    }
  };

  input.addEventListener('change', () => {
    const files = input.files;
    if (files && files.length > 1) alert.textContent = 'Choose one worksheet at a time.';
    else if (files?.[0]) void handleFile(files[0]);
    // Zurücksetzen, damit dieselbe Datei gleich nochmals gewählt werden kann
    input.value = '';
  });

  // Hineinziehen: dragenter/dragleave feuern auch beim Wechsel zwischen Kind-Elementen, deshalb zählen
  let dragDepth = 0;
  zone.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event.dataTransfer) || upload) return;
    event.preventDefault();
    dragDepth++;
    zone.classList.add('is-hot');
  });
  zone.addEventListener('dragover', (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = upload ? 'none' : 'copy';
  });
  zone.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) zone.classList.remove('is-hot');
  });
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    zone.classList.remove('is-hot');
    if (upload) return;
    const files = event.dataTransfer?.files;
    if (files && files.length > 1) alert.textContent = 'Drop one worksheet at a time.';
    else if (files?.[0]) void handleFile(files[0]);
  });

  body.querySelector('[data-action="cancel-upload"]')?.addEventListener('click', () => upload?.abort());
  signal.addEventListener('abort', () => upload?.abort());

  // Löschen mit Bestätigung im selben Eintrag
  listArea.addEventListener('click', async (event) => {
    const control = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    const item = control?.closest('.sheet');
    if (!(control instanceof HTMLButtonElement) || !(item instanceof HTMLElement)) return;
    const confirmBox = /** @type {HTMLElement} */ (item.querySelector('.sheet-confirm'));
    const actions = /** @type {HTMLElement} */ (item.querySelector('.sheet-body > .sheet-actions'));
    const sheet = list.find((entry) => entry.id === item.dataset.id);
    if (!sheet) return;
    switch (control.dataset.action) {
      case 'delete':
        confirming = sheet.id;
        actions.hidden = true;
        confirmBox.hidden = false;
        /** @type {HTMLElement} */ (confirmBox.querySelector('.sheet-confirm-text')).focus();
        break;
      case 'cancel-delete':
        confirming = null;
        confirmBox.hidden = true;
        actions.hidden = false;
        /** @type {HTMLElement} */ (actions.querySelector('[data-action="delete"]')).focus();
        break;
      case 'confirm-delete': {
        if (control.getAttribute('aria-disabled') === 'true') return;
        control.setAttribute('aria-disabled', 'true');
        alert.textContent = '';
        try {
          const res = await fetch(`/api/sheets/${sheet.id}`, { method: 'DELETE', credentials: 'same-origin', signal });
          // 404: schon weg (z. B. in einem anderen Tab gelöscht); das Ziel ist erreicht
          if (!res.ok && res.status !== 404) throw new Error(`Status ${res.status}`);
          list = list.filter((entry) => entry.id !== sheet.id);
          confirming = null;
          listTitle.focus();
          renderList();
          status.textContent = `${sheet.name} is deleted.`;
          listTitle.focus();
        } catch {
          if (signal.aborted) return;
          control.removeAttribute('aria-disabled');
          alert.textContent = `${sheet.name} couldn't be deleted. Check your connection and try again.`;
        }
        break;
      }
      default:
        break;
    }
  });
}
