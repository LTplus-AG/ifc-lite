/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP export round-trip fidelity tests.
 *
 * Contract under test: `StepExporter.export()` without mutations is a
 * FULL-MODEL pass-through — it re-emits every entity line verbatim from the
 * source buffer (same expressIds, same attribute text) and only regenerates
 * the ISO-10303-21 header. So a parse → export → re-parse cycle must
 * preserve the complete model: per-type entity counts, GlobalIds, property
 * sets, and units. One exception: an IFC2X3 product sharing an object
 * placement gets its own copy, written after the last record, since IFC2X3
 * places one product per placement (#9209). (Schema CONVERSION and mutation application are separate
 * code paths covered by step-exporter.test.ts / schema-converter.test.ts;
 * here we always export to the source schema so no conversion runs.)
 *
 * All comparisons are set/count based — byte equality is intentionally NOT
 * asserted because header text and line ordering may legitimately differ.
 */

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { IfcParser, asSourceBytes, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter, exportToStep } from './step-exporter.js';

const MODELS_DIR = resolve(__dirname, '../../../tests/models');

// Small (< 1 MB) real-world fixtures covering IFC2X3 and IFC4. Fixtures are
// fetched on demand via `pnpm fixtures` (AGENTS.md §9); skip cleanly when
// they aren't on disk so a fresh checkout doesn't crash with ENOENT.
const FIXTURES = [
  {
    name: 'various/test.ifc',
    schema: 'IFC2X3' as const,
    lengthUnitScale: 1, // metres
    hasPsets: false,
    // The building and storey share the site's #3: each gets a copy (#9209).
    placementCopies: 2,
  },
  {
    name: 'buildingsmart/wall-with-opening-and-window.ifc',
    schema: 'IFC4' as const,
    lengthUnitScale: 0.001, // millimetres
    hasPsets: true,
    placementCopies: 0,
  },
  {
    name: 'buildingsmart/basin-tessellation.ifc',
    schema: 'IFC4' as const,
    lengthUnitScale: 0.001, // millimetres
    hasPsets: false,
    placementCopies: 0,
  },
];

const FIXTURES_AVAILABLE = FIXTURES.every((f) => existsSync(resolve(MODELS_DIR, f.name)));

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

async function parseFixture(name: string): Promise<IfcDataStore> {
  const parser = new IfcParser();
  return parser.parseColumnar(toArrayBuffer(readFileSync(resolve(MODELS_DIR, name))));
}

async function roundTrip(store: IfcDataStore): Promise<IfcDataStore> {
  // Export to the SOURCE schema so the pass-through path runs (no conversion).
  const result = new StepExporter(store).export({ schema: store.schemaVersion });
  const parser = new IfcParser();
  return parser.parseColumnar(toArrayBuffer(Buffer.from(result.content)));
}

/** Per-IFC-type entity counts, e.g. { IFCWALL: 2, IFCSLAB: 1, ... } */
function typeCounts(store: IfcDataStore): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [type, ids] of store.entityIndex.byType) {
    counts[type] = ids.length;
  }
  return counts;
}

/** All non-empty GlobalIds in the entity table. */
function globalIdSet(store: IfcDataStore): Set<string> {
  const out = new Set<string>();
  const { entities, strings } = store;
  for (let i = 0; i < entities.count; i++) {
    const globalId = strings.get(entities.globalId[i]);
    if (globalId) out.add(globalId);
  }
  return out;
}

/**
 * Canonical pset snapshot per entity: expressId -> sorted
 * [psetName, propName, value] triples. ExpressIds are stable across the
 * round-trip because the exporter re-emits original entity lines.
 */
function psetSnapshot(store: IfcDataStore): Map<number, string> {
  const out = new Map<number, string>();
  const { entities } = store;
  for (let i = 0; i < entities.count; i++) {
    const expressId = entities.expressId[i];
    const psets = store.getProperties(expressId);
    if (!psets.length) continue;
    const triples: Array<[string, string, unknown]> = [];
    for (const pset of psets) {
      for (const prop of pset.properties) {
        triples.push([pset.name, prop.name, prop.value]);
      }
    }
    triples.sort((a, b) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`));
    out.set(expressId, JSON.stringify(triples));
  }
  return out;
}

describe.skipIf(!FIXTURES_AVAILABLE)('STEP export round-trip fidelity', () => {
  for (const fixture of FIXTURES) {
    describe(fixture.name, () => {
      it('preserves schema version and per-type entity counts', async () => {
        const original = await parseFixture(fixture.name);
        expect(original.schemaVersion).toBe(fixture.schema);

        const reparsed = await roundTrip(original);

        expect(reparsed.schemaVersion).toBe(original.schemaVersion);
        expect(reparsed.entityCount).toBe(original.entityCount + fixture.placementCopies);
        // Full per-type map equality: catches both dropped entities and
        // entities whose type token got mangled on export.
        const expected = typeCounts(original);
        if (fixture.placementCopies) expected.IFCLOCALPLACEMENT += fixture.placementCopies;
        expect(typeCounts(reparsed)).toEqual(expected);
      });

      it('preserves the GlobalId set', async () => {
        const original = await parseFixture(fixture.name);
        const reparsed = await roundTrip(original);

        const originalIds = globalIdSet(original);
        // Guard against a vacuous pass on a fixture with no rooted entities.
        expect(originalIds.size).toBeGreaterThan(0);
        expect(globalIdSet(reparsed)).toEqual(originalIds);
      });

      it('preserves property sets (names and values) per entity', async () => {
        const original = await parseFixture(fixture.name);
        const reparsed = await roundTrip(original);

        const before = psetSnapshot(original);
        const after = psetSnapshot(reparsed);

        if (fixture.hasPsets) {
          // Guard: this fixture is the one exercising real pset content.
          expect(before.size).toBeGreaterThan(0);
        }
        expect(after.size).toBe(before.size);
        for (const [expressId, snapshot] of before) {
          expect(after.get(expressId), `psets of #${expressId}`).toBe(snapshot);
        }
      });

      it('preserves project units', async () => {
        const original = await parseFixture(fixture.name);
        const reparsed = await roundTrip(original);

        // Known absolute value guards against a units regression that
        // breaks both parses identically.
        expect(original.lengthUnitScale).toBe(fixture.lengthUnitScale);
        expect(reparsed.lengthUnitScale).toBe(original.lengthUnitScale);

        // Unit entities themselves must survive verbatim.
        const unitTypes = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCUNITASSIGNMENT'];
        for (const type of unitTypes) {
          expect(
            reparsed.entityIndex.byType.get(type)?.length ?? 0,
            `${type} count`,
          ).toBe(original.entityIndex.byType.get(type)?.length ?? 0);
        }
      });

      it('re-exports geometry entity references intact (export of re-parse is stable)', async () => {
        // Second-generation check: exporting the re-parsed model again must
        // produce the same DATA section content (the pass-through is
        // idempotent). This catches mangled entity refs that still happen
        // to re-parse without error.
        const original = await parseFixture(fixture.name);
        const gen1 = new StepExporter(original).export({ schema: original.schemaVersion });
        const reparsed = await roundTrip(original);
        const gen2 = new StepExporter(reparsed).export({ schema: reparsed.schemaVersion });

        const dataSection = (bytes: Uint8Array) => {
          const text = new TextDecoder().decode(bytes);
          return text.slice(text.indexOf('DATA;'));
        };
        expect(dataSection(gen2.content)).toBe(dataSection(gen1.content));
      });
    });
  }
});

// The `exportToStep()` convenience wrapper is the public one-call round-trip
// path. It used to hardcode `schema: 'IFC4'` as its default, so a caller who
// omitted `schema` silently schema-CONVERTED every non-IFC4 model: an IFC2X3
// or IFC4X3 file came back out under a `FILE_SCHEMA(('IFC4'))` header — the
// wrong schema token, and an invalid file wherever the source used
// schema-specific entities (e.g. AB22's IFC4X3 IfcRoad / IfcCourse /
// IfcPavement have no IFC4 equivalent). The wrapper must default to the SOURCE
// schema, matching `StepExporter.export()`'s own fallback and the
// `?? store.schemaVersion ?? 'IFC4'` every internal caller already spells out.
const SCHEMA_FIXTURES = [
  { name: 'various/test.ifc', schema: 'IFC2X3', token: 'IFC2X3', placementCopies: 2 },
  { name: 'AB22.ifc', schema: 'IFC4X3', token: 'IFC4X3_RC4', placementCopies: 0 },
] as const;
const SCHEMA_FIXTURES_AVAILABLE = SCHEMA_FIXTURES.every((f) =>
  existsSync(resolve(MODELS_DIR, f.name)),
);

function fileSchemaToken(step: string): string | undefined {
  // FILE_SCHEMA(('IFC4X3_RC4')); -> IFC4X3_RC4
  return step.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/)?.[1];
}

describe.skipIf(!SCHEMA_FIXTURES_AVAILABLE)('exportToStep default schema fidelity', () => {
  for (const fixture of SCHEMA_FIXTURES) {
    it(`preserves the source ${fixture.schema} schema when no schema option is given (${fixture.name})`, async () => {
      const original = await parseFixture(fixture.name);
      expect(original.schemaVersion).toBe(fixture.schema);

      // No `schema` option: the default must NOT force conversion to IFC4.
      const step = exportToStep(original);
      expect(fileSchemaToken(step)).toBe(fixture.token);

      const store = await new IfcParser().parseColumnar(
        new TextEncoder().encode(step).buffer as ArrayBuffer,
      );
      expect(store.schemaVersion).toBe(fixture.schema);
      // The whole model must still be present (no entities lost to a
      // spurious cross-schema conversion pass).
      expect(store.entityCount).toBe(original.entityCount + fixture.placementCopies);
    });
  }

  it('still honors an EXPLICIT schema override (conversion path is unchanged)', async () => {
    const original = await parseFixture('various/test.ifc');
    expect(original.schemaVersion).toBe('IFC2X3');
    // Control: an explicit target still converts, proving the fix only moved
    // the DEFAULT and did not disable the conversion path.
    const step = exportToStep(original, { schema: 'IFC4' });
    expect(fileSchemaToken(step)).toBe('IFC4');
  });
});


describe('whole-source STEP saves', () => {
  it.skipIf(!existsSync(resolve(MODELS_DIR, 'various/test.ifc')))(
    'copies the IFC2X3 source byte-for-byte, including shared placements and header',
    async () => {
      const store = await parseFixture('various/test.ifc');
      const exporter = new StepExporter(store);
      const options = { schema: store.schemaVersion, preserveSource: true };
      const original = readFileSync(resolve(MODELS_DIR, 'various/test.ifc'));
      const result = exporter.export(options);
      expect(Buffer.compare(result.content, original)).toBe(0);
      result.content[0] = 0;
      expect(Buffer.compare((await exporter.exportAsync(options)).content, original)).toBe(0);
      expect(Buffer.from(exporter.export({ ...options, description: 'Explicit override' }).content).toString('utf8')).toContain('Explicit override');
    },
  );

  function source(owners: string): string {
    return [
      '\uFEFFISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('Original'),'2;1');",
      "FILE_NAME('source.ifc','2026-12-01T00:00:00',(''),(''),'Authoring tool','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#20=IFCWALL('0AAAAAAAAAAAAAAAAAAAAA',$,'First',$,$,$,$,$,.NOTDEFINED.);",
      "#21=IFCWALL('0BAAAAAAAAAAAAAAAAAAAA',$,'Second',$,$,$,$,$,.NOTDEFINED.);",
      "#4=IFCRELDEFINESBYPROPERTIES('0CAAAAAAAAAAAAAAAAAAAA',$,$,$,(" + owners + "),#3);",
      "#3=IFCPROPERTYSET('0DAAAAAAAAAAAAAAAAAAAA',$,'Pset_Test',$,(#1,#2));",
      "/* original float spelling */ #2=IFCPROPERTYSINGLEVALUE('Other',$,IFCREAL(1.234567890123456789),$);",
      "#1=IFCPROPERTYSINGLEVALUE('Label','Preserve description', IFCLABEL('Before') ,$);",
      'ENDSEC;', 'END-ISO-10303-21;', '',
    ].join('\r\n');
  }

  async function edit(input: string | Uint8Array, atomic = false, timeStamp?: string, useSab = false) {
    const raw = Buffer.from(input);
    const parsed = await new IfcParser().parseColumnar(toArrayBuffer(raw), { deferPropertyAtomIndex: true });
    let store: IfcDataStore = parsed;
    if (useSab) {
      const sab = new SharedArrayBuffer(raw.byteLength);
      new Uint8Array(sab).set(raw);
      store = { ...parsed, source: asSourceBytes(new Uint8Array(sab)) };
    }
    const view = new MutablePropertyView(null, 'source-save');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    if (atomic) {
      view.prepareAtomic((draft) => {
        draft.setProperty(20, 'Pset_Test', 'Label', 'After', PropertyValueType.Label);
        draft.setProperty(20, 'Pset_Test', 'Other', 'X', PropertyValueType.Text);
      }).commit();
    } else {
      view.setProperty(20, 'Pset_Test', 'Label', 'After', PropertyValueType.Label);
    }
    return new StepExporter(store, view).export({ schema: 'IFC4', preserveSource: true, timeStamp });
  }

  const text = (r: { content: Uint8Array }) => Buffer.from(r.content).toString('utf8');

  it('clears a null List edit in place without losing the property id or description', async () => {
    const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(source('#20'))), { deferPropertyAtomIndex: true });
    const view = new MutablePropertyView(null, 'source-save');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    view.setProperty(20, 'Pset_Test', 'Label', null, PropertyValueType.List);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', preserveSource: true });
    expect(text(result)).toContain("#1=IFCPROPERTYSINGLEVALUE('Label','Preserve description', $ ,$);");
    expect(result.stats.newEntityCount).toBe(0);
  });

  it('replaces only FILE_NAME timestamp and NominalValue bytes, retaining id, CRLF, BOM and record order', async () => {
    const original = source('#20');
    const result = await edit(original);
    const output = text(result);
    const stamped = output.match(/FILE_NAME\('source\.ifc','(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})',/)?.[1];
    expect(stamped).toBeDefined();
    expect(stamped).not.toBe('2026-12-01T00:00:00');
    expect(output).toBe(original.replace('2026-12-01T00:00:00', stamped!).replace("'Before'", "'After'"));
    expect(result.stats.newEntityCount).toBe(0);
    expect(result.stats.modifiedEntityCount).toBe(1);
    const expectedPinned = original.replace('2026-12-01T00:00:00', '2027-01-02T03:04:05').replace("'Before'", "'After'");
    expect(text(await edit(original, false, '2027-01-02T03:04:05'))).toBe(expectedPinned);
    const commentedTs = original.replace("'2026-12-01T00:00:00'", "/* ' */ '/*2026'");
    expect(text(await edit(commentedTs, false, '2027-01-02T03:04:05'))).toBe(commentedTs.replace("'/*2026'", "'2027-01-02T03:04:05'").replace("'Before'", "'After'"));
    const commentedVal = original.replace("IFCLABEL('Before')", "/* keep */ IFCLABEL( /* a */ 'Before' /* b */ ) /* tail */");
    expect(text(await edit(commentedVal, false, '2027-01-02T03:04:05'))).toBe(commentedVal.replace('2026-12-01T00:00:00', '2027-01-02T03:04:05').replace("'Before'", "'After'"));
    const NodeDecoder = globalThis.TextDecoder;
    globalThis.TextDecoder = class extends NodeDecoder { override decode(input?: AllowSharedBufferSource, options?: TextDecodeOptions): string { if (input && ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer) throw new TypeError('SAB rejected'); return super.decode(input, options); } };
    try { expect(text(await edit(original, false, '2027-01-02T03:04:05', true))).toBe(expectedPinned); } finally { globalThis.TextDecoder = NodeDecoder; }
  });

  const stamp = '2027-01-02T03:04:05';
  const withHeader = (description: string, author: string, organization: string, name = 'source.ifc') => source('#20')
    .replace("(('Original'),'2;1')", () => `(${description},'2;1')`)
    .replace("'source.ifc','2026-12-01T00:00:00',(''),('')", () => `'${name}','2026-12-01T00:00:00',${author},${organization}`);
  const edited = (input: string) => input.replace('2026-12-01T00:00:00', stamp).replace("'Before'", "'After'");

  it.each([
    ['author', ["('a')", '()', "('o')"], ["('a')", "('')", "('o')"]],
    ['organization', ["('a')", "('p')", '()'], ["('a')", "('p')", "('')"]],
    ['author and organization', ["('a')", '()', '()'], ["('a')", "('')", "('')"]],
    ['the description', ['()', "('p')", "('o')"], ["('')", "('p')", "('o')"]],
    ['all three', ['()', '()', '()'], ["('')", "('')", "('')"]],
    ['lists with spaces, a line break or a comment', ['( )', '(\r\n)', ' /* a ( */ (/* ) */) '], ["('' )", "(''\r\n)", " /* a ( */ (''/* ) */) "]],
  ])('an edit fills an empty header list and nothing else: %s', async (_name, before, after) => {
    const [from, to] = [before, after].map(([description, author, organization]) => withHeader(description, author, organization, 'Größe 日本 𝄞.ifc'));
    const result = await edit(from, false, stamp);
    expect(text(result)).toBe(edited(to));
    expect(result.stats.newEntityCount).toBe(0);
  });

  it.each([
    ['unset values', '$', '$', '$'],
    ['texts instead of lists', "'a'", "'p'", "''"],
    ['lists with a text', "('')", "('p','q')", "( 'o' )"],
    ['a list in a list', '(())', '(())', "((''))"],
  ])('an edit leaves other header values as they are: %s', async (_name, description, author, organization) => {
    const original = withHeader(description, author, organization);
    expect(text(await edit(original, false, stamp))).toBe(edited(original));
  });

  it('leaves an empty list behind bytes that are not UTF-8 as it is', async () => {
    const original = withHeader("('a')", "('M\u00fcller')", '()').replace('\uFEFF', '');
    const result = await edit(Buffer.from(original, 'latin1'), false, stamp);
    expect(Buffer.from(result.content).toString('latin1')).toBe(edited(original));
  });

  it('copies empty header lists unchanged when nothing was edited', async () => {
    const original = withHeader('()', '()', '( /* none */ )');
    const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(original)));
    expect(text(new StepExporter(store).export({ schema: 'IFC4', preserveSource: true }))).toBe(original);
  });

  it('delivers a type-only write alongside a value edit in the first atomic transaction', async () => {
    const output = text(await edit(source('#20').replace('IFCREAL(1.234567890123456789)', "IFCLABEL('X')"), true));
    expect(output).toContain("IFCLABEL('After')");
    expect(output).toContain("IFCTEXT('X')");
  });

  it('handles missing and case-insensitive Part 21 terminators', async () => {
    const missing = source('#20').replace('END-ISO-10303-21;', '');
    const missingStore = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(missing)));
    expect(text(new StepExporter(missingStore).export({ schema: 'IFC4', preserveSource: true }))).toContain('END-ISO-10303-21;');
    const lower = source('#20').replace('ENDSEC;\r\nEND-ISO-10303-21;', 'endsec;\r\nend-iso-10303-21;');
    const lowerStore = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(lower)));
    expect(text(new StepExporter(lowerStore).export({ schema: 'IFC4', preserveSource: true }))).toBe(lower);
  });

  const viewFor = (store: IfcDataStore, id: string) => { const v = new MutablePropertyView(null, id); v.setOnDemandExtractor((eid) => extractPropertiesOnDemand(store, eid)); return v; };

  it('preserves mixed casing and spacing around non-string scalar selects when only the value changes', async () => {
    const original = source('#20').replace("IFCLABEL('Before')", 'IfcBoolean( .T. )');
    const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(original)), { deferPropertyAtomIndex: true });
    const view = viewFor(store, 'source-save-bool');
    view.setProperty(20, 'Pset_Test', 'Label', false, PropertyValueType.Boolean);
    const result = new StepExporter(store, view).export({ schema: 'IFC4', preserveSource: true, timeStamp: '2027-01-02T03:04:05' });
    expect(text(result)).toBe(original.replace('2026-12-01T00:00:00', '2027-01-02T03:04:05').replace('.T.', '.F.'));
    expect(result.stats).toMatchObject({ newEntityCount: 0, modifiedEntityCount: 1 });
  });

  it('copies a shared property set so a neighboring occurrence keeps its value', async () => {
    const parsed = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from((await edit(source('#20,#21'))).content)));
    const readLabel = (id: number) => extractPropertiesOnDemand(parsed, id).find((p) => p.name === 'Pset_Test')?.properties.find((p) => p.name === 'Label')?.value;
    expect([readLabel(20), readLabel(21)]).toEqual(['After', 'Before']);
  });

  it('preserveSource: prefer keeps source bytes when eligible and applies fallback header on rewrite', async () => {
    const original = source('#20');
    const store = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(original)), { deferPropertyAtomIndex: true });
    expect(text(new StepExporter(store).export({ schema: 'IFC4', preserveSource: 'prefer', description: 'Fallback', application: 'ifc-lite' }))).toBe(original);
    expect(text(new StepExporter(store).export({ schema: 'IFC4', preserveSource: 'prefer', description: 'Fallback', author: 'Explicit Author' }))).toContain('Explicit Author');
    const sharedStore = await new IfcParser().parseColumnar(toArrayBuffer(Buffer.from(source('#20,#21'))), { deferPropertyAtomIndex: true });
    const sharedView = viewFor(sharedStore, 'prefer-shared');
    sharedView.setProperty(20, 'Pset_Test', 'Label', 'After', PropertyValueType.Label);
    expect(text(new StepExporter(sharedStore, sharedView).export({ schema: 'IFC4', preserveSource: 'prefer', description: 'Fallback on shared pset', application: 'ifc-lite' }))).toContain('Fallback on shared pset');
    const newPropView = viewFor(store, 'prefer-new');
    newPropView.setProperty(20, 'Pset_New', 'Added', '1', PropertyValueType.Label);
    expect(text(new StepExporter(store, newPropView).export({ schema: 'IFC4', preserveSource: 'prefer', description: 'Fallback on new property', application: 'ifc-lite' }))).toContain('Fallback on new property');
  });
});
