/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * TypeScript half of the mutation-log STEP parity pin (#5941). The Rust half is
 * `rust/export/tests/step_log_parity.rs` (`ifc_lite_export::export_step_with_log`);
 * both read `rust/export/tests/fixtures/step_log_parity_vectors.json`.
 *
 * This half checks that the fixture's `expected` files ARE what `StepExporter`
 * writes for each log, replayed the way a host replays one: `importMutations`
 * into a `MutablePropertyView` wired like the viewer's
 * (`apps/viewer/src/utils/configureMutationView.ts`). The Rust half checks its
 * writer produces the same bytes. A change to this exporter's output fails here
 * first, and the fixture must be regenerated from this exporter, not edited to
 * match either side.
 *
 * Generated GlobalIds are the one difference by design: this exporter draws
 * them at random, the Rust writer derives them. Both halves replace the GlobalId
 * of every record above the source's highest express id with `<GUID>`, unless
 * it is one of the source's: a regenerated set keeps the GlobalId of the one it
 * replaces in both writers (#12616).
 */

import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  IfcParser,
  extractPredefinedPropertySetNames,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { MutablePropertyView, type NewEntity } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';
import { MergedExporter, type MergeModelInput } from './merged-exporter.js';

interface Case {
  name: string;
  why: string;
  source: string;
  schema?: StepExportOptions['schema'];
  bindAttributeSource?: boolean;
  log: { mutations: unknown[]; newEntities?: NewEntity[]; georefMutations?: StepExportOptions['georefMutations'] };
  expected: string[];
  wholeWarnings?: string[];
  warnings?: string[];
}

interface MergedCase {
  name: string;
  why: string;
  schema?: StepExportOptions['schema'];
  unitReconciliation?: 'auto' | 'normalize' | 'assume-shared';
  models: Array<{ source: string; log: Case['log'] }>;
  expected: string[];
  /** Every warning about one of the models, sorted (#14870). */
  warnings?: string[];
}

// NOT guarded by existsSync: a missing fixture means the pin is not enforced.
const fixturePath = fileURLToPath(
  new URL('../../../rust/export/tests/fixtures/step_log_parity_vectors.json', import.meta.url),
);
interface RefusedCase {
  name: string;
  why: string;
  source: string;
  skipped: number;
  error: string;
  log: Case['log'];
}

const fixture: {
  timeStamp: string;
  sources: Record<string, string[]>;
  cases: Case[];
  mergedCases: MergedCase[];
  refusedCases: RefusedCase[];
  refusedByBothCases: Array<{ name: string; why: string; source: string; error: string; log: Case['log'] }>;
} = JSON.parse(readFileSync(fixturePath, 'utf8'));

async function parse(text: string): Promise<IfcDataStore> {
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
}

/**
 * The viewer's wiring (`configureMutationView`): the property base is read
 * through the view itself, so a set or member the session renamed, re-listed
 * or deleted reads as it now stands (#14048), and the predefined sets
 * (`IfcDoorLiningProperties` and kin) are named for the read-only guard.
 * Quantities stay read from the source, as both writers export them.
 */
function configure(view: MutablePropertyView, store: IfcDataStore): void {
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  view.setPredefinedSetNames((id, occurrenceId, current = view) => extractPredefinedPropertySetNames(store, id, current, occurrenceId));
  view.setQuantityExtractor((id: number) => extractQuantitiesOnDemand(store, id));
}

/** A generated record keeps a GlobalId from the source when it replaces that record (#12616); any other is `<GUID>`. */
function normalise(lines: string[], maxId: number, sourceGuids: ReadonlySet<string>): string[] {
  return lines.map((line) => {
    const m = /^#(\d+)=IFC\w+\('([0-9A-Za-z_$]{22})'/.exec(line);
    return m && Number(m[1]) > maxId && !sourceGuids.has(m[2]) ? line.replace(m[2], '<GUID>') : line;
  });
}

/** The warnings for values rounded, or left out, where only whole numbers can stand (#14870). */
const whole = (warnings: readonly string[]): string[] =>
  warnings.filter((w) => /(?:holds whole numbers only|cannot be written as a whole number, so the property was written without a value|is not a finite number, so the (?:property|attribute) was written without a value)\.$/.test(w));

describe('mutation-log STEP export parity with the Rust writer (#5941)', () => {
  it('carries cases', () => {
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  for (const c of fixture.cases) {
    it(c.name, async () => {
      const source = fixture.sources[c.source];
      const text = `${source.join('\n')}\n`;
      const maxId = Math.max(...source.map((l) => Number(/^#(\d+)=/.exec(l)?.[1] ?? 0)));
      const store = await parse(text);
      const view = new MutablePropertyView(null, 'model');
      configure(view, store);
      if (c.bindAttributeSource) view.setAttributeSource(store);
      for (const entity of c.log.newEntities ?? []) view.restoreNewEntity(entity);
      view.importMutations(JSON.stringify(c.log));
      const result = new StepExporter(store, view).export({
        schema: c.schema ?? (store.schemaVersion as StepExportOptions['schema']) ?? 'IFC4',
        timeStamp: fixture.timeStamp,
        ...(c.log.georefMutations ? { georefMutations: c.log.georefMutations } : {}),
      });
      const lines = new TextDecoder().decode(result.content).split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      const sourceGuids = new Set(source.flatMap((l) => [...l.matchAll(/'([0-9A-Za-z_$]{22})'/g)].map((m) => m[1])));
      expect(normalise(lines, maxId, sourceGuids)).toEqual(c.expected);
      expect(whole(result.stats.warnings)).toEqual(c.wholeWarnings ?? []);
      if (c.warnings !== undefined) expect([...result.stats.warnings].sort()).toEqual([...c.warnings].sort());
    });
  }

  // A merged export bakes each edited model through `StepExporter` first
  // (`bakeMutatedModels`); the Rust half does the same with its writer. The
  // two merged headers differ outside this issue's scope (the TypeScript one
  // stamps the wall clock), so the DATA section is what is pinned.
  const knownGuids = new Set(
    Object.values(fixture.sources).flatMap((lines) =>
      lines.flatMap((l) => [...l.matchAll(/'([0-9A-Za-z_$]{22})'/g)].map((m) => m[1])),
    ),
  );
  for (const c of fixture.mergedCases) {
    it(`merged: ${c.name}`, async () => {
      const inputs: MergeModelInput[] = [];
      for (const [i, m] of c.models.entries()) {
        const store = await parse(`${fixture.sources[m.source].join('\n')}\n`);
        const view = new MutablePropertyView(null, 'model');
        configure(view, store);
        for (const entity of m.log.newEntities ?? []) view.restoreNewEntity(entity);
        view.importMutations(JSON.stringify(m.log));
        inputs.push({ id: `m${i}`, name: `m${i}`, dataStore: store, mutationView: view });
      }
      const result = await new MergedExporter(inputs).exportAsync({
        schema: c.schema ?? 'IFC4',
        ...(c.unitReconciliation ? { unitReconciliation: c.unitReconciliation } : {}),
      });
      const text = new TextDecoder().decode(result.content);
      const lines = text.slice(text.indexOf('DATA;\n')).split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      const normalised = lines.map((l) => {
        const m = /^#\d+=IFC\w+\('([0-9A-Za-z_$]{22})'/.exec(l);
        return m && !knownGuids.has(m[1]) ? l.replace(m[1], '<GUID>') : l;
      });
      expect(normalised).toEqual(c.expected);
      expect(result.stats.warnings.filter((w) => /^m\d+: /.test(w)).sort()).toEqual(c.warnings ?? []);
    });
  }

  // The Rust writer refuses these logs (`step_log_refusals.rs`,
  // `logs_the_typescript_replay_would_save_without_an_edit_are_refused`). What
  // pins the divergence here is the TypeScript side of it: the replay writes a
  // file that is exactly the file for the log WITHOUT the skipped record, so an
  // edit the caller sent is missing and nothing in the file says so.
  const exportLog = async (source: string, log: Case['log']): Promise<string> => {
    const store = await parse(`${fixture.sources[source].join('\n')}\n`);
    const view = new MutablePropertyView(null, 'model');
    configure(view, store);
    view.importMutations(JSON.stringify(log));
    const result = new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: fixture.timeStamp });
    return new TextDecoder().decode(result.content);
  };
  it('keeps a new quantity on the wall removed from a shared relationship (#15532)', async () => {
    const reverse: { log: Case['log']; quantities: Array<[string, number]> } = JSON.parse(readFileSync(
      new URL('../../../rust/export/tests/fixtures/step_log_removed_quantity_owner.json', import.meta.url), 'utf8',
    ));
    const source = 'several-sets-typed';
    const before = await parse(`${fixture.sources[source].join('\n')}\n`);
    const after = await parse(await exportLog(source, reverse.log));
    const sets = extractQuantitiesOnDemand(after, 1);
    expect(sets.map(set => set.name)).toEqual(['Qto_C']);
    expect(sets[0].quantities.map(q => [q.name, q.value])).toEqual(reverse.quantities);
    expect(extractQuantitiesOnDemand(after, 2)).toEqual(extractQuantitiesOnDemand(before, 2));
  });

  // #7682: logs BOTH writers refuse; the Rust half errs with the same message
  // (`step_log_parity.rs::logs_both_writers_refuse_are_refused_with_the_shared_message`).
  it('carries refusedByBothCases', () => {
    expect(fixture.refusedByBothCases.length).toBeGreaterThan(0);
  });
  for (const c of fixture.refusedByBothCases) {
    it(`refused by both writers: ${c.name}`, async () => {
      const store = await parse(`${fixture.sources[c.source].join('\n')}\n`);
      const view = new MutablePropertyView(null, 'model');
      configure(view, store);
      for (const entity of c.log.newEntities ?? []) view.restoreNewEntity(entity);
      const georefMutations = (c.log as { georefMutations?: StepExportOptions['georefMutations'] }).georefMutations;
      // The replay itself may refuse (a predefined set is read-only), or the export.
      expect(() => {
        view.importMutations(JSON.stringify(c.log));
        new StepExporter(store, view).export({ schema: 'IFC4', timeStamp: fixture.timeStamp, ...(georefMutations ? { georefMutations } : {}) });
      }).toThrow(c.error);
    });
  }

  for (const c of fixture.refusedCases) {
    it(`refused by the Rust writer, skipped by the replay: ${c.name}`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const withRecord = await exportLog(c.source, c.log);
        const without = await exportLog(c.source, {
          ...c.log,
          mutations: c.log.mutations.filter((_, i) => i !== c.skipped),
        });
        expect(withRecord).toBe(without);
      } finally {
        warn.mockRestore();
      }
    });
  }
});

it('keeps the same-name quantity sets in multi-set relation order (#15056)', async () => {
  const orderFixture: {
    source: string[];
    cases: Array<{ sets: number[]; members: string[] }>;
  } = JSON.parse(readFileSync(new URL('../../../rust/export/tests/fixtures/step_log_quantity_order_vectors.json', import.meta.url), 'utf8'));

  for (const testCase of orderFixture.cases) {
    const definitions = testCase.sets.map(id => `#${id}`).join(',');
    const text = [
      ...orderFixture.source,
      `#40=IFCRELDEFINESBYPROPERTIES('1AAAAAAAAAAAAAAAAAA040',$,$,$,(#1),IFCPROPERTYSETDEFINITIONSET((${definitions})));`,
      'ENDSEC;', 'END-ISO-10303-21;', '',
    ].join('\n');
    const store = await parse(text), view = new MutablePropertyView(null, 'model');
    configure(view, store);
    view.importMutations(JSON.stringify({ mutations: [
      { id: 'edit', timestamp: 0, modelId: 'model', type: 'UPDATE_QUANTITY',
        entityId: 1, psetName: 'Qto_C', propName: 'Edited', newValue: 7, quantityType: 0 },
    ] }));
    const { content } = new StepExporter(store, view).export({ schema: 'IFC4' });
    const step = new TextDecoder().decode(content), sets = new Map<string, string>();
    const quantities = new Map<string, { name: string; value: number }>();
    const relations: string[] = [];
    for (const line of step.split('\n')) {
      const quantity = /^(#\d+)=IFCQUANTITYLENGTH\('([^']+)',\$,\$,([^,]+),/.exec(line);
      if (quantity) quantities.set(quantity[1], { name: quantity[2], value: Number(quantity[3]) });
      const set = /^(#\d+)=IFCELEMENTQUANTITY\(.*,(?:\((#\d+)\))\);$/.exec(line);
      if (set) sets.set(set[1], set[2]);
      const relation = /^#\d+=IFCRELDEFINESBYPROPERTIES\(.*?,\(#1\),(#\d+)\);$/.exec(line);
      if (relation) relations.push(relation[1]);
    }
    const attached = relations.map(id => quantities.get(sets.get(id) ?? ''));
    expect(attached.map(q => q?.name)).toEqual(testCase.members);
    expect(attached.find(q => q?.name === 'Edited')?.value).toBe(7);
  }
});
