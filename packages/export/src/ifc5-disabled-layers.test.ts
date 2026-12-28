/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15115 follow-up: disabled layers in a federated IFCX LayerStack must not reach
 * full or changes-only IFCX export, whether one layer, several layers, layer 0, or
 * all layers are switched off, and switching a layer back on restores it.
 */

import { describe, expect, it } from 'vitest';
import {
  PropertyValueType,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  RelationshipType,
  StringTable,
} from '@ifc-lite/data';
import {
  addIfcxOverlay,
  buildHierarchy,
  composeFederated,
  composeIfcx,
  extractEntities,
  extractProperties,
  parseFederatedIfcx,
  type ComposedNode,
  type IfcxFile,
  type LayerStack,
} from '@ifc-lite/ifcx';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { buildIfcxDataStore, type IfcDataStore } from '@ifc-lite/parser';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { ParquetExporter } from './parquet-exporter.js';

const guid = (n: number): string => `0${String(n).padStart(21, '0')}`;
const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

interface ParsedIfcxNode {
  path: string;
  children?: Record<string, string | null>;
  attributes?: Record<string, unknown>;
}

const parsedNodes = (content: string): ParsedIfcxNode[] =>
  (JSON.parse(content) as { data: ParsedIfcxNode[] }).data;

const nodeByPath = (content: string, path: string): ParsedIfcxNode | undefined =>
  parsedNodes(content).find((node) => node.path === path);

const ifcxDoc = (data: IfcxFile['data']): string => JSON.stringify({
  header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '', author: '', timestamp: '' },
  imports: [],
  schemas: {},
  data,
});

const fullModelLayer = (wallAttrs: Record<string, unknown>): string => ifcxDoc([
  {
    path: guid(1),
    children: { Level_1: guid(10) },
    attributes: {
      'bsi::ifc::class': {
        code: 'IfcProject',
        uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcProject',
      },
      'bsi::ifc::prop::Name': 'Project',
    },
  },
  {
    path: guid(10),
    children: { Wall_1: guid(20) },
    attributes: {
      'bsi::ifc::class': {
        code: 'IfcBuildingStorey',
        uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcBuildingStorey',
      },
      'bsi::ifc::prop::Name': 'Level 1',
    },
  },
  {
    path: guid(20),
    attributes: {
      'bsi::ifc::class': {
        code: 'IfcWall',
        uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
      },
      'bsi::ifc::prop::Name': 'Wall 1',
      ...wallAttrs,
    },
  },
]);

const overlayLayer = (path: string, attributes: Record<string, unknown>): string =>
  ifcxDoc([{ path, attributes }]);

/** Build relationships matching `finalizeIfcx` for a recomposed LayerStack. */
function buildTreeRelationships(composed: Map<string, ComposedNode>, pathToId: Map<string, number>) {
  const builder = new RelationshipGraphBuilder();
  let relId = 1_000_000;
  for (const [path, node] of composed) {
    const parentId = pathToId.get(path);
    if (parentId === undefined) continue;
    const parentClass = (node.attributes.get('bsi::ifc::class') as { code?: string } | undefined)?.code ?? '';
    for (const child of node.children.values()) {
      const childId = pathToId.get(child.path);
      if (childId === undefined) continue;
      const childClass = (child.attributes.get('bsi::ifc::class') as { code?: string } | undefined)?.code ?? '';
      const relType = parentClass === 'IfcBuildingStorey' && childClass === 'IfcWall'
        ? RelationshipType.ContainsElements
        : RelationshipType.Aggregates;
      builder.addEdge(parentId, childId, relType, relId++);
    }
  }
  return builder.build();
}

/** Recompose `stack` (respecting `enabled` flags) and build a public `IfcDataStore`. */
function recomposeToStore(stack: LayerStack, fallbackBuffer: ArrayBuffer): IfcDataStore {
  const { composed } = composeFederated(stack);
  const plainComposed = new Map<string, ComposedNode>();
  for (const [path, node] of composed) plainComposed.set(path, node);
  const strings = new StringTable();
  const { entities, pathToId } = extractEntities(plainComposed, strings);
  const properties = extractProperties(plainComposed, pathToId, strings);
  const quantities = new QuantityTableBuilder(strings).build();
  const relationships = buildTreeRelationships(plainComposed, pathToId);
  const spatialHierarchy = buildHierarchy(plainComposed, pathToId);
  const fileSize = stack.getLayers().reduce((sum, layer) => sum + layer.buffer.byteLength, 0);
  return buildIfcxDataStore({
    fileSize,
    parseTime: 0,
    strings,
    entities,
    properties,
    quantities,
    relationships,
    spatialHierarchy,
    layerStack: stack,
  }, fallbackBuffer);
}

const findByGuid = (store: IfcDataStore, target: string): number | undefined =>
  Array.from(store.entities.expressId).find((id) => store.entities.getGlobalId(id) === target);

const composeTexts = (texts: string[]): Map<string, ComposedNode> => {
  const docs = texts.map((text) => JSON.parse(text) as IfcxFile);
  return composeIfcx({
    ...docs[0],
    data: docs.flatMap((doc) => doc.data),
  });
};

describe('IFCX export with disabled federated layers (#15115)', () => {
  it('drops a disabled top overlay in both full and changes-only export', async () => {
    const baseText = fullModelLayer({
      'bsi::ifc::prop::Tag': 'W-BASE',
      'bsi::ifc::prop::Description': 'Base desc',
    });
    const overText = overlayLayer(guid(20), {
      'bsi::ifc::prop::Tag': 'W-OVER',
      'bsi::ifc::prop::Description': 'Over desc',
      'bsi::ifc::prop::FireRating': 'EI90',
    });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: bytesOf(overText) },
    ]);
    const overLayer = parsed.layerStack.getLayers().find((l) => l.name === 'over.ifcx')!;
    parsed.layerStack.setLayerEnabled(overLayer.id, false);

    const store = recomposeToStore(parsed.layerStack, baseBuf);
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullWall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(fullWall['bsi::ifc::prop::Tag']).toBe('W-BASE');
    expect(fullWall['bsi::ifc::prop::Description']).toBe('Base desc');
    expect(Object.hasOwn(fullWall, 'bsi::ifc::prop::FireRating')).toBe(false);
    expect(Object.hasOwn(fullWall, 'bsi::ifc::v5a::IFC Properties::FireRating')).toBe(false);

    const wallId = findByGuid(store, guid(20))!;
    const view = new MutablePropertyView(store.properties ?? null, 'm');
    view.setAttribute(wallId, 'Description', '');
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const deltaWall = nodeByPath(delta, guid(20))?.attributes ?? {};
    expect(deltaWall['bsi::ifc::prop::Description']).toBeNull();
    expect(Object.hasOwn(deltaWall, 'bsi::ifc::prop::FireRating')).toBe(false);
    expect(deltaWall['bsi::ifc::prop::Tag']).toBe('W-BASE');

    const composed = composeTexts([baseText, delta]);
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::Tag')).toBe('W-BASE');
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::Description')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::FireRating')).toBe(false);
  });

  it('uses the lone enabled non-zero overlay when base layer 0 is disabled (full and changes-only)', async () => {
    const baseText = fullModelLayer({
      'bsi::ifc::prop::Tag': 'W-BASE',
      'bsi::ifc::prop::LongName': 'Base long name',
      'bsi::ifc::prop::Description': 'Base desc',
      'bsi::ifc::prop::FireRating': 'EI30',
    });
    const overText = fullModelLayer({
      'bsi::ifc::prop::Tag': 'W-ONLY-OVER',
      'bsi::ifc::prop::IsExternal': true,
    });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: bytesOf(overText) },
    ]);
    const baseLayer = parsed.layerStack.getLayers().find((l) => l.name === 'base.ifcx')!;
    parsed.layerStack.setLayerEnabled(baseLayer.id, false);

    // Caller still passes baseBuf as `buffer` (layer 0), so `store.source` holds the disabled base layer.
    const store = recomposeToStore(parsed.layerStack, baseBuf);
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullWall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(fullWall['bsi::ifc::prop::Tag']).toBe('W-ONLY-OVER');
    expect(Object.hasOwn(fullWall, 'bsi::ifc::prop::LongName')).toBe(false);
    expect(Object.hasOwn(fullWall, 'bsi::ifc::prop::Description')).toBe(false);
    expect(Object.hasOwn(fullWall, 'bsi::ifc::prop::FireRating')).toBe(false);
    expect(Object.hasOwn(fullWall, 'bsi::ifc::v5a::IFC Properties::FireRating')).toBe(false);

    const wallId = findByGuid(store, guid(20))!;
    const view = new MutablePropertyView(store.properties ?? null, 'm');
    view.setAttribute(wallId, 'Tag', '');
    expect(view.deleteProperty(wallId, 'IFC Properties', 'IsExternal')).not.toBeNull();
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const deltaWall = nodeByPath(delta, guid(20))?.attributes ?? {};
    expect(deltaWall['bsi::ifc::prop::Tag']).toBeNull();
    expect(deltaWall['bsi::ifc::prop::IsExternal']).toBeNull();
    expect(Object.hasOwn(deltaWall, 'bsi::ifc::prop::LongName')).toBe(false);
    expect(Object.hasOwn(deltaWall, 'bsi::ifc::prop::Description')).toBe(false);
    expect(Object.hasOwn(deltaWall, 'bsi::ifc::prop::FireRating')).toBe(false);

    const composed = composeTexts([overText, delta]);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::Tag')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::IsExternal')).toBe(false);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::LongName')).toBe(false);
  });

  it('reflects switching an overlay off and back on again in full and changes-only export', async () => {
    const baseText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-BASE' });
    const overText = overlayLayer(guid(20), {
      'bsi::ifc::prop::Tag': 'W-OVER',
      'bsi::ifc::prop::FireRating': 'EI60',
    });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: bytesOf(overText) },
    ]);
    const overLayer = parsed.layerStack.getLayers().find((l) => l.name === 'over.ifcx')!;

    // Off
    parsed.layerStack.setLayerEnabled(overLayer.id, false);
    const offStore = recomposeToStore(parsed.layerStack, baseBuf);
    expect(nodeByPath(
      new Ifc5Exporter(offStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
      guid(20),
    )?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-BASE');

    // Back on
    parsed.layerStack.setLayerEnabled(overLayer.id, true);
    const onStore = recomposeToStore(parsed.layerStack, baseBuf);
    const onFull = new Ifc5Exporter(onStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    expect(nodeByPath(onFull, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-OVER');
    expect(nodeByPath(onFull, guid(20))?.attributes?.['bsi::ifc::v5a::IFC Properties::FireRating']).toEqual({ type: 'IfcText', value: 'EI60' });

    const wallId = findByGuid(onStore, guid(20))!;
    const view = new MutablePropertyView(onStore.properties ?? null, 'm');
    expect(view.deleteProperty(wallId, 'IFC Properties', 'FireRating')).not.toBeNull();
    const delta = new Ifc5Exporter(onStore, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(delta, guid(20))?.attributes?.['bsi::ifc::prop::FireRating']).toBeNull();
    const composed = composeTexts([baseText, overText, delta]);
    expect(composed.get(guid(20))?.attributes.has('bsi::ifc::prop::FireRating')).toBe(false);
    expect(composed.get(guid(20))?.attributes.get('bsi::ifc::prop::Tag')).toBe('W-OVER');
  });

  it('handles a single-layer federated stack when enabled, disabled, and re-enabled', async () => {
    const singleText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-SINGLE' });
    const singleBuf = bytesOf(singleText);
    const parsed = await parseFederatedIfcx([{ name: 'single.ifcx', buffer: singleBuf }]);
    const onlyLayer = parsed.layerStack.getLayers()[0]!;

    // Enabled
    const onStore = recomposeToStore(parsed.layerStack, singleBuf);
    expect(nodeByPath(
      new Ifc5Exporter(onStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
      guid(20),
    )?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-SINGLE');

    // Disabled (all layers off in a 1-layer stack): package exporter keeps returning empty data without leaking the disabled layer
    parsed.layerStack.setLayerEnabled(onlyLayer.id, false);
    const offStore = recomposeToStore(parsed.layerStack, singleBuf);
    expect(parsedNodes(
      new Ifc5Exporter(offStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
    )).toEqual([]);
    expect(parsedNodes(
      new Ifc5Exporter(offStore, null, new MutablePropertyView(offStore.properties ?? null, 'm')).export({
        includeGeometry: false, onlyKnownProperties: false, changesOnly: true,
      }).content,
    )).toEqual([]);

    // Creating an entity on top of the all-off stack succeeds (full and changes-only) and does not collide with disabled layer paths.
    const view = new MutablePropertyView(offStore.properties ?? null, 'm');
    const editor = new StoreEditor(offStore, view);
    const createdWall = editor.addEntity('IfcWall', [guid(20), null, 'Wall 1', null, null, null, null, 'W-NEW']);
    const fullCreated = new Ifc5Exporter(offStore, null, view).export({
      includeGeometry: false, onlyKnownProperties: false,
    }).content;
    expect(nodeByPath(fullCreated, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-NEW');
    const delta = new Ifc5Exporter(offStore, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true,
    }).content;
    const createdNode = nodeByPath(delta, guid(20));
    expect(createdNode?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-NEW');
    // The document root places the newly created wall directly without seeing disabled layer edges.
    const rootPlacement = parsedNodes(delta).find((n) => n.children && Object.values(n.children).includes(guid(20)));
    expect(rootPlacement).toBeDefined();
    expect(createdWall.expressId).toBeGreaterThan(0);

    // Re-enabled
    parsed.layerStack.setLayerEnabled(onlyLayer.id, true);
    const backStore = recomposeToStore(parsed.layerStack, singleBuf);
    const wallId = findByGuid(backStore, guid(20))!;
    expect(nodeByPath(
      new Ifc5Exporter(backStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
      guid(20),
    )?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-SINGLE');
    const backView = new MutablePropertyView(backStore.properties ?? null, 'm');
    backView.setAttribute(wallId, 'Tag', '');
    const backDelta = new Ifc5Exporter(backStore, null, backView).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    expect(nodeByPath(backDelta, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBeNull();
  });

  it('exports nothing from disabled layers when all layers of a multi-layer stack are switched off, allows a created entity, and recovers when one layer is switched on', async () => {
    const baseText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-BASE' });
    const overText = overlayLayer(guid(20), { 'bsi::ifc::prop::Tag': 'W-OVER' });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: bytesOf(overText) },
    ]);
    const baseLayer = parsed.layerStack.getLayers().find((l) => l.name === 'base.ifcx')!;
    for (const layer of parsed.layerStack.getLayers()) {
      parsed.layerStack.setLayerEnabled(layer.id, false);
    }

    const store = recomposeToStore(parsed.layerStack, baseBuf);
    expect(parsedNodes(
      new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content,
    )).toEqual([]);

    const emptyView = new MutablePropertyView(store.properties ?? null, 'm');
    expect(parsedNodes(
      new Ifc5Exporter(store, null, emptyView).export({
        includeGeometry: false, onlyKnownProperties: false, changesOnly: true,
      }).content,
    )).toEqual([]);
    expect((await new ParquetExporter(store).exportTable('entities')).byteLength).toBeGreaterThan(0);

    // Creating an entity with the same path as the disabled base wall succeeds and does NOT treat it as already in source.
    const createView = new MutablePropertyView(store.properties ?? null, 'm');
    const editor = new StoreEditor(store, createView);
    editor.addEntity('IfcWall', [guid(20), null, 'Fresh Wall', null, null, null, null, 'W-FRESH']);
    const createFull = new Ifc5Exporter(store, null, createView).export({
      includeGeometry: false, onlyKnownProperties: false,
    }).content;
    expect(nodeByPath(createFull, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-FRESH');
    const createDelta = new Ifc5Exporter(store, null, createView).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true,
    }).content;
    const placedRoot = parsedNodes(createDelta).find((n) => n.children && Object.values(n.children).includes(guid(20)));
    expect(placedRoot).toBeDefined();
    expect(Object.keys(placedRoot!.children!)[0]).not.toMatch(/_$/);
    expect(nodeByPath(createDelta, guid(20))?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-FRESH');
    expect((await new ParquetExporter(store, undefined, createView).exportTable('entities')).byteLength).toBeGreaterThan(0);

    // Switching one layer back on restores normal export.
    parsed.layerStack.setLayerEnabled(baseLayer.id, true);
    const recovered = recomposeToStore(parsed.layerStack, baseBuf);
    expect(nodeByPath(
      new Ifc5Exporter(recovered).export({ includeGeometry: false, onlyKnownProperties: false }).content,
      guid(20),
    )?.attributes?.['bsi::ifc::prop::Tag']).toBe('W-BASE');
  });

  it('still exports a genuinely empty IFCX file (single file or enabled empty federated layer)', async () => {
    const emptyText = ifcxDoc([]);
    const emptyBuf = bytesOf(emptyText);

    const singleParsed = await parseFederatedIfcx([{ name: 'empty.ifcx', buffer: emptyBuf }]);
    const singleStore = buildIfcxDataStore(singleParsed, emptyBuf);
    expect(parsedNodes(
      new Ifc5Exporter(singleStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
    )).toEqual([]);

    const { parseIfcx } = await import('@ifc-lite/ifcx');
    const plainStore = buildIfcxDataStore(await parseIfcx(emptyBuf), emptyBuf);
    expect(parsedNodes(
      new Ifc5Exporter(plainStore).export({ includeGeometry: false, onlyKnownProperties: false }).content,
    )).toEqual([]);
  });

  it('keeps buildIfcxDataStore consistent with the composed result if layerStack is toggled without recomposing', async () => {
    const baseText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-BASE', 'bsi::ifc::prop::Description': 'Base desc' });
    const overText = overlayLayer(guid(20), { 'bsi::ifc::prop::Tag': 'W-OVER', 'bsi::ifc::prop::Description': 'Over desc' });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: bytesOf(overText) },
    ]);
    // Mutate layerStack AFTER parseFederatedIfcx without recomposing: tables still hold over.ifcx.
    for (const layer of parsed.layerStack.getLayers()) {
      parsed.layerStack.setLayerEnabled(layer.id, false);
    }
    const store = buildIfcxDataStore(parsed, baseBuf);
    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const wall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(wall['bsi::ifc::prop::Description']).toBe('Over desc');
    expect(wall['bsi::ifc::prop::Tag']).toBe('W-OVER');
  });

  it('addIfcxOverlay keeps an earlier disabled layer out of full and changes-only export', async () => {
    const baseText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-BASE' });
    const disabledText = overlayLayer(guid(20), {
      'bsi::ifc::prop::Tag': 'W-DISABLED',
      'bsi::ifc::prop::FireRating': 'EI120',
    });
    const activeText = overlayLayer(guid(20), {
      'bsi::ifc::prop::ObjectType': 'ActiveType',
    });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'disabled.ifcx', buffer: bytesOf(disabledText) },
    ]);
    const disabledLayer = parsed.layerStack.getLayers().find((l) => l.name === 'disabled.ifcx')!;
    parsed.layerStack.setLayerEnabled(disabledLayer.id, false);

    const added = await addIfcxOverlay(parsed, bytesOf(activeText), 'active.ifcx');
    const store = buildIfcxDataStore(added, baseBuf);

    const full = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const fullWall = nodeByPath(full, guid(20))?.attributes ?? {};
    expect(fullWall['bsi::ifc::prop::Tag']).toBe('W-BASE');
    expect(fullWall['bsi::ifc::prop::ObjectType']).toBe('ActiveType');
    expect(Object.hasOwn(fullWall, 'bsi::ifc::prop::FireRating')).toBe(false);
    expect(Object.hasOwn(fullWall, 'bsi::ifc::v5a::IFC Properties::FireRating')).toBe(false);

    const wallId = findByGuid(store, guid(20))!;
    const view = new MutablePropertyView(store.properties ?? null, 'm');
    view.setProperty(wallId, 'Pset_WallCommon', 'Custom', 'Yes', PropertyValueType.Label);
    const delta = new Ifc5Exporter(store, null, view).export({
      includeGeometry: false, onlyKnownProperties: false, changesOnly: true, visibleOnly: true, isolatedEntityIds: new Set([wallId]),
    }).content;
    const deltaWall = nodeByPath(delta, guid(20))?.attributes ?? {};
    expect(Object.hasOwn(deltaWall, 'bsi::ifc::prop::FireRating')).toBe(false);
    expect(deltaWall['bsi::ifc::prop::Tag']).toBe('W-BASE');
  });

  it.each([
    ['compose', 0], ['compose-indexing', 0], ['compose-merging', 0], ['compose', 100], ['entities', 0],
  ] as const)('keeps the same inputs through a synchronous %s %i callback (#15115)', async (phase, percent) => {
    const base = bytesOf(fullModelLayer({ 'bsi::ifc::prop::Tag': 'BASE' }));
    const parsed = await parseFederatedIfcx([{ name: 'base.ifcx', buffer: base }]);
    const a = bytesOf(overlayLayer(guid(20), { 'bsi::ifc::prop::Tag': 'A' }));
    const b = bytesOf(ifcxDoc([
      { path: guid(20), attributes: { 'bsi::ifc::prop::Tag': 'B' } },
      { path: guid(30), attributes: { 'bsi::ifc::class': { code: 'IfcWall' } } },
    ]));
    let nested: ReturnType<typeof addIfcxOverlay> | undefined;
    const first = await addIfcxOverlay(parsed, a, 'a.ifcx', {
      onProgress(progress) {
        if (progress.phase === phase && progress.percent === percent && !nested) {
          nested = addIfcxOverlay(parsed, b, 'b.ifcx');
        }
      },
    });
    expect(nested).toBeDefined();
    const second = await nested!;
    const tag = (result: typeof first) => {
      const store = buildIfcxDataStore(result, base);
      const { content } = new Ifc5Exporter(store).export({ includeGeometry: false, onlyKnownProperties: false });
      return nodeByPath(content, guid(20))?.attributes?.['bsi::ifc::prop::Tag'];
    };
    expect(tag(first)).toBe('A');
    expect(first.fileSize).toBe(base.byteLength + a.byteLength);
    expect(first.pathToId.has(guid(30))).toBe(false);
    expect(first.compositionStats.layersUsed).toBe(2);
    expect(tag(second)).toBe('B');
    expect(second.pathToId.has(guid(30))).toBe(true);
    expect(second.fileSize).toBe(first.fileSize + b.byteLength);
  });

  it('uses the selected layers for paths even if a callback disables the base (#15115)', async () => {
    const parsed = await parseFederatedIfcx([{ name: 'base.ifcx', buffer: bytesOf(fullModelLayer({})) }]);
    const stack = parsed.layerStack;
    const base = stack.getLayers()[0];
    const result = composeFederated(stack, { onProgress(phase, percent) {
      if (phase === 'indexing' && percent === 100) stack.setLayerEnabled(base.id, false);
    } });
    expect(result.composed.has(guid(20))).toBe(true);
    expect(composeFederated(stack).composed.size).toBe(0);
  });

  it('concurrent addIfcxOverlay calls keep each result aligned with the layers it actually composed', async () => {
    const baseText = fullModelLayer({ 'bsi::ifc::prop::Tag': 'W-BASE', 'bsi::ifc::prop::Description': 'D0' });
    const oneText = overlayLayer(guid(20), { 'bsi::ifc::prop::Tag': 'W-ONE', 'bsi::ifc::prop::Description': 'D1' });
    const twoText = overlayLayer(guid(20), { 'bsi::ifc::prop::Tag': 'W-TWO', 'bsi::ifc::prop::Description': 'D2' });
    const baseBuf = bytesOf(baseText);
    const parsed = await parseFederatedIfcx([{ name: 'base.ifcx', buffer: baseBuf }]);

    const [first, second] = await Promise.all([
      addIfcxOverlay(parsed, bytesOf(oneText), 'one.ifcx'),
      addIfcxOverlay(parsed, bytesOf(twoText), 'two.ifcx'),
    ]);

    const firstStore = buildIfcxDataStore(first, baseBuf);
    const firstWallId = findByGuid(firstStore, guid(20))!;
    expect(firstStore.entities.getDescription(firstWallId)).toBe('D1');
    const firstFull = new Ifc5Exporter(firstStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const firstWall = nodeByPath(firstFull, guid(20))?.attributes ?? {};
    expect(firstWall['bsi::ifc::prop::Description']).toBe('D1');
    expect(firstWall['bsi::ifc::prop::Tag']).toBe('W-ONE');

    const secondStore = buildIfcxDataStore(second, baseBuf);
    const secondFull = new Ifc5Exporter(secondStore).export({ includeGeometry: false, onlyKnownProperties: false }).content;
    const secondWall = nodeByPath(secondFull, guid(20))?.attributes ?? {};
    expect(secondWall['bsi::ifc::prop::Description']).toBe('D2');
    expect(secondWall['bsi::ifc::prop::Tag']).toBe('W-TWO');
  });
});
