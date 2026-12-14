// Bewegung der Startseite (Jack-Look) ohne Bibliothek: Einblenden beim Scrollen, Magnet-Effekt,
// Laufband, Text, der sich Zeichen für Zeichen aufdeckt, und Karten, die sich stapeln.
// Alles nur Zusatz: Ohne JavaScript oder mit «Bewegung reduzieren» ist der Inhalt sofort ganz da.
// Jede Funktion gibt eine Aufräumfunktion zurück (Router: Seite verlassen).
// Stile nur über das CSSOM (el.style), das erlaubt die Content-Security-Policy.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** @param {number} value @param {number} [min] @param {number} [max] */
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/**
 * Ruft update höchstens einmal pro Bild auf, bei Scrollen und Grössenänderung.
 * @param {() => void} update
 */
function onScrollFrame(update) {
  let queued = 0;
  const schedule = () => {
    if (queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      update();
    });
  };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  update();
  return () => {
    cancelAnimationFrame(queued);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  };
}

/**
 * Einblenden, sobald ein Element in den Sichtbereich kommt (einmal). Werte aus data-Attributen:
 * data-fade-delay, data-fade-duration (Sekunden, Standard 0.7), data-fade-x, data-fade-y (px, Standard 0/30).
 * @param {ParentNode} root
 */
export function fadeIn(root) {
  if (reducedMotion() || typeof IntersectionObserver === 'undefined') return () => {};
  const items = [...root.querySelectorAll('[data-fade]')].filter((el) => el instanceof HTMLElement);
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-in');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '50px' });
  for (const el of items) {
    const { fadeDelay = '0', fadeDuration = '0.7', fadeX = '0', fadeY = '30' } = el.dataset;
    el.style.setProperty('--fade-x', `${Number(fadeX)}px`);
    el.style.setProperty('--fade-y', `${Number(fadeY)}px`);
    el.style.setProperty('--fade-delay', `${Number(fadeDelay)}s`);
    el.style.setProperty('--fade-duration', `${Number(fadeDuration)}s`);
    el.classList.add('fade');
    observer.observe(el);
  }
  return () => observer.disconnect();
}

/**
 * Magnet: Das Element folgt der Maus, solange sie höchstens `padding` px vom Rand entfernt ist.
 * Nur mit feinem Zeiger (Maus), auf Touch-Geräten bleibt es stehen.
 * @param {HTMLElement} el
 * @param {{ padding?: number, strength?: number }} [options]
 */
export function magnet(el, { padding = 150, strength = 3 } = {}) {
  if (reducedMotion() || !matchMedia('(pointer: fine)').matches) return () => {};
  el.style.willChange = 'transform';
  let active = false;
  /** @param {PointerEvent} event */
  const move = (event) => {
    const rect = el.getBoundingClientRect();
    const inside = event.clientX > rect.left - padding && event.clientX < rect.right + padding
      && event.clientY > rect.top - padding && event.clientY < rect.bottom + padding;
    if (inside) {
      const x = (event.clientX - (rect.left + rect.width / 2)) / strength;
      const y = (event.clientY - (rect.top + rect.height / 2)) / strength;
      el.style.transition = 'transform 0.3s ease-out';
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      active = true;
    } else if (active) {
      el.style.transition = 'transform 0.6s ease-in-out';
      el.style.transform = 'translate3d(0, 0, 0)';
      active = false;
    }
  };
  window.addEventListener('pointermove', move, { passive: true });
  return () => window.removeEventListener('pointermove', move);
}

/**
 * Laufband: Reihen bewegen sich mit dem Scrollen, abwechselnd nach rechts und links.
 * @param {HTMLElement} section
 */
export function marquee(section) {
  if (reducedMotion()) return () => {};
  const rows = [...section.querySelectorAll('.marquee-row')].filter((el) => el instanceof HTMLElement);
  for (const row of rows) row.style.willChange = 'transform';
  return onScrollFrame(() => {
    const top = section.getBoundingClientRect().top + window.scrollY;
    const offset = (window.scrollY - top + window.innerHeight) * 0.3;
    rows.forEach((row, index) => {
      const shift = index % 2 === 0 ? offset - 200 : -(offset - 200);
      // Start links versetzt, damit beim Verschieben nach rechts keine Lücke entsteht
      row.style.transform = `translate3d(${shift - row.scrollWidth / 3}px, 0, 0)`;
    });
  });
}

/**
 * Text deckt sich beim Scrollen Zeichen für Zeichen auf (Deckkraft 0.2 → 1), vom Moment, in dem
 * der Absatz bei 80 % der Fensterhöhe auftaucht, bis sein Ende bei 20 % ist.
 * @param {HTMLElement} paragraph enthält .reveal-char-Elemente
 */
export function revealText(paragraph) {
  const chars = [...paragraph.querySelectorAll('.reveal-char')].filter((el) => el instanceof HTMLElement);
  if (reducedMotion() || chars.length === 0) return () => {};
  const count = chars.length;
  return onScrollFrame(() => {
    const rect = paragraph.getBoundingClientRect();
    const vh = window.innerHeight;
    const progress = clamp((vh * 0.8 - rect.top) / (vh * 0.6 + rect.height));
    chars.forEach((char, index) => {
      const local = clamp((progress - index / count) * count);
      char.style.opacity = String(0.2 + 0.8 * local);
    });
  });
}

/**
 * Gestapelte Karten: Jede Karte klebt oben und wird kleiner, während die folgenden darüber fahren.
 * @param {HTMLElement} stack enthält .stack-card-Elemente
 */
export function stackCards(stack) {
  if (reducedMotion()) return () => {};
  const cards = [...stack.querySelectorAll('.stack-card')].filter((el) => el instanceof HTMLElement);
  const total = cards.length;
  return onScrollFrame(() => {
    const rect = stack.getBoundingClientRect();
    const progress = clamp(-rect.top / Math.max(1, rect.height - window.innerHeight));
    cards.forEach((card, index) => {
      const target = 1 - (total - 1 - index) * 0.03;
      const start = index / total;
      const local = clamp((progress - start) / (1 - start));
      card.style.transform = `scale(${1 - (1 - target) * local})`;
    });
  });
}

/**
 * Passt die Schriftgrösse an, bis der Text genau die Breite des Elternelements füllt (Titel).
 * @param {HTMLElement} el
 * @param {{ max?: number }} [options] max: höchstens so viele px
 */
export function fitText(el, { max = 600 } = {}) {
  const parent = el.parentElement;
  if (!parent) return () => {};
  let lastWidth = -1;
  /** @param {boolean} [force] */
  const fit = (force = false) => {
    // Nur bei neuer Breite messen: Die neue Schriftgrösse ändert die Höhe und löst den Observer erneut aus
    if (!force && parent.clientWidth === lastWidth) return;
    lastWidth = parent.clientWidth;
    const style = getComputedStyle(parent);
    const available = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    el.style.fontSize = '100px';
    const width = el.getBoundingClientRect().width;
    if (width === 0) return;
    // Etwas Luft, damit Rundungen und Kanten der Buchstaben nicht abgeschnitten werden
    el.style.fontSize = `${Math.min(max, (98 * available) / width)}px`;
  };
  const observer = new ResizeObserver(() => fit());
  observer.observe(parent);
  // Webfont nachgeladen: neu messen
  void document.fonts?.ready.then(() => fit(true));
  return () => observer.disconnect();
}
