/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a planner orders by: row ids, article numbers, GTINs, status, successor and texts. */

import { shown, type Finding } from '../param/finding.js';
import { firstOf } from './findings.js';
import type { XProduct } from './xchange.js';

export const ROW_ID = /^(?!(?:true|false)$)[A-Za-z][A-Za-z0-9_]{0,255}$/;
/** A row of another package. */
export const OTHER_ROW = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\/[a-z0-9][a-z0-9-]*)+#(?!(?:true|false)$)[A-Za-z][A-Za-z0-9_]{0,255}$/;

/** The row id made from a product number: `WB-600` is `WB_600`, `4005176` is `r4005176`. */
export function rowIdOf(article: string): string {
  const id = article.replace(/[^A-Za-z0-9]+/g, '_');
  return /^[A-Za-z]/.test(id) ? id : `r${id}`;
}

/** GTIN-8, 12, 13 and 14, and GLN, end in a check digit. A number of zeros only would pass, and is none. */
export function hasCheckDigit(number: string): boolean {
  const sum = [...number].reverse().reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0 && /[1-9]/.test(number);
}

const isGtin = (number: string) => [8, 12, 13, 14].includes(number.length) && hasCheckDigit(number);

export interface Metadata {
  articleNumber: string;
  gtin: string | null;
  gln: string | null;
  status: 'active' | 'discontinued' | null;
  validFrom: string | null;
  validTo: string | null;
  name: Record<string, string> | null;
}

/** The metadata of one product, with every number of it that cannot be used. */
export function readMetadata(product: XProduct, fileLanguage: string | undefined): { metadata: Metadata; problems: Finding[]; notes: Finding[] } {
  const problems: Finding[] = [];
  const notes: Finding[] = [];
  const path = `${product.path}/ProductIdentification`;
  const [gtin, ...more] = product.gtins;
  for (const number of product.gtins) if (!isGtin(number)) problems.push({ code: 'gtin', path, message: `${number} is no GTIN: its length or its check digit is wrong` });
  if (product.validFrom !== undefined && product.validTo !== undefined && product.validTo < product.validFrom) notes.push({ code: 'dates', path, message: `the product ends on ${product.validTo}, before it starts on ${product.validFrom}` });
  if (more.length > 0) notes.push({ code: 'gtinMany', path, message: `the product has ${product.gtins.length} GTINs, a row holds one, and none is taken: ${firstOf(product.gtins)}` });
  if (product.gln !== undefined && !hasCheckDigit(product.gln)) problems.push({ code: 'gln', path, message: `${product.gln} is no GLN: its check digit is wrong` });
  if (product.article !== '' && product.article !== articleOf(product)) notes.push({ code: 'normalised', path, message: `${shown(product.article)} is stored in Unicode form NFC` });
  const status = product.status === undefined ? null : product.status === 'OBSOLETE' ? 'discontinued' : 'active';
  if (product.status === undefined) notes.push({ code: 'status', path, message: 'the file states no status' });
  else if (product.status !== 'ACTIVE' && product.status !== 'OBSOLETE') notes.push({ code: 'status', path, message: `the status ${product.status} is stored as active` });
  return {
    metadata: {
      articleNumber: articleOf(product),
      gtin: gtin !== undefined && more.length === 0 ? gtin : null,
      gln: product.gln ?? null,
      status,
      validFrom: product.validFrom ?? null,
      validTo: product.validTo ?? null,
      name: texts(product, fileLanguage, notes),
    },
    problems,
    notes,
  };
}

export function articleOf(product: XProduct): string {
  return product.article.normalize('NFC');
}

function texts(product: XProduct, fileLanguage: string | undefined, notes: Finding[]): Record<string, string> | null {
  const found: Record<string, string> = {};
  for (const { language = fileLanguage, text } of product.descriptions) {
    const path = `${product.path}/ProductDetails/ProductDescriptions`;
    if (language === undefined) notes.push({ code: 'text', path, message: `a description names no language and is left out: ${shown(text)}` });
    else if (Object.hasOwn(found, language)) notes.push({ code: 'text', path, message: `a second description in ${language} is left out: ${shown(text)}` });
    else found[language] = text.normalize('NFC');
  }
  return Object.keys(found).length > 0 ? found : null;
}

/** The products that share a key, for every key that more than one has. All of them are refused: none is the right one. */
export function shared<T>(items: readonly T[], keysOf: (item: T) => readonly string[]): Map<T, string> {
  const byKey = new Map<string, T[]>();
  for (const item of items) {
    for (const key of new Set(keysOf(item))) {
      const group = byKey.get(key);
      if (group) group.push(item);
      else byKey.set(key, [item]);
    }
  }
  return new Map([...byKey].filter(([, group]) => group.length > 1).flatMap(([key, group]) => group.map((item) => [item, key] as const)));
}

interface PlacedRow { row: string; package: string }

/** The successor cell: a row of this package, one of another package of this import or that the user named, or nothing with a reason. */
export function successorCell(product: XProduct, own: PlacedRow, rowOf: ReadonlyMap<string, PlacedRow>, given: ReadonlyMap<string, string>): { cell: string | null; note?: Finding } {
  const path = `${product.path}/ProductRelations`;
  const numbers = [...new Set(product.successors.map((s) => s.normalize('NFC')))];
  if (numbers.length === 0) return { cell: null };
  const left = (why: string) => ({ cell: null, note: { code: 'successor', path, message: `${why}, so the successor is left out` } });
  if (numbers.length > 1) return left(`the product has ${numbers.length} successors, and a row names one`);
  const number = numbers[0]!;
  const other = given.get(number);
  const place = rowOf.get(number);
  if (place && place.package === own.package && place.row === own.row) return left('the product names itself as its successor');
  const cell = place ? `${place.package === own.package ? '' : `${place.package}#`}${place.row}` : (other !== undefined && OTHER_ROW.test(other) ? other : undefined);
  return cell === undefined ? left(`the successor ${shown(number)} has no row in this import`) : { cell };
}
