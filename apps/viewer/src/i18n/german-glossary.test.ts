/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The German catalogue keeps the rules in `locales/de/GLOSSARY.md`:
 *
 * - it addresses no one (no "Sie", no "du");
 * - each concept has one German term, chosen against the English source of
 *   the same key ("elements" is "Bauteile", "evidence" is "Nachweise", …).
 *
 * The strings that legitimately break a pattern are listed below with their
 * reason, so a new string cannot slip a retired variant back in unnoticed.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const I18N = new URL('./', import.meta.url).pathname;

/** Top-level `'key': value` entries of a catalogue module (a plural object stays with its key). */
function entries(source: string): Map<string, string> {
  const out = new Map<string, string>();
  const keys = [...source.matchAll(/^ {2}(['"])([\w.-]+)\1\s*:/gm)];
  keys.forEach((match, i) => {
    const end = i + 1 < keys.length ? keys[i + 1].index : source.length;
    out.set(match[2], source.slice(match.index + match[0].length, end));
  });
  return out;
}

function catalogue(dir: string, filter: (file: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of readdirSync(I18N + dir).filter(filter)) {
    for (const [key, value] of entries(readFileSync(`${I18N}${dir}/${file}`, 'utf8'))) out.set(key, value);
  }
  return out;
}

const EN = catalogue('catalogues', (f) => f.endsWith('.en.ts'));
const DE = catalogue('locales/de', (f) => f.endsWith('.ts'));

/** "Sie"/"Ihre" meaning they/it/their, pointing back to a noun, not at the reader. */
const PRONOUN_KEYS = new Map<string, string>([
  ['bcfDrafts.publish.uncertainGuidance', 'Sie = the write operations'],
  ['copyArray.unattachedTops', 'Ihre = the copies\''],
  ['flowPanel.publish.reason.nothingPending', 'Sie = the edits'],
  ['manualValidation.error.corruptRecent', 'Sie = the checklist file'],
  ['measure.quantities.rescaledVolume', 'Ihre = the elements\''],
  ['reviewWorkspace.decision.unsaved', 'Sie = the decision'],
  ['roomTool.update.skipped', 'Sie = the selected rooms'],
  ['semanticAssist.unresolvedScope', 'Sie = the check'],
  ['storeyManager.notice.stairNotRefit', 'Sie = the stairs'],
  ['storeyManager.notice.wallAttachmentUnresolved', 'Ihre = the walls\''],
  ['storeyManager.notice.wallNotResized', 'Sie = the walls'],
  ['trimExtend.refused.boundaryShort', 'Sie = the boundary'],
]);
const ADDRESS = /\b(Sie|Ihnen|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres|du|dich|dir|dein|deine|deinen|deinem|deiner|deines)\b/;

/** English term → the German variants it must not take. */
const TERMS: ReadonlyArray<[string, RegExp, RegExp]> = [
  ['element', /\belements?\b/i, /\b(Element|Elemente|Elementen|Elements|Entität|Entitäten|Objekt|Objekte|Objekten)\b/],
  ['clash detection', /clash detection/i, /Kollisionserkennung|Konflikterkennung/],
  ['evidence', /\bevidence\b/i, /\b(Beleg|Belege|Belegen|Beweis|Beweise)\b/],
  ['panel', /\bpanels?\b/i, /\b(Panel|Panels|Bedienfeld|Bedienfelder|Bedienfeldern)\b/],
  ['shared session', /shared session/i, /(gemeinsame|freigegebene)[nrms]? Sitzung/],
];

/** Strings whose flagged German word translates a different English word in the same string. */
const TERM_KEYS = new Map<string, string>([
  ['clashTools.settings.duplicateToleranceHint', '"dasselbe Objekt" translates "the same object"; the elements are Bauteile'],
  ['commandPalette.paths.properties', '"Entität auswählen" translates "Select entity"; the elements are Bauteile'],
  ['mcp.playgroundChat.starterPrompt5', '"Entitäten" translates "entities"; the elements are Bauteile'],
  ['structuralDerive.hint', '"abgeleitete Element" translates "derived item"; the physical element is a Bauteil'],
  ['zonesPanel.writeBack.emitZonesTitle', '"IfcSpatialZone-Entitäten" translates "IfcSpatialZone entities"; the elements are Bauteile'],
]);

describe('German catalogue: GLOSSARY.md', () => {
  it('found the catalogues', () => {
    assert.ok(EN.size > 5000 && DE.size > 5000, `${EN.size} English, ${DE.size} German strings`);
  });

  it('addresses no one', () => {
    const found = [...DE].filter(([key, value]) => !PRONOUN_KEYS.has(key) && ADDRESS.test(value)).map(([key]) => key);
    assert.deepEqual(found, [], 'rewrite these impersonally (or, for a they/it pronoun, list the key with its reason)');
  });

  it('uses one term per concept, against the English source', () => {
    const found: string[] = [];
    for (const [key, value] of DE) {
      const english = EN.get(key);
      if (!english || TERM_KEYS.has(key)) continue;
      for (const [term, inEnglish, retired] of TERMS) {
        if (inEnglish.test(english) && retired.test(value)) found.push(`${key} (${term})`);
      }
    }
    assert.deepEqual(found, [], 'use the glossary term for these');
  });

  it('every listed exception still exists and still needs its exception', () => {
    for (const key of PRONOUN_KEYS.keys()) assert.ok(ADDRESS.test(DE.get(key) ?? ''), `${key} no longer needs its pronoun exception`);
    for (const key of TERM_KEYS.keys()) {
      const english = EN.get(key) ?? '';
      const value = DE.get(key) ?? '';
      assert.ok(TERMS.some(([, e, d]) => e.test(english) && d.test(value)), `${key} no longer needs its term exception`);
    }
  });
});
