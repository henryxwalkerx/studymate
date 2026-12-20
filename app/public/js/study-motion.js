// Bewegung der Lernseiten: Karten gehen nach oben weg, drehen sich um und fliegen beim Sortieren zur
// Seite. Immer nur Zusatz: Mit «Bewegung reduzieren» steht der neue Inhalt sofort da.
import { reducedMotion } from './motion.js';

/**
 * @param {Element} element
 * @param {Keyframe[]} frames
 * @param {KeyframeAnimationOptions} options
 * @returns {Promise<void>} fertig oder abgebrochen
 */
export async function play(element, frames, options) {
  if (reducedMotion()) return;
  try {
    await element.animate(frames, options).finished;
  } catch {
    // Abgebrochen (Seite verlassen): nichts zu tun
  }
}

/** Beantwortete Frage nach oben weg; die nächste kommt per CSS von unten (.question-card). @param {Element} card */
export function leave(card) {
  return play(card, [
    { transform: 'translateY(0)', opacity: 1 },
    { transform: 'translateY(-60px)', opacity: 0 },
  ], { duration: 180, easing: 'ease-in', fill: 'forwards' });
}

/**
 * Karte umdrehen: halbe Drehung, Inhalt tauschen, zweite Hälfte.
 * @param {Element} card
 * @param {() => void} swap
 */
export async function flip(card, swap) {
  await play(card, [{ transform: 'rotateX(0deg)' }, { transform: 'rotateX(90deg)' }], { duration: 130, easing: 'ease-in' });
  swap();
  await play(card, [{ transform: 'rotateX(-90deg)' }, { transform: 'rotateX(0deg)' }], { duration: 130, easing: 'ease-out' });
}

/** Neue Karte schiebt sich herein. @param {Element} card @param {1 | -1} direction 1: von rechts */
export function slideIn(card, direction) {
  return play(card, [
    { transform: `translateX(${direction * 48}px)`, opacity: 0.2 },
    { transform: 'translateX(0)', opacity: 1 },
  ], { duration: 220, easing: 'ease-out' });
}

/** Sortierte Karte kippt und fliegt zur Seite. @param {Element} ghost @param {1 | -1} direction 1: nach rechts */
export function flyOut(ghost, direction) {
  return play(ghost, [
    { transform: 'scale(0.97)', opacity: 1 },
    { transform: `rotate(${direction * 2}deg)`, opacity: 1, offset: 0.45 },
    { transform: `translateX(${direction * 45}%) rotate(${direction * 6}deg)`, opacity: 0 },
  ], { duration: 520, easing: 'ease' });
}
