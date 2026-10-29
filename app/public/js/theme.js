// Hell/Dunkel wie in Lernfluss: folgt dem System, bis man selbst umschaltet.
// Der Knopf heisst immer «Dark mode»; ob er an ist, sagt aria-pressed (und die Hinterlegung).
import { renderHtml } from './html.js';
import { icons } from './icons.js';

const STORAGE_KEY = 'studymate-theme';

export function setupThemeToggle() {
  const button = document.getElementById('theme-toggle');
  if (!(button instanceof HTMLButtonElement)) return;
  // Ohne JavaScript bleibt der Knopf verborgen, weil er dann nichts täte
  button.hidden = false;
  const iconSlot = button.querySelector('.theme-toggle-icon');
  if (iconSlot) renderHtml(iconSlot, icons.moon);

  const prefersDark = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (document.documentElement.dataset.theme ?? (prefersDark.matches ? 'dark' : 'light')) === 'dark';
  const update = () => button.setAttribute('aria-pressed', String(isDark()));

  button.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Speicher nicht verfügbar: Die Wahl gilt bis zum Neuladen.
    }
    update();
  });
  prefersDark.addEventListener('change', update);
  update();
}
