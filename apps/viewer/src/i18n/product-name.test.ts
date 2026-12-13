/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The product is "IFClite" wherever a person reads its name. The lowercase
 * `ifc-lite` stays only where it is something to type or a code name: a
 * package (`@ifc-lite/…`, `ifc-lite/mcp`), a CLI command (`ifc-lite ext …`,
 * `npx …`), a domain, or the few keys listed below with their reason. This
 * scans every English UI catalogue and the translated catalogues so a new
 * string cannot bring the old spelling back.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mergeEnglishEntries } from './__tests__/merge-english';
import { isCatalogueRecord } from './catalogue-problems';
import de from './locales/de';
import fr from './locales/fr';
import itCatalogue from './locales/it';
import ru from './locales/ru';

const CATALOGUES = new URL('./catalogues/', import.meta.url);

/** Keys whose `ifc-lite` is a value to type or a configured name, not the product's name. */
const ALLOWED = new Map<string, string>([
  ['chatByok.keyModal.walkthroughStep2CodeName', 'the name to give the new API key, typed by the user'],
  ['agentBridge.dialog.start', 'the MCP server entry named "ifc-lite" in an agent config'],
  ['agentBridge.failure.unreachable', 'the MCP server entry named "ifc-lite" in an agent config'],
]);

/** Hyphenated or space-separated product names, excluding package paths, scopes, and CLI commands. */
const PRODUCT_NAME = /(?<![@\w/.-])ifc[-\s]+lite(?![\w/.-]| ext\b)/i;

async function loadEnglishCatalogues(): Promise<Record<string, unknown>> {
  const english: Record<string, unknown> = {};
  for (const file of readdirSync(CATALOGUES).filter((name) => name.endsWith('.en.ts')).sort()) {
    const module: Record<string, unknown> = await import(new URL(file, CATALOGUES).href);
    const catalogues = Object.values(module).filter(isCatalogueRecord);
    assert.ok(catalogues.length > 0, `${file}: expected an exported English catalogue`);
    for (const catalogue of catalogues) mergeEnglishEntries(english, catalogue, file);
  }
  return english;
}

const english = await loadEnglishCatalogues();

function findOffenders(locale: string, catalogue: Record<string, unknown>): string[] {
  const offenders: string[] = [];
  for (const [key, value] of Object.entries(catalogue)) {
    if (ALLOWED.has(key)) continue;
    const path = `${locale}:${key}`;
    const variants = isCatalogueRecord(value)
      ? Object.entries(value).map(([form, text]) => [`${path}.${form}`, text] as const)
      : [[path, value] as const];
    for (const [variant, text] of variants) {
      assert.ok(typeof text === 'string', `${variant}: expected a string`);
      // A command line inside the value (npx, a CLI call) may name the package.
      const prose = text.replace(/npx [^'"`\s]+/g, '').replace(/`[^`]*`/g, '');
      if (PRODUCT_NAME.test(prose)) offenders.push(variant);
    }
  }
  return offenders;
}

describe('the product name in UI strings', () => {
  it('reads "IFClite" outside code names in all five locales', () => {
    const catalogues = { en: english, de, fr, it: itCatalogue, ru };
    const offenders = Object.entries(catalogues).flatMap(([locale, catalogue]) => findOffenders(locale, catalogue));
    assert.deepEqual(offenders, [], 'spell the product "IFClite" in these strings');
  });

  it('reports old spellings in English and German, including individual plural forms', () => {
    for (const [locale, catalogue] of Object.entries({ en: english, de })) {
      const key = 'extensionsPanels.privacyPanel.storeBody1';
      const variants = { one: 'IFC Lite', other: 'ifc lite' };
      assert.deepEqual(findOffenders(locale, { ...catalogue, [key]: variants }), [
        `${locale}:${key}.one`, `${locale}:${key}.other`,
      ]);
      assert.deepEqual(findOffenders(locale, { ...catalogue, [key]: 'ifc-lite' }), [`${locale}:${key}`]);
    }
  });

  it('every listed code-name key still exists', () => {
    for (const key of ALLOWED.keys()) assert.ok(Object.hasOwn(english, key), key);
  });
});
