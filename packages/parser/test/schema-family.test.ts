/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Direct coverage for `schema-family.ts`: `schemaFromIdentifier`, the IFC 4.4
 * draft diagnostic helper, and {@link detectSchemaVersion}'s last-resort scan,
 * which the ladder in `schema-version-detection.test.ts` reaches only through
 * its `IFC2X2` case. The shared Rust/TS vectors are in
 * `schema-version-parity-7691.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { parseSourceHeader } from '../src/source-header.js';
import { detectSchemaVersion, ifc4x4DraftIdentifier, schemaFromIdentifier } from '../src/schema-family.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('the last-resort schema scan folds ASCII only (#3284)', () => {
  it('a dotless i in header prose does not select a schema', () => {
    // `'ı'.toUpperCase()` is `'I'`, so uppercasing the whole header made
    // `ıFC5` in a description read as `IFC5`. This scan only runs when no
    // FILE_SCHEMA identifier resolved, and it is already a loose substring
    // match, but a fold ISO 10303-21 does not use is not one of the ways it is
    // allowed to be loose.
    const before =
      'ISO-10303-21;\nHEADER;\n' +
      "FILE_DESCRIPTION(('exported by ıFC5 Studio'),'2;1');\n" +
      'ENDSEC;\nDATA;\nENDSEC;\n';
    expect(detectSchemaVersion(enc(before), parseSourceHeader(enc(before)))).toBe('IFC4');

    // And INSIDE the token, which is the harder direction. Dropping a
    // non-ASCII character instead of passing it through joins the fragments
    // either side of it, so `IFCı5` would become `IFC5` -- a false match built
    // out of a character that was never part of the word. Folding correctly
    // and deleting incorrectly agree on the case above and disagree here.
    const inside =
      'ISO-10303-21;\nHEADER;\n' +
      "FILE_DESCRIPTION(('exported by IFCı5 Studio'),'2;1');\n" +
      'ENDSEC;\nDATA;\nENDSEC;\n';
    expect(detectSchemaVersion(enc(inside), parseSourceHeader(enc(inside)))).toBe('IFC4');
  });

  it('lower-case prose still resolves, which is what the fold is FOR', () => {
    // The other two cases here pass even if `asciiUpper` folds nothing: one
    // asserts the IFC4 default, and the other feeds input that is already
    // upper-case. This is the one that dies if the fold stops folding, and it
    // is the direction the doc comment promises -- every file that resolved
    // before keeps resolving the same way.
    const text =
      'ISO-10303-21;\nHEADER;\n' +
      "FILE_DESCRIPTION(('exported by acme ifc4x3 exporter'),'2;1');\n" +
      'ENDSEC;\nDATA;\nENDSEC;\n';
    expect(detectSchemaVersion(enc(text), parseSourceHeader(enc(text)))).toBe('IFC4X3');
  });

  it('still finds a real identifier in the same position', () => {
    const text =
      'ISO-10303-21;\nHEADER;\n' +
      "FILE_DESCRIPTION(('exported by IFC5 Studio'),'2;1');\n" +
      'ENDSEC;\nDATA;\nENDSEC;\n';
    expect(detectSchemaVersion(enc(text), parseSourceHeader(enc(text)))).toBe('IFC5');
  });
});

describe('schemaFromIdentifier reads IFC 4.4 drafts as IFC4X3', () => {
  it('maps each identifier to its family', () => {
    expect(schemaFromIdentifier('IFC4X4_DEV_20250101')).toBe('IFC4X3');
    expect(schemaFromIdentifier(' ifc4x4_preview_20251120 ')).toBe('IFC4X3');
    expect(schemaFromIdentifier('IFC4X3_ADD2')).toBe('IFC4X3');
    expect(schemaFromIdentifier('IFC4X1')).toBe('IFC4');
    expect(schemaFromIdentifier('IFC4X2')).toBe('IFC4');
    expect(schemaFromIdentifier('IFC2X2_FINAL')).toBeUndefined();
  });

  it('names the draft identifier only when it is the one that chose the family', () => {
    const header = (ids: string) => parseSourceHeader(new TextEncoder().encode(
      `ISO-10303-21;HEADER;FILE_SCHEMA((${ids}));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;`,
    ));
    expect(ifc4x4DraftIdentifier(header("'IFC4X4_DEV_20250101'"))).toBe('IFC4X4_DEV_20250101');
    expect(ifc4x4DraftIdentifier(header("'X','IFC4X4_PREVIEW_20251120'"))).toBe('IFC4X4_PREVIEW_20251120');
    expect(ifc4x4DraftIdentifier(header("'IFC4X3_ADD2','IFC4X4_DEV_20250101'"))).toBeUndefined();
    expect(ifc4x4DraftIdentifier(undefined)).toBeUndefined();
  });
});
