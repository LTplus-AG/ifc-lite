/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { editOwnershipRefusal, effectiveReferencers, sourceReferencers } from './edit-ownership.js';
import { effectiveCreatedRecord } from './effective-source-record.js';
import { expandAffectedSet } from './affected-set.js';
import { StepExporter } from './step-exporter.js';

it('#6232 reuses immutable source references while live overlay ownership follows retarget and Undo', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const parsed = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  let scans = 0;
  const byId = new Proxy(parsed.entityIndex.byId, {
    get(target, key) {
      if (key === Symbol.iterator) return function* () { scans++; yield* target; };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const store = { ...parsed, entityIndex: { ...parsed.entityIndex, byId } };
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const allowed = expandAffectedSet(store, view, [1222], 'hostsChanged');
  scans = 0;
  expect(editOwnershipRefusal(store, view, [1260], allowed)).toBeNull();
  expect(scans).toBe(1);
  const other = editor.addEntity('IfcWall', ['3JUHrTM_j3UxZiBnyBfByx', null, 'Shared', null, null, '#1235', '#1230', null, null]).expressId;
  expect(editOwnershipRefusal(store, view, [1260], allowed)).toContain(`#${other}`);
  editor.setPositionalAttribute(other, 6, null);
  expect(editOwnershipRefusal(store, view, [1260], allowed)).toBeNull();
  view.removePositionalMutation(other, 6);
  expect(editOwnershipRefusal(store, view, [1260], allowed)).toContain(`#${other}`);
  editor.removeEntity(other);
  expect(editOwnershipRefusal(store, view, [1260], allowed)).toBeNull();
  expect(scans).toBe(1);
});

it('#6232 refuses source placement/body leaves shared by another live occurrence, respecting retargets and tombstones', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const carried = expandAffectedSet(store, view, [1222], 'hostsChanged');
  // The real Bonsai wall #1222 owns placement #1235 and body #1230.
  const other = editor.addEntity('IfcWall', ['3JUHrTM_j3UxZiBnyBfByx', null, 'Other occurrence', null, null, '#1235', '#1230', null, null]).expressId;
  expect(editOwnershipRefusal(store, view, [1231], carried)).toContain(`#${other}`);
  expect(editOwnershipRefusal(store, view, [1260], carried)).toContain(`#${other}`);
  expect(editOwnershipRefusal(store, view, [1231, 1260], new Set([...carried, other]))).toBeNull();

  // A numeric coordinate matching a source id is not an entity reference.
  const point = editor.addEntity('IfcCartesianPoint', [[1231, 0, 0]]).expressId;
  const axis = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, '#1232', '#1233']).expressId;
  const placement = editor.addEntity('IfcLocalPlacement', ['#65', `#${axis}`]).expressId;
  editor.setPositionalAttribute(other, 5, `#${placement}`);
  expect(editOwnershipRefusal(store, view, [1231], carried)).toBeNull();
  expect(editOwnershipRefusal(store, view, [1260], carried)).toContain(`#${other}`);
  editor.removeEntity(other);
  expect(editOwnershipRefusal(store, view, [1231, 1260], carried)).toBeNull();
});

it('decodes an edited record over a SharedArrayBuffer-backed source (browser TextDecoder rejects shared views)', async () => {
  const file = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const shared = new SharedArrayBuffer(file.byteLength);
  new Uint8Array(shared).set(file);
  const store = await new IfcParser().parseColumnar(shared as unknown as ArrayBuffer, { disableWorkerScan: true });
  expect(store.source.slice(0, 4).buffer).toBeInstanceOf(SharedArrayBuffer);
  // Node's TextDecoder accepts shared views; browsers throw. Model the browser.
  const NodeDecoder = globalThis.TextDecoder;
  class BrowserDecoder extends NodeDecoder {
    override decode(input?: AllowSharedBufferSource, options?: TextDecodeOptions): string {
      if (input && ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer) {
        throw new TypeError("Failed to execute 'decode' on 'TextDecoder': The provided ArrayBufferView value must not be shared.");
      }
      return super.decode(input, options);
    }
  }
  globalThis.TextDecoder = BrowserDecoder;
  try {
    const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
    const carried = expandAffectedSet(store, view, [1222], 'hostsChanged');
    // An attribute change on the source wall makes the check re-read its record text.
    editor.setPositionalAttribute(1222, 2, 'Renamed');
    expect(editOwnershipRefusal(store, view, [1231], carried)).toBeNull();
  } finally {
    globalThis.TextDecoder = NodeDecoder;
  }
});

it('#9013 an edited deferred property atom keeps its references in the live lookup', async () => {
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
    '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    "#2=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),#1);",
    "#3=IFCPROPERTYSET('2O2Fr$t4X7Zf8NOew3FLOH',$,'Pset_Test',$,(#2));",
    'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const bytes = new TextEncoder().encode(text);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true, deferPropertyAtomIndex: true });
  expect(store.deferredEntityIndex?.has(2), 'the property atom is deferred out of the primary index').toBe(true);
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  expect(effectiveReferencers(store, view)(1)).toEqual([2]);
  editor.setPositionalAttribute(2, 0, 'Breadth');
  expect(effectiveReferencers(store, view)(1), 'renaming the atom does not drop its unit reference').toEqual([2]);
  editor.setPositionalAttribute(2, 3, null);
  expect(effectiveReferencers(store, view)(1), 'clearing its unit does').toEqual([]);
  editor.setPositionalAttribute(2, 3, '#13');
  expect(effectiveReferencers(store, view)(13), 'a new source reference is indexed even without a baseline edge').toEqual([2]);
});

it('#8452 ownership lookup does not serialize unrelated authored records', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  let visits = 0;
  for (let i = 0; i < 2000; i++) {
    const entity = view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
    view.setPositionalAttribute(entity.expressId, 0, [i + 1, 0, 0], true);
    Object.defineProperty(entity, 'type', { enumerable: true, get() { visits++; return 'IfcCartesianPoint'; } });
  }
  const other = editor.addEntity('IfcWall', ['guid', null, 'Shared', null, null, '#1235', '#1230', null, null]).expressId;
  visits = 0;
  expect(effectiveReferencers(store, view)(1230)).toContain(other);
  expect(visits).toBe(0);
  editor.setAttribute(other, 'Name', '#999');
  expect(effectiveReferencers(store, view)(999), 'a quoted Name is not a STEP reference').not.toContain(other);
});

it('#9411 whitespace-normalized authored references still protect shared placement ownership', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const child = editor.addEntity('IfcLocalPlacement', [' \n#1235\t ', '#1234']).expressId;
  const other = editor.addEntity('IfcWall', ['guid', null, 'Other', null, null, `#${child}`, null, null, null]).expressId;
  expect(effectiveReferencers(store, view)(1235)).toContain(child);
  expect(editOwnershipRefusal(store, view, [1235], expandAffectedSet(store, view, [1222], 'hostsChanged'))).toContain(`#${other}`);
});

it('#9411 stored mutable placement arrays keep ownership buckets current (outdated review)', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const child = view.createEntity('IfcLocalPlacement', ['#65', '#1234']);
  const other = editor.addEntity('IfcWall', ['guid', null, 'Other', null, null, `#${child.expressId}`, null, null, null]).expressId;
  const allowed = expandAffectedSet(store, view, [1222], 'hostsChanged');
  expect(editOwnershipRefusal(store, view, [1235], allowed)).toBeNull();
  const fromCreate = child.attributes;
  fromCreate[0] = '#1235';
  expect(effectiveReferencers(store, view)(1235)).toContain(child.expressId);
  expect(editOwnershipRefusal(store, view, [1235], allowed)).toContain(`#${other}`);
  const fromGetter = view.getNewEntity(child.expressId)!.attributes;
  fromGetter[0] = '#65';
  expect(editOwnershipRefusal(store, view, [1235], allowed)).toBeNull();
});

it('#13360 Y3 resolves created targets without scanning the source index', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const target = editor.addEntity('IfcLocalPlacement', [null, '#1231']).expressId;
  const parent = editor.addEntity('IfcLocalPlacement', [`#${target}`, '#1231']).expressId;
  editor.setPositionalAttribute(1222, 5, `#${target}`);
  const scans = vi.spyOn(store.entityIndex.byId, Symbol.iterator);
  try {
    expect(new Set(effectiveReferencers(store, view)(target))).toEqual(new Set([1222, parent]));
    expect(scans).not.toHaveBeenCalled();
  } finally {
    scans.mockRestore();
  }
});

it('#13360 review round 4 finding 3 aligns effectiveCreatedRecord with StepExporter on retyped entities and guards effectiveReferencers', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  const shading = editor.addEntity('IfcSurfaceStyleShading', [`#${colour}`, 0.7, '.0.']).expressId;
  editor.setEntityType(shading, 'IfcSurfaceStyleRendering');
  editor.setPositionalAttribute(shading, 2, 1);
  editor.setPositionalAttribute(shading, 3, 0.4);
  editor.setPositionalAttribute(shading, 7, { typed: { type: 'IfcSpecularExponent', value: '5' } });
  editor.setAttribute(shading, 'Transparency', 'n/a');

  const record = effectiveCreatedRecord(view, shading, store.schemaVersion);
  const exported = new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
  expect(record?.notWritten.some(reason => reason.startsWith('Transparency = '))).toBe(true);
  expect(exported).toContain(record!.text);
  expect(effectiveReferencers(store, view)(colour)).toContain(shading);

  const other = editor.addEntity('IfcColourRgb', [null, 0, 1, 0]).expressId;
  const broken = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(broken, 2, 'kept');
  editor.setAttribute(broken, 'Name', `#${other}`);
  expect(() => effectiveCreatedRecord(view, broken, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(other)).toContain(broken);
  expect(() => effectiveReferencers(store, view)(colour)).not.toThrow();
  expect(effectiveReferencers(store, view)(colour)).toContain(broken);
  expect(() => effectiveReferencers(store, view)(other)).not.toThrow();
  expect(effectiveReferencers(store, view)(other)).not.toContain(broken);
});

it('#13360 code review round 6 finding 1 scans positional and named overrides on unwritable created records', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  const posTarget = editor.addEntity('IfcSurfaceStyle', ['Pos', '.BOTH.', [`#${colour}`]]).expressId;
  const namedTarget = editor.addEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const labelTarget = editor.addEntity('IfcColourRgb', [null, 0, 0, 1]).expressId;
  const unrelated = editor.addEntity('IfcColourRgb', [null, 0, 1, 0]).expressId;

  const brokenPos = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(brokenPos, 1, [`#${posTarget}`]);
  expect(() => effectiveCreatedRecord(view, brokenPos, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(posTarget)).toContain(brokenPos);
  expect(effectiveReferencers(store, view)(posTarget)).toContain(brokenPos);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(brokenPos);

  const brokenNamed = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setAttribute(brokenNamed, 'Item', `#${namedTarget}`);
  editor.setAttribute(brokenNamed, 'Name', `#${labelTarget}`);
  expect(() => effectiveCreatedRecord(view, brokenNamed, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(namedTarget)).toContain(brokenNamed);
  expect(effectiveReferencers(store, view)(namedTarget)).toContain(brokenNamed);
  expect(effectiveReferencers(store, view)(labelTarget)).not.toContain(brokenNamed);

  const brokenUndecided = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(brokenUndecided, 0, [Number.NaN]);
  editor.setAttribute(brokenUndecided, 'Name', `#${unrelated}`);
  expect(() => effectiveCreatedRecord(view, brokenUndecided, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(unrelated)).toContain(brokenUndecided);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(brokenUndecided);

  const brokenPartial = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(brokenPartial, 1, [`#${posTarget}`]);
  editor.setAttribute(brokenPartial, 'Name', 'kept');
  const partialView = Object.assign(Object.create(Object.getPrototypeOf(view)), view, {
    getPositionalMutationsForEntity: undefined,
  }) as MutablePropertyView;
  expect(effectiveReferencers(store, partialView)(posTarget)).toContain(brokenPartial);
  expect(effectiveReferencers(store, partialView)(unrelated)).not.toContain(brokenPartial);
});

it('#13360 code review round 7 finding 4 scopes undecided fallback to failing overrides matching target id', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  const posTarget = editor.addEntity('IfcSurfaceStyle', ['Pos', '.BOTH.', [`#${colour}`]]).expressId;
  const unrelated = editor.addEntity('IfcColourRgb', [null, 0, 1, 0]).expressId;

  const e1 = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(e1, 0, [Number.NaN]);
  editor.setAttribute(e1, 'Name', `#${unrelated}`);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(e1);

  const e2 = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(e2, 0, [`#${posTarget}`, Number.NaN]);
  editor.setAttribute(e2, 'Name', `#${unrelated}`);
  expect(effectiveReferencers(store, view)(posTarget)).toContain(e2);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(e2);

  const e3 = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(e3, 0, [`#0${posTarget}`, Number.NaN]);
  editor.setAttribute(e3, 'Name', `#${unrelated}`);
  expect(effectiveReferencers(store, view)(posTarget)).toContain(e3);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(e3);
});

it('#13360 code review round 7 finding 5 skips overridden authored slots in fallbackCreatedReferences', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  const posTarget = editor.addEntity('IfcSurfaceStyle', ['Pos', '.BOTH.', [`#${colour}`]]).expressId;
  const namedTarget = editor.addEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const unrelated = editor.addEntity('IfcColourRgb', [null, 0, 1, 0]).expressId;

  const posReplaced = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(posReplaced, 1, [`#${posTarget}`]);
  expect(() => effectiveCreatedRecord(view, posReplaced, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(colour)).not.toContain(posReplaced);
  expect(effectiveReferencers(store, view)(posTarget)).toContain(posReplaced);

  const posCleared = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(posCleared, 1, null);
  expect(() => effectiveCreatedRecord(view, posCleared, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(colour)).not.toContain(posCleared);

  const namedCleared = editor.addEntity('IfcStyledItem', [`#${namedTarget}`, [`#${colour}`], '.0.']).expressId;
  editor.setAttribute(namedCleared, 'Item', '$');
  expect(() => effectiveCreatedRecord(view, namedCleared, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(namedTarget)).not.toContain(namedCleared);
  expect(effectiveReferencers(store, view)(colour)).toContain(namedCleared);

  const realRejected = editor.addEntity('IfcSurfaceStyleShading', [`#${colour}`, [Number.NaN, `#${unrelated}`], '.0.']).expressId;
  editor.setAttribute(realRejected, 'Transparency', 'n/a');
  expect(() => effectiveCreatedRecord(view, realRejected, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(unrelated)).toContain(realRejected);
});

it('#13360 code review round 8 finding 1 keeps authored refs when a positional override fails to serialize', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const rep = editor.addEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const style = editor.addEntity('IfcSurfaceStyle', ['Red', '.BOTH.', []]).expressId;
  const item = editor.addEntity('IfcStyledItem', [`#${rep}`, [`#${style}`], null]).expressId;
  editor.setPositionalAttribute(item, 0, [Number.NaN]);
  expect(() => effectiveCreatedRecord(view, item, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(rep)).toContain(item);
});

it('#13360 code review round 8 finding 3 serializes fallback overrides against the authored slot token', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const target = editor.addEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const style = editor.addEntity('IfcSurfaceStyle', ['Red', '.BOTH.', []]).expressId;

  const clean = editor.addEntity('IfcStyledItem', ['abc', [`#${style}`], null]).expressId;
  editor.setAttribute(clean, 'Item', `#${target}`);
  expect(effectiveCreatedRecord(view, clean, store.schemaVersion)?.text).toContain(`'#${target}'`);
  expect(effectiveReferencers(store, view)(target)).not.toContain(clean);

  const broken = editor.addEntity('IfcStyledItem', ['abc', [`#${style}`], '.0.']).expressId;
  editor.setAttribute(broken, 'Item', `#${target}`);
  expect(() => effectiveCreatedRecord(view, broken, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(target)).toContain(broken);
  expect(effectiveReferencers(store, view)(target)).not.toContain(broken);

  const retyped = editor.addEntity('IfcSurfaceStyleShading', ['abc', [Number.NaN]]).expressId;
  editor.setEntityType(retyped, 'IfcSurfaceStyleRendering');
  editor.setAttribute(retyped, 'SurfaceColour', `#${target}`);
  expect(() => effectiveCreatedRecord(view, retyped, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).not.toContain(retyped);
});

it('#13360 code review round 8 finding 5 scans object-valued failing overrides for target ids', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  const target = editor.addEntity('IfcSurfaceStyle', ['Pos', '.BOTH.', [`#${colour}`]]).expressId;
  const unrelated = editor.addEntity('IfcColourRgb', [null, 0, 1, 0]).expressId;

  const viaOverride = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(viaOverride, 0, { typed: { type: 'IfcLengthMeasure', value: `#${target}` } });
  editor.setAttribute(viaOverride, 'Name', `#${target}`);
  expect(() => effectiveCreatedRecord(view, viaOverride, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).toContain(viaOverride);
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(viaOverride);

  const viaAuthored = editor.addEntity('IfcStyledItem', [null, [`#${target}`], '.0.']).expressId;
  editor.setPositionalAttribute(viaAuthored, 1, null);
  editor.setPositionalAttribute(viaAuthored, 0, { typed: { type: 'IfcLengthMeasure', value: `#${target}` } });
  expect(() => effectiveCreatedRecord(view, viaAuthored, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).toContain(viaAuthored);

  const noRefObject = editor.addEntity('IfcStyledItem', [null, [`#${colour}`], '.0.']).expressId;
  editor.setPositionalAttribute(noRefObject, 0, { real: Number.NaN });
  editor.setAttribute(noRefObject, 'Name', `#${unrelated}`);
  expect(() => effectiveCreatedRecord(view, noRefObject, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(unrelated)).not.toContain(noRefObject);
});

it('#13360 code review round 9 finding 1 derives fallback retyped tokens via retypeArgTokens in the store schema', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  expect(store.schemaVersion).toBe('IFC4');
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const target = editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId;
  const posRef = editor.addEntity('IfcSIUnit', ['*', '.AREAUNIT.', null, '.SQUARE_METRE.']).expressId;
  const byNameRef = editor.addEntity('IfcSIUnit', ['*', '.VOLUMEUNIT.', null, '.CUBIC_METRE.']).expressId;

  // In IFC4, IfcQuantityNumber is IFC4X3-only, so retypeArgTokens keeps slots positional.
  // IfcPropertySingleValue has [Name, Description, NominalValue, Unit]; IfcQuantityNumber has Unit at index 2.
  const clean = editor.addEntity('IfcPropertySingleValue', ['P', null, null, 'abc']).expressId;
  editor.setEntityType(clean, 'IfcQuantityNumber');
  editor.setAttribute(clean, 'Unit', `#${target}`);
  expect(effectiveCreatedRecord(view, clean, store.schemaVersion)?.text).toContain(`,$,#${target},'abc'`);
  expect(effectiveReferencers(store, view)(target)).toContain(clean);

  // Unscannable twin: positional slot 2 is '$', while by-name Unit (source slot 3) is quoted 'abc'.
  const broken = editor.addEntity('IfcPropertySingleValue', ['P', '.0.', null, 'abc']).expressId;
  editor.setEntityType(broken, 'IfcQuantityNumber');
  editor.setAttribute(broken, 'Unit', `#${target}`);
  expect(() => effectiveCreatedRecord(view, broken, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).toContain(broken);

  // Authored-slot scan must also follow exporter positional tokens when target class is unknown in schema.
  const authoredPos = editor.addEntity('IfcPropertySingleValue', ['P', '.0.', `#${posRef}`, `#${byNameRef}`]).expressId;
  editor.setEntityType(authoredPos, 'IfcQuantityNumber');
  editor.setAttribute(authoredPos, 'Unit', '$');
  expect(() => effectiveCreatedRecord(view, authoredPos, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(posRef)).not.toContain(authoredPos);
  expect(effectiveReferencers(store, view)(byNameRef)).toContain(authoredPos);
});

it('#13360 code review round 9 finding 2 checks named override when same-slot positional override fails to serialize', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const target = editor.addEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const style = editor.addEntity('IfcSurfaceStyle', ['Red', '.BOTH.', []]).expressId;

  // Under newest-edit-wins (#15337), a configured StoreEditor clears the superseded named Item override when slot 0 is overwritten.
  const item = editor.addEntity('IfcStyledItem', [null, [`#${style}`], '.0.']).expressId;
  editor.setAttribute(item, 'Item', `#${target}`);
  editor.setPositionalAttribute(item, 0, { real: Number.NaN });
  expect(() => effectiveCreatedRecord(view, item, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).not.toContain(item);

  // When both overrides coexist (layout-less view / legacy retained snapshot), fallback still checks the named override when positional fails.
  const rawView = new MutablePropertyView(null, 'm');
  rawView.setExpressIdWatermark(10_000);
  const rawTarget = rawView.createEntity('IfcShapeRepresentation', ['#7', 'Body', 'SweptSolid', []]).expressId;
  const rawStyle = rawView.createEntity('IfcSurfaceStyle', ['Red', '.BOTH.', []]).expressId;
  const rawItem = rawView.createEntity('IfcStyledItem', [null, [`#${rawStyle}`], '.0.']).expressId;
  rawView.setAttribute(rawItem, 'Item', `#${rawTarget}`);
  rawView.setPositionalAttribute(rawItem, 0, { real: Number.NaN });
  expect(() => effectiveCreatedRecord(rawView, rawItem, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, rawView)(rawTarget)).toContain(rawItem);

  // When the positional override serializes cleanly, it still shadows the named override on the same slot.
  const cleared = editor.addEntity('IfcStyledItem', [null, [`#${style}`], '.0.']).expressId;
  editor.setAttribute(cleared, 'Item', `#${target}`);
  editor.setPositionalAttribute(cleared, 0, null);
  expect(() => effectiveCreatedRecord(view, cleared, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).not.toContain(cleared);
});

it('#13360 review 4906227011 ignores out-of-range positional overrides in fallbackCreatedReferences', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const style = editor.addEntity('IfcSurfaceStyle', ['Red', '.BOTH.', []]).expressId;

  const item = editor.addEntity('IfcStyledItem', [null, [`#${style}`], '.0.']).expressId;
  editor.setPositionalAttribute(item, 99, ['#42']);
  expect(() => effectiveCreatedRecord(view, item, store.schemaVersion)).toThrow();
  expect(view.getAttributeOverrideReferenceCandidates(42)).toContain(item);
  expect(effectiveReferencers(store, view)(42)).not.toContain(item);

  const wall1 = editor.addEntity('IfcWall', ['guid1', null, '.0.']).expressId;
  editor.setPositionalAttribute(wall1, 99, ['#42']);
  expect(() => effectiveCreatedRecord(view, wall1, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(42)).not.toContain(wall1);

  // IfcWall has declared arity 9: slot 6 pads and counts, while slot 9 stays out of range.
  const wall2 = editor.addEntity('IfcWall', ['guid2', null, '.0.']).expressId;
  editor.setPositionalAttribute(wall2, 6, '#42');
  editor.setPositionalAttribute(wall2, 9, ['#43']);
  expect(() => effectiveCreatedRecord(view, wall2, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(42)).toContain(wall2);
  expect(effectiveReferencers(store, view)(43)).not.toContain(wall2);
});

it('#13360 mutant M11 re-lays out schema-resolved retyped tokens via retypeArgTokens in fallbackCreatedReferences', async () => {
  const bytes = await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(Uint8Array.from(bytes).buffer, { disableWorkerScan: true });
  expect(store.schemaVersion).toBe('IFC4');
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const droppedRef = editor.addEntity('IfcSIUnit', ['*', '.AREAUNIT.', null, '.SQUARE_METRE.']).expressId;
  const unitRef = editor.addEntity('IfcSIUnit', ['*', '.LENGTHUNIT.', null, '.METRE.']).expressId;
  const target = editor.addEntity('IfcSIUnit', ['*', '.VOLUMEUNIT.', null, '.CUBIC_METRE.']).expressId;

  // In IFC4, IfcPropertySingleValue [Name, Description, NominalValue, Unit] retyped to
  // IfcQuantityLength [Name, Description, Unit, LengthValue, Formula] drops NominalValue
  // (slot 2) and moves Unit (slot 3 -> slot 2).
  const droppedAndMoved = editor.addEntity('IfcPropertySingleValue', ['P', '.0.', `#${droppedRef}`, `#${unitRef}`]).expressId;
  editor.setEntityType(droppedAndMoved, 'IfcQuantityLength');
  editor.setAttribute(droppedAndMoved, 'Formula', 'x');
  expect(() => effectiveCreatedRecord(view, droppedAndMoved, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(droppedRef)).not.toContain(droppedAndMoved);
  expect(effectiveReferencers(store, view)(unitRef)).toContain(droppedAndMoved);

  const clearedMoved = editor.addEntity('IfcPropertySingleValue', ['P', '.0.', `#${droppedRef}`, `#${unitRef}`]).expressId;
  editor.setEntityType(clearedMoved, 'IfcQuantityLength');
  editor.setAttribute(clearedMoved, 'Unit', '$');
  expect(() => effectiveCreatedRecord(view, clearedMoved, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(droppedRef)).not.toContain(clearedMoved);
  expect(effectiveReferencers(store, view)(unitRef)).not.toContain(clearedMoved);

  const quotedMoved = editor.addEntity('IfcPropertySingleValue', ['P', '.0.', null, 'abc']).expressId;
  editor.setEntityType(quotedMoved, 'IfcQuantityLength');
  editor.setAttribute(quotedMoved, 'Unit', `#${target}`);
  expect(() => effectiveCreatedRecord(view, quotedMoved, store.schemaVersion)).toThrow();
  expect(effectiveReferencers(store, view)(target)).not.toContain(quotedMoved);
});

it('#13362 sourceReferencers matches an empty overlay and returns copies of the cached inverse', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url)));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const empty = effectiveReferencers(store, new MutablePropertyView(null, 'empty'));
  const parents = sourceReferencers(store)(1260);
  expect(parents.length).toBeGreaterThan(0);
  expect(parents).not.toContain(1260);
  expect([...parents].sort()).toEqual([...empty(1260)].sort());
  (parents as number[]).push(-1);
  expect(sourceReferencers(store)(1260)).not.toContain(-1);
  expect(effectiveReferencers(store, new MutablePropertyView(null, 'again'))(1260)).not.toContain(-1);
});
