/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Files a user picks for a document: a document file and an image. The
 * validator speaks English, with a path for each entry it refuses; scripts and
 * the log keep that, and the user reads a sentence of the catalogue (#14911).
 */
import { readingRefusal } from '../reading-refusals';
import { refusalFrom, RefusalError, type Refusal } from '../refusal';
import { parseDocumentFile } from './persistence.js';
import { DOCUMENT_VERSION, migrateDocumentSpec, validateDocumentSpec, type DocumentSpec } from './types.js';

/** What to tell the user about a text `parseDocumentFile` refused. */
function documentFileProblem(text: string): Refusal {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return readingRefusal('readingRefusal.document.notJson'); }
  if (typeof raw !== 'object' || raw === null || !('blocks' in raw) || !Array.isArray(raw.blocks)) return readingRefusal('readingRefusal.document.notDocument');
  if ('version' in raw && typeof raw.version === 'number' && raw.version > DOCUMENT_VERSION) {
    return readingRefusal('readingRefusal.document.newer', { version: raw.version, known: DOCUMENT_VERSION });
  }
  const errors = validateDocumentSpec(migrateDocumentSpec(raw));
  if (errors.length === 0) return readingRefusal('readingRefusal.document.receipt');
  return readingRefusal('readingRefusal.document.entries', { paths: [...new Set(errors.map((error) => error.path || '/'))].slice(0, 3).join(', ') });
}

/** `parseDocumentFile` for a file the user picked. */
export function readDocumentText(text: string): DocumentSpec {
  try {
    return parseDocumentFile(text);
  } catch (error) {
    throw new RefusalError({ reason: refusalFrom(error).reason, message: documentFileProblem(text).message });
  }
}

export async function importDocument(file: File): Promise<DocumentSpec> {
  return readDocumentText(await read(file, (reader) => reader.readAsText(file)));
}

const IMAGE_MAX_BYTES = 1_000_000;

/** Read an image file into the data URL an image block stores (PNG/JPEG only, capped so a file stays shareable). */
export async function readImageFile(file: File): Promise<string> {
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') throw new RefusalError(readingRefusal('readingRefusal.document.imageType'));
  if (file.size > IMAGE_MAX_BYTES) {
    throw new RefusalError(readingRefusal('readingRefusal.document.imageSize', { size: (file.size / 1_000_000).toFixed(1) }));
  }
  return read(file, (reader) => reader.readAsDataURL(file));
}

function read(file: File, start: (reader: FileReader) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new RefusalError(readingRefusal('readingRefusal.document.unreadable', { name: file.name })));
    start(reader);
  });
}
