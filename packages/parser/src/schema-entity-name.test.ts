/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it, vi } from 'vitest';
import { assertNonEmptyRegistry, getSchemaRegistryForVersion, type SchemaRegistry } from './generated/schema-registry-by-version.js';
import { IfcParser } from './ifc-parser.js';
import { effectiveMetadataRecord, SOURCE_ONLY_VIEW, type MetadataReadView } from './effective-metadata-record.js';
import * as parserApi from './index.js';
import { getAttributeNamesForSchema, getAttributeTypeForSchema } from './ifc-schema.js';
const getCanonicalEntityName = (registry: SchemaRegistry, type: string) => parserApi.getCanonicalEntityName?.(registry, type);

describe('canonical registry lookup #7362', () => {
  it('matches every real schema key and preserves unknown/schema boundaries', () => {
    for (const version of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const registry = getSchemaRegistryForVersion(version);
      for (const key of Object.keys(registry.entities)) {
        expect(getCanonicalEntityName(registry, key.toUpperCase())).toBe(key);
        expect(getCanonicalEntityName(registry, key.toLowerCase())).toBe(key);
      }
      for (const unknown of ['IfcUnknown7362', '__proto__', 'constructor', '']) expect(getCanonicalEntityName(registry, unknown)).toBeUndefined();
    }
    expect(getCanonicalEntityName(getSchemaRegistryForVersion('IFC4'), 'IFCRAILWAY')).toBeUndefined();
    expect(getCanonicalEntityName(getSchemaRegistryForVersion('IFC4X3'), 'IFCRAILWAY')).toBe('IfcRailway');
    expect(getAttributeNamesForSchema('IFCTASK', 'IFC4')).toContain('IsMilestone');
    expect(getAttributeTypeForSchema('IFCTASK', 'IsMilestone', 'IFC4')).toBe('IfcBoolean');
  });

  it('retains ordered first-match behavior through public registry extension, deletion and reordering', () => {
    const base = getSchemaRegistryForVersion('IFC4');
    const registry: SchemaRegistry = { ...base, entities: { IfcWall: base.entities.IfcWall } };
    expect(getCanonicalEntityName(registry, 'ifcwall')).toBe('IfcWall');
    registry.entities.IFCWALL = base.entities.IfcWall;
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    delete registry.entities.IfcWall;
    expect(getCanonicalEntityName(registry, 'IfcWall')).toBe('IFCWALL');
    registry.entities.IfcWall = base.entities.IfcWall;
    expect(getCanonicalEntityName(registry, 'IfcWall')).toBe('IFCWALL');
    delete registry.entities.IFCWALL;
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    registry.entities = { IfcRailway: getSchemaRegistryForVersion('IFC4X3').entities.IfcRailway };
    expect(getCanonicalEntityName(registry, 'IfcWall')).toBeUndefined();
    expect(getCanonicalEntityName(registry, 'IFCRAILWAY')).toBe('IfcRailway');
    expect(getCanonicalEntityName(base, 'IFCRAILWAY')).toBeUndefined();
  });

  it('indexes names without reading definitions or caching replaced metadata', () => {
    const base = getSchemaRegistryForVersion('IFC4');
    const entities = { IfcWall: base.entities.IfcWall };
    let reads = 0;
    Object.defineProperty(entities, 'IfcTask', { enumerable: true, configurable: true, get: () => { reads++; return base.entities.IfcTask; } });
    const registry: SchemaRegistry = { ...base, entities };
    expect(getCanonicalEntityName(registry, 'IFCTASK')).toBe('IfcTask');
    expect(reads).toBe(0);
    entities.IfcWall = base.entities.IfcTask;
    const name = getCanonicalEntityName(registry, 'IFCWALL');
    expect(name).toBe('IfcWall');
    expect(registry.entities[name!]).toBe(base.entities.IfcTask);
  });

  it('reads replaced public schema attribute definitions immediately and restores the original definition', () => {
    const registry = getSchemaRegistryForVersion('IFC4'), original = registry.entities.IfcTask;
    const attributes = original.allAttributes;
    if (!attributes) throw new Error('IFC4 IfcTask must declare inherited attributes');
    expect(getAttributeTypeForSchema('IFCTASK', 'IsMilestone', 'IFC4')).toBe('IfcBoolean');
    try {
      registry.entities.IfcTask = { ...original, allAttributes: attributes.map(attribute =>
        attribute.name === 'IsMilestone' ? { ...attribute, type: 'IfcLabel' } : attribute) };
      expect(getAttributeTypeForSchema('ifctask', 'IsMilestone', 'IFC4')).toBe('IfcLabel');
    } finally { registry.entities.IfcTask = original; }
    expect(getAttributeTypeForSchema('IFCTASK', 'IsMilestone', 'IFC4')).toBe('IfcBoolean');
  });

  it('captures ordered keys for one operation while fresh snapshots and public calls observe extensions #7362', () => {
    const base = getSchemaRegistryForVersion('IFC4');
    const registry: SchemaRegistry = { ...base, entities: { IfcWall: base.entities.IfcWall } };
    const first = parserApi.createSchemaEntityNameSnapshot?.(registry);
    expect(first).toBeDefined();
    registry.entities.IFCWALL = base.entities.IfcTask;
    expect(first?.resolve('IFCWALL')).toBe('IfcWall');
    delete registry.entities.IfcWall;
    registry.entities.IfcWall = base.entities.IfcWall;
    registry.entities.IfcTask = base.entities.IfcTask;
    expect(first?.resolve('IFCTASK')).toBeUndefined();
    expect(first?.resolve('IFCWALL')).toBe('IfcWall');
    const next = parserApi.createSchemaEntityNameSnapshot?.(registry);
    expect(next?.resolve('IFCTASK')).toBe('IfcTask');
    expect(next?.resolve('IFCWALL')).toBe('IFCWALL');
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IFCWALL');
  });

  it('reads current definition values through captured names and ignores snapshots of another schema #7362', () => {
    const registry = getSchemaRegistryForVersion('IFC4'), original = registry.entities.IfcWall;
    const snapshot = parserApi.createSchemaEntityNameSnapshot?.(registry);
    expect(snapshot).toBeDefined();
    expect(getAttributeNamesForSchema('IFCWALL', 'IFC4', snapshot)).not.toContain('IsMilestone');
    try {
      registry.entities.IfcWall = registry.entities.IfcTask;
      expect(getAttributeNamesForSchema('IFCWALL', 'IFC4', snapshot)).toContain('IsMilestone');
    } finally { registry.entities.IfcWall = original; }
    expect(getAttributeNamesForSchema('IFCWALL', 'IFC4', snapshot)).not.toContain('IsMilestone');
    expect(parserApi.getCanonicalEntityName?.(getSchemaRegistryForVersion('IFC4X3'), 'IFCRAILWAY', snapshot)).toBe('IfcRailway');
    expect(getAttributeNamesForSchema('IFCRAILWAY', 'IFC4X3', snapshot)).toContain('PredefinedType');
  });
});

it('fresh snapshots reuse the name index while ordered keys are unchanged #8452', () => {
  const registry = getSchemaRegistryForVersion('IFC4');
  parserApi.createSchemaEntityNameSnapshot(registry);
  const writes = vi.spyOn(Map.prototype, 'set');
  try {
    for (let i = 0; i < 20; i++) expect(parserApi.createSchemaEntityNameSnapshot(registry).resolve('IFCWALL')).toBe('IfcWall');
    expect(writes.mock.calls.filter(([key, value]) => key === 'IFCWALL' && value === 'IfcWall')).toHaveLength(0);
  } finally { writes.mockRestore(); }
});

// #9906: a reader without a snapshot checks the registry's ordered keys on
// every lookup. That check serialised every entity name (about 18 microseconds
// per lookup on IFC2X3) and was most of the time a metadata read took: 64% of
// resolving presentation layers on a 326 MB model.
it('checks the ordered keys on each lookup without serialising the registry #9906', () => {
  const registry = getSchemaRegistryForVersion('IFC2X3');
  const serialised = vi.spyOn(JSON, 'stringify');
  let names: Array<string | undefined>, calls: number;
  try {
    names = Array.from({ length: 50 }, () => getCanonicalEntityName(registry, 'IFCSHAPEREPRESENTATION'));
    for (let i = 0; i < 50; i++) names.push(getAttributeNamesForSchema('IFCSHAPEREPRESENTATION', 'IFC2X3').at(-1));
    calls = serialised.mock.calls.length;
  } finally { serialised.mockRestore(); }
  expect(new Set(names)).toEqual(new Set(['IfcShapeRepresentation', 'Items']));
  expect(calls).toBe(0);
});

it('snapshot reads retain the empty-registry diagnostic after their witness is hidden #8452', () => {
  const registry = getSchemaRegistryForVersion('IFC4'), original = registry.entities;
  try {
    registry.entities = { IfcWall: original.IfcWall };
    const snapshot = parserApi.createSchemaEntityNameSnapshot(registry);
    expect(getAttributeNamesForSchema('IfcWall', 'IFC4', snapshot)).toContain('GlobalId');
    Object.defineProperty(registry.entities, 'IfcWall', { enumerable: false });
    expect(() => getAttributeNamesForSchema('IfcWall', 'IFC4', snapshot)).toThrow('zero entities');
  } finally { registry.entities = original; }
});

describe('bounded registry work across repeated edits and live mutability (#15344)', () => {
  const countEntityKeyEnumerations = (entities: object) => {
    const realKeys = Object.keys;
    let count = 0;
    const spy = vi.spyOn(Object, 'keys').mockImplementation((target: object) => {
      if (target === entities || (typeof target === 'object' && target !== null && Object.prototype.hasOwnProperty.call(target, 'IfcWall'))) {
        count++;
      }
      return realKeys(target);
    });
    return { count: () => count, restore: () => spy.mockRestore() };
  };

  it('does not re-enumerate bundled registry keys across 1,000 direct lookups or 1,000 revision bumps', async () => {
    const registry = getSchemaRegistryForVersion('IFC4');
    // Warm the one-time index for the bundled IFC4 registry.
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');

    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCWALL('0000000000000000000001',$,'Wall 1',$,$,$,$,$,.STANDARD.);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
    let revision = 1;
    const view: MetadataReadView = { ...SOURCE_ONLY_VIEW, getMutationRevision: () => revision };
    expect(effectiveMetadataRecord(store, 1, view)?.type).toBe('IfcWall');

    const counter = countEntityKeyEnumerations(registry.entities);
    try {
      for (let i = 0; i < 1000; i++) {
        getSchemaRegistryForVersion('IFC4');
        expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
        expect(getAttributeNamesForSchema('IFCWALL', 'IFC4')[0]).toBe('GlobalId');
        revision++;
        expect(effectiveMetadataRecord(store, 1, view)?.names[0]).toBe('GlobalId');
      }
      expect(counter.count()).toBe(0);
      // Verify the counter observes a real backing-target rebuild after a key write.
      try {
        registry.entities.IfcCounterProbe15344 = registry.entities.IfcWall;
        expect(getCanonicalEntityName(registry, 'IFCCOUNTERPROBE15344')).toBe('IfcCounterProbe15344');
        expect(counter.count()).toBe(1);
      } finally {
        delete registry.entities.IfcCounterProbe15344;
      }
    } finally {
      counter.restore();
    }
  });

  it('observes replaced and mutated custom registries across assertNonEmptyRegistry and effectiveMetadataRecord', async () => {
    const base = getSchemaRegistryForVersion('IFC4');
    const custom: SchemaRegistry = {
      ...base,
      entities: { IfcWall: base.entities.IfcWall, IfcDoor: base.entities.IfcDoor },
    };
    expect(assertNonEmptyRegistry(custom, 'IFC4')).toBe(custom);
    delete custom.entities.IfcWall;
    expect(assertNonEmptyRegistry(custom, 'IFC4')).toBe(custom);
    expect(getCanonicalEntityName(custom, 'IFCWALL')).toBeUndefined();
    expect(getCanonicalEntityName(custom, 'IFCDOOR')).toBe('IfcDoor');
    delete custom.entities.IfcDoor;
    expect(() => assertNonEmptyRegistry(custom, 'IFC4')).toThrow('zero entities');

    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCWALL('0000000000000000000001',$,'Wall 1',$,$,$,$,$,.STANDARD.);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
    let revision = 1;
    const view: MetadataReadView = { ...SOURCE_ONLY_VIEW, getMutationRevision: () => revision };
    expect(effectiveMetadataRecord(store, 1, view)?.names[0]).toBe('GlobalId');

    const original = base.entities;
    try {
      const replacement: SchemaRegistry['entities'] = {
        IfcWall: {
          ...original.IfcWall,
          allAttributes: (original.IfcWall.allAttributes ?? []).map((attr, idx) =>
            idx === 0 ? { ...attr, name: 'CustomGlobalId15344' } : attr),
        },
      };
      base.entities = replacement;
      revision++;
      expect(effectiveMetadataRecord(store, 1, view)?.names[0]).toBe('CustomGlobalId15344');

      // Mutating the unsealed replacement in place is observed on the next revision.
      replacement.IfcCustom15344 = original.IfcTask;
      expect(getCanonicalEntityName(base, 'IFCCUSTOM15344')).toBe('IfcCustom15344');

      // Emptying the replacement triggers the zero-entities diagnostic.
      delete replacement.IfcWall;
      delete replacement.IfcCustom15344;
      revision++;
      expect(() => effectiveMetadataRecord(store, 1, view)).toThrow('zero entities');
    } finally {
      base.entities = original;
    }
    revision++;
    expect(effectiveMetadataRecord(store, 1, view)?.names[0]).toBe('GlobalId');
  });

  it('keeps bundled registries mutable for direct add, delete, and case-colliding reorder across edits (#15344)', async () => {
    const registry = getSchemaRegistryForVersion('IFC4');
    // Warm caches before mutating the bundled map directly.
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBe('IfcDoor');

    const step = [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('m.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCCUSTOM15344('0000000000000000000001',$,'Custom 1');",
      "#2=IFCDOOR('0000000000000000000002',$,'Door 1',$,$,$,$,$,$,$,$,$,$);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer, { disableWorkerScan: true });
    let revision = 1;
    const view: MetadataReadView = { ...SOURCE_ONLY_VIEW, getMutationRevision: () => revision };
    expect(effectiveMetadataRecord(store, 1, view)?.names).toEqual([]);
    expect(effectiveMetadataRecord(store, 2, view)?.names[0]).toBe('GlobalId');

    const originalDoor = registry.entities.IfcDoor;
    const originalWall = registry.entities.IfcWall;
    try {
      // 1. Add a class directly to the bundled map after first use and after an edit/revision bump.
      registry.entities.IfcCustom15344 = {
        ...originalWall,
        name: 'IfcCustom15344',
        allAttributes: [
          { name: 'CustomId15344', type: 'IfcGloballyUniqueId', optional: false, isArray: false, isList: false, isSet: false },
          { name: 'CustomOwner15344', type: 'IfcOwnerHistory', optional: true, isArray: false, isList: false, isSet: false },
          { name: 'CustomLabel15344', type: 'IfcLabel', optional: true, isArray: false, isList: false, isSet: false },
        ],
      };
      expect(getCanonicalEntityName(registry, 'IFCCUSTOM15344')).toBe('IfcCustom15344');
      expect(parserApi.getEntityMetadata('IFCCUSTOM15344')?.name).toBe('IfcCustom15344');
      expect(getAttributeNamesForSchema('IFCCUSTOM15344', 'IFC4')[0]).toBe('CustomId15344');
      revision++;
      expect(effectiveMetadataRecord(store, 1, view)?.names).toEqual(['CustomId15344', 'CustomOwner15344', 'CustomLabel15344']);

      // Deleting the added class is observed immediately and on the next revision.
      delete registry.entities.IfcCustom15344;
      expect(getCanonicalEntityName(registry, 'IFCCUSTOM15344')).toBeUndefined();
      expect(parserApi.getEntityMetadata('IFCCUSTOM15344')).toBeUndefined();
      revision++;
      expect(effectiveMetadataRecord(store, 1, view)?.names).toEqual([]);

      // 2. Delete an existing bundled class directly, and hide/restore via defineProperty.
      delete registry.entities.IfcDoor;
      expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBeUndefined();
      registry.entities.IfcDoor = originalDoor;
      expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBe('IfcDoor');
      Object.defineProperty(registry.entities, 'IfcDoor', { enumerable: false, configurable: true, writable: true, value: originalDoor });
      expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBeUndefined();
      Object.defineProperty(registry.entities, 'IfcDoor', { enumerable: true, configurable: true, writable: true, value: originalDoor });
      expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBe('IfcDoor');

      // 3a. Case-colliding reorder on the bundled map with lookup after each step.
      registry.entities.IFCWALL = originalWall;
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
      delete registry.entities.IfcWall;
      expect(getCanonicalEntityName(registry, 'IfcWall')).toBe('IFCWALL');
      registry.entities.IfcWall = originalWall;
      expect(getCanonicalEntityName(registry, 'IfcWall')).toBe('IFCWALL');
      delete registry.entities.IFCWALL;
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');

      // 3b. Batched case-colliding reorder WITHOUT an intervening lookup (both uppercase and mixed-case).
      registry.entities.IFCWALL = originalWall;
      delete registry.entities.IfcWall;
      registry.entities.IfcWall = originalWall;
      expect(getCanonicalEntityName(registry, 'IfcWall')).toBe('IFCWALL');
      delete registry.entities.IFCWALL;
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');

      registry.entities.ifcWall = originalWall;
      delete registry.entities.IfcWall;
      registry.entities.IfcWall = originalWall;
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('ifcWall');
      delete registry.entities.ifcWall;
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    } finally {
      delete registry.entities.IfcCustom15344;
      delete registry.entities.IFCWALL;
      delete registry.entities.ifcWall;
      if (!Object.prototype.hasOwnProperty.call(registry.entities, 'IfcDoor')) registry.entities.IfcDoor = originalDoor;
      if (!Object.prototype.hasOwnProperty.call(registry.entities, 'IfcWall')) registry.entities.IfcWall = originalWall;
    }
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    expect(getCanonicalEntityName(registry, 'IFCDOOR')).toBe('IfcDoor');
  });

  it('never trusts Object.isSealed on a custom Proxy whose ownKeys order changes (#15344)', () => {
    const base = getSchemaRegistryForVersion('IFC4');
    const sealed = Object.seal({ IfcWall: base.entities.IfcWall, IFCWALL: base.entities.IfcWall });
    let reversed = false;
    const proxy = new Proxy(sealed, {
      ownKeys(target) {
        const keys = Reflect.ownKeys(target);
        return reversed ? [...keys].reverse() : keys;
      },
    });
    const registry: SchemaRegistry = { ...base, entities: proxy };
    expect(Object.isSealed(registry.entities)).toBe(true);
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
    reversed = true;
    expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IFCWALL');

    // Untracked Proxy whose ownKeys drops to [] must trigger the zero-entities diagnostic.
    let hideAll = false;
    const hidingProxy = new Proxy({ IfcWall: base.entities.IfcWall }, {
      ownKeys(target) {
        return hideAll ? [] : Reflect.ownKeys(target);
      },
    });
    const hidingRegistry: SchemaRegistry = { ...base, entities: hidingProxy };
    expect(assertNonEmptyRegistry(hidingRegistry, 'IFC4')).toBe(hidingRegistry);
    hideAll = true;
    expect(() => assertNonEmptyRegistry(hidingRegistry, 'IFC4')).toThrow('zero entities');
  });

  it('clones live bundled registries directly with independent name lookups (#15344, #15446)', () => {
    for (const version of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const registry = getSchemaRegistryForVersion(version);
      expect(getCanonicalEntityName(registry, 'IFCWALL')).toBe('IfcWall');
      try {
        registry.entities.IfcCustomVersion15344 = registry.entities.IfcWall;
        expect(getCanonicalEntityName(registry, 'IFCCUSTOMVERSION15344')).toBe('IfcCustomVersion15344');
      } finally {
        delete registry.entities.IfcCustomVersion15344;
      }
      expect(getCanonicalEntityName(registry, 'IFCCUSTOMVERSION15344')).toBeUndefined();

      const copy = structuredClone(registry);
      expect(copy.name).toBe(registry.name);
      expect(getCanonicalEntityName(copy, 'IFCWALL')).toBe('IfcWall');
      expect(copy.entities.IfcWall.allAttributes).toEqual(registry.entities.IfcWall.allAttributes);
      copy.entities.IFCWALL = copy.entities.IfcDoor;
      delete copy.entities.IfcWall;
      expect(getCanonicalEntityName(copy, 'ifcwall')).toBe('IFCWALL');
      expect(getCanonicalEntityName(registry, 'ifcwall')).toBe('IfcWall');
    }
  });
});
