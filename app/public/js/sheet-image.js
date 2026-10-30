// Fotos von Arbeitsblättern vor dem Hochladen: per Canvas auf höchstens MAX_IMAGE_EDGE Pixel an
// der langen Seite bringen und als JPEG neu speichern. Dabei fallen EXIF- und GPS-Daten weg, und
// das Bild bleibt unter der Grenze der Claude-API. Die Ausrichtung aus EXIF wird vorher angewendet.
// Was der Browser nicht dekodieren kann (z. B. HEIC ausserhalb von Safari), wird abgelehnt.
import { MAX_IMAGE_EDGE, extensionOf } from '../../shared/sheets.js';

const JPEG_QUALITY = 0.9;

export class ImageUnreadableError extends Error {}

/**
 * @param {File} file
 * @returns {Promise<File>} JPEG mit gleichem Namen, aber Endung .jpg
 */
export async function photoAsJpeg(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (error) {
    // Ältere Browser kennen die Option nicht (TypeError); sie wenden EXIF ohnehin an
    if (!(error instanceof TypeError)) throw new ImageUnreadableError('decode');
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new ImageUnreadableError('decode');
    }
  }
  try {
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new ImageUnreadableError('canvas');
    // Weisser Grund: Transparente Stellen (PNG) würden in JPEG sonst schwarz
    context.fillStyle = 'white';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY);
    });
    if (!(blob instanceof Blob)) throw new ImageUnreadableError('encode');
    const extension = extensionOf(file.name);
    const base = extension ? file.name.slice(0, -(extension.length + 1)) : file.name;
    return new File([blob], `${base || 'photo'}.jpg`, { type: 'image/jpeg' });
  } finally {
    bitmap.close();
  }
}
