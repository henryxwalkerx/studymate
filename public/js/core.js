/* =========================================================
   Lernfluss – gemeinsame Bausteine für alle Ansichten
   (greift beim Import nicht auf das DOM zu)
   ========================================================= */

export const STAGE_MASTERED = 2;
export const STAGE_LABELS = ['Neu', 'Vertraut', 'Beherrscht'];

// ---------- Kleine Helfer ----------

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Macht beliebigen Text sicher für innerHTML und Attribute. */
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const pick = (list) => list[Math.floor(Math.random() * list.length)];
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);
export const formatPercent = (value) => `${value} %`;

export function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function formatDate(timestamp) {
  return timestamp
    ? new Date(timestamp).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })
    : '';
}

/** „gerade eben“, „vor 5 Minuten“, „vor 3 Stunden“, „gestern“, „vor 2 Wochen“ … – ab gestern nach Kalendertagen. */
export function timeAgo(timestamp) {
  if (!timestamp) return '';
  const minutes = Math.floor((Date.now() - timestamp) / 60000);
  const midnight = (time) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(timestamp)) / 86400000);
  if (days < 1) {
    if (minutes < 1) return 'gerade eben';
    const rtf = new Intl.RelativeTimeFormat('de');
    return minutes < 60 ? rtf.format(-minutes, 'minute') : rtf.format(-Math.floor(minutes / 60), 'hour');
  }
  if (days < 7) return new Intl.RelativeTimeFormat('de', { numeric: 'auto' }).format(-days, 'day'); // gestern, vorgestern
  const [unit, size] = days < 30 ? ['week', 7] : days < 365 ? ['month', 30] : ['year', 365];
  return new Intl.RelativeTimeFormat('de').format(-Math.floor(days / size), unit);
}

/** Link zu einem Set: setUrl(id) → Set-Seite, setUrl(id, 'edit' | 'learn' | 'review') → Unterseite. */
export const setUrl = (id, view = '') => `#/set/${encodeURIComponent(id)}${view ? `/${view}` : ''}`;

/** localStorage-Schlüssel für den Editor-Entwurf eines Sets (ohne id: neues Set). */
export const draftKey = (id) => `lernfluss-draft:${id || 'new'}`;

/** Passt die Höhe einer Textarea an ihren Inhalt an. */
export function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = `${textarea.scrollHeight + (textarea.offsetHeight - textarea.clientHeight)}px`;
}

// ---------- Lernfortschritt ----------

/** Karten, die Begriff UND Definition haben. */
export const learnableCards = (set) =>
  (set.cards || []).filter((card) => card.term.trim() && card.definition.trim());

/** Stufe einer Karte: 0 = Neu, 1 = Vertraut, 2 = Beherrscht. */
export const stageOf = (progress, cardId) =>
  clamp(Math.floor(Number(progress?.[cardId]) || 0), 0, STAGE_MASTERED);

/** Zählt Stufen → { fresh, familiar, mastered, total }. */
export function countStages(cards, progress) {
  const counts = { fresh: 0, familiar: 0, mastered: 0, total: cards.length };
  for (const card of cards) {
    const stage = stageOf(progress, card.id);
    if (stage >= STAGE_MASTERED) counts.mastered++;
    else if (stage === 1) counts.familiar++;
    else counts.fresh++;
  }
  return counts;
}

export const stageCounts = (set) => countStages(learnableCards(set), set.progress);

// ---------- Icons (Linien-Icons, 24er-Raster) ----------

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  swap: '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  import: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  learn: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  reset: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  cards: '<rect x="3" y="7" width="14" height="14" rx="2"/><path d="M7 3h12a2 2 0 0 1 2 2v12"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
};

/** SVG-Icon als HTML-String, Farbe = currentColor. */
export function icon(name, size = 20) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

// ---------- Darstellungs-Bausteine ----------

const segLabel = (c) => `${c.mastered} beherrscht, ${c.familiar} vertraut, ${c.fresh} neu`;

/** Fortschrittsbalken (grün = beherrscht, orange = vertraut). counts von countStages(). */
export function segBar(counts, className = '') {
  const width = (n) => (counts.total ? (n / counts.total) * 100 : 0);
  return `<div class="seg-bar ${className}" role="img" aria-label="${segLabel(counts)}"><span class="seg seg-mastered" style="width:${width(counts.mastered)}%"></span><span class="seg seg-familiar" style="width:${width(counts.familiar)}%"></span></div>`;
}

/** Aktualisiert einen vorhandenen .seg-bar animiert (statt ihn neu zu rendern). */
export function updateSegBar(bar, counts) {
  const width = (n) => (counts.total ? (n / counts.total) * 100 : 0);
  bar.querySelector('.seg-mastered').style.width = `${width(counts.mastered)}%`;
  bar.querySelector('.seg-familiar').style.width = `${width(counts.familiar)}%`;
  bar.setAttribute('aria-label', segLabel(counts));
}

export const stageBadge = (stage) =>
  `<span class="stage-badge stage-${stage}">${STAGE_LABELS[stage]}</span>`;

/** Kreisdiagramm (0–1), z. B. für „x % beherrscht“. */
export function ring(fraction, { size = 96, label } = {}) {
  const r = 42;
  const circumference = 2 * Math.PI * r;
  const f = clamp(Number(fraction) || 0, 0, 1);
  return `<div class="ring" style="width:${size}px;height:${size}px">
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle class="ring-track" cx="50" cy="50" r="${r}"/>
      <circle class="ring-fill${f === 0 ? ' is-empty' : ''}" cx="50" cy="50" r="${r}" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${(circumference * (1 - f)).toFixed(2)}"/>
    </svg>
    <span class="ring-label">${label ?? formatPercent(Math.round(f * 100))}</span>
  </div>`;
}

// ---------- Rückmeldungen ----------

const toastTimers = new WeakMap();

function hideToast(el) {
  clearTimeout(toastTimers.get(el));
  el.classList.remove('show');
  setTimeout(() => el.remove(), 300);
}

/** Kurze Meldung unten am Bildschirm. type: 'info' | 'success' | 'error'. */
export function toast(message, type = 'info') {
  const host = document.getElementById('toasts');
  if (!host) return;
  const text = String(message);
  let el = null;
  // Immer nur eine Fehlermeldung: Dieselbe bleibt länger stehen, eine neue ersetzt die alte (vielleicht schon
  // behobene). Nach einem Erfolg gilt keine mehr.
  if (type === 'error' || type === 'success') {
    for (const old of host.querySelectorAll('.toast-error.show')) {
      if (type === 'error' && !el && old.textContent === text) el = old;
      else hideToast(old);
    }
  }
  // Dieselbe Meldung nicht stapeln (z. B. mehrmals ⌘ + S): Die alte geht, die neue wird wieder angesagt.
  if (type !== 'error') {
    for (const old of host.querySelectorAll(`.toast-${type}.show`)) if (old.textContent === text) hideToast(old);
  }
  if (!el) {
    el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `${type === 'success' ? icon('check', 18) : type === 'error' ? icon('alert', 18) : ''}<span></span>`;
    el.querySelector('span').textContent = text;
    host.append(el);
    void el.offsetWidth; // Übergang sicher starten
    el.classList.add('show');
  }
  // Fehlermeldungen bleiben lange genug zum Lesen stehen (ca. 16 Zeichen pro Sekunde)
  const duration = type === 'error' ? clamp(text.length * 60, 4200, 10000) : 2600;
  clearTimeout(toastTimers.get(el));
  toastTimers.set(el, setTimeout(() => hideToast(el), duration));
}

/**
 * Öffnet ein modales <dialog class="modal">. html wird direkt hineingesetzt
 * (äußerstes Element sollte .modal-body sein). Elemente mit [data-close] schließen,
 * ebenso Escape und ein Klick auf den Hintergrund. onClose(returnValue) nach dem Schließen.
 */
export function openDialog(html, { className = '', onClose } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = `modal ${className}`.trim();
  dialog.innerHTML = html;
  document.body.append(dialog);

  let pressedOnBackdrop = false;
  dialog.addEventListener('mousedown', (e) => {
    pressedOnBackdrop = e.target === dialog;
  });
  // Eine gehaltene Taste (z. B. Enter vom Button davor) darf hier nichts auslösen.
  dialog.addEventListener('keydown', (e) => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && pressedOnBackdrop) dialog.close();
    else if (e.target.closest('[data-close]')) dialog.close();
  });
  dialog.addEventListener('close', () => {
    onClose?.(dialog.returnValue);
    dialog.remove();
  });

  dialog.showModal();
  return dialog;
}

/**
 * Bestätigungsdialog → Promise<boolean>.
 * Bei danger: true liegt der Fokus auf „Abbrechen“ – Enter allein zerstört nichts.
 */
export function confirmDialog({ title, text = '', confirmLabel = 'OK', cancelLabel = 'Abbrechen', danger = false }) {
  return new Promise((resolve) => {
    openDialog(
      `<form method="dialog" class="modal-body">
        <h2 class="modal-title">${esc(title)}</h2>
        ${text ? `<p class="modal-text">${esc(text)}</p>` : ''}
        <div class="modal-actions">
          <button class="btn btn-ghost" value="cancel"${danger ? ' autofocus' : ''}>${esc(cancelLabel)}</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" value="ok"${danger ? '' : ' autofocus'}>${esc(confirmLabel)}</button>
        </div>
      </form>`,
      { className: 'modal-confirm', onClose: (value) => resolve(value === 'ok') },
    );
  });
}

/** Konfetti-Regen (respektiert „Bewegung reduzieren“). Gibt eine Funktion zum vorzeitigen Beenden zurück. */
export function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;

  const colors = ['#4255ff', '#ffcd1f', '#18ae79', '#ff725b', '#a77bff', '#3ccfff'];
  const pieces = Array.from({ length: 170 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.3,
    y: innerHeight * 0.4,
    vx: (Math.random() - 0.5) * 16,
    vy: -Math.random() * 15 - 5,
    size: 6 + Math.random() * 7,
    rotation: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.35,
    color: pick(colors),
    round: Math.random() < 0.35,
  }));

  const duration = 3600;
  const start = performance.now();
  function frame(now) {
    const t = now - start;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - duration * 0.6) / (duration * 0.4));
    for (const p of pieces) {
      p.vy += 0.32;
      p.vx *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.rotation += p.spin;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.fillStyle = p.color;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      }
      ctx.restore();
    }
    if (t < duration) frameId = requestAnimationFrame(frame);
    else canvas.remove();
  }
  let frameId = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(frameId);
    canvas.remove();
  };
}

// ---------- Server-API ----------

const pendingWrites = new Set();

function trackWrite(promise) {
  pendingWrites.add(promise);
  const done = () => pendingWrites.delete(promise);
  promise.then(done, done);
  return promise;
}

/** Wartet, bis alle laufenden Schreibzugriffe fertig sind (damit Lesezugriffe aktuell sind). */
export async function writesSettled() {
  while (pendingWrites.size) await Promise.allSettled([...pendingWrites]);
}

// Browser erlauben für keepalive-Anfragen insgesamt nur 64 KiB.
const KEEPALIVE_MAX_BYTES = 60000;

async function request(method, url, body) {
  const json = body === undefined ? undefined : JSON.stringify(body);
  const bytes = json ? new TextEncoder().encode(json).length : 0;
  const send = (keepalive) =>
    fetch(url, {
      method,
      headers: json ? { 'Content-Type': 'application/json' } : undefined,
      body: json,
      keepalive,
    });

  // keepalive: Speichern klappt auch, wenn die Seite gerade verlassen wird.
  // Scheitert es am gemeinsamen 64-KiB-Budget, einmal ohne keepalive versuchen.
  const keepalive = bytes > 0 && bytes <= KEEPALIVE_MAX_BYTES;
  let res;
  try {
    res = await send(keepalive).catch((err) => (keepalive ? send(false) : Promise.reject(err)));
  } catch {
    throw new Error(
      'Der lokale Server ist nicht erreichbar. Starte ihn neu (Doppelklick auf start.command oder „npm start“) und versuche es dann noch einmal.',
    );
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || `Fehler ${res.status}`), { status: res.status });
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  async list() {
    await writesSettled();
    return request('GET', '/api/sets');
  },
  async get(id) {
    await writesSettled();
    return request('GET', `/api/sets/${encodeURIComponent(id)}`);
  },
  create: (data) => trackWrite(request('POST', '/api/sets', data)),
  update: (id, data) => trackWrite(request('PUT', `/api/sets/${encodeURIComponent(id)}`, data)),
  remove: (id) => trackWrite(request('DELETE', `/api/sets/${encodeURIComponent(id)}`)),
};

/**
 * Für häufiges Speichern (z. B. Lernfortschritt nach jeder Antwort):
 * fasst Aufrufe zusammen, sendet nacheinander, die neuesten Daten gewinnen. Was nicht gespeichert
 * werden konnte, geht beim nächsten Speichern mit.
 * onFailure(err)/onSuccess(): den Stand selbst anzeigen – sonst meldet ein Toast jeden Fehlschlag.
 */
export function createSaver(id, { onFailure, onSuccess } = {}) {
  let pending = null;
  let failed = null; // nicht gespeichert – geht mit dem nächsten Speichern mit
  let running = false;

  async function run() {
    running = true;
    while (pending) {
      const data = { ...failed, ...pending };
      pending = null;
      try {
        await api.update(id, data);
        failed = null;
        onSuccess?.();
      } catch (err) {
        failed = data;
        console.error(err);
        // Jeden Fehlschlag melden, sonst geht Fortschritt unbemerkt verloren (dieselbe Meldung bleibt einfach stehen)
        if (onFailure) onFailure(err);
        else toast(`Speichern fehlgeschlagen: ${err.message}`, 'error');
      }
    }
    running = false;
  }

  return {
    save(data) {
      pending = { ...pending, ...data };
      if (!running) trackWrite(run());
    },
    /** Was nicht gespeichert werden konnte, noch einmal senden (z. B. beim Verlassen – der Server läuft vielleicht wieder). */
    retry() {
      if (!failed) return;
      pending = { ...pending };
      if (!running) trackWrite(run());
    },
  };
}
