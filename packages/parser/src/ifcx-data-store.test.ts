/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { addIfcxOverlay, parseFederatedIfcx, parseIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { buildIfcxDataStore } from './ifcx-data-store.js';

const bytesOf = (file: IfcxFile): ArrayBuffer =>
  new TextEncoder().encode(JSON.stringify(file)).buffer as ArrayBuffer;

const makeFile = (path: string, tag: string): IfcxFile => ({
  header: { id: '', ifcxVersion: 'ifcx_alpha', dataVersion: '', author: '', timestamp: '' },
  imports: [],
  schemas: {},
  data: [
    {
      path,
      attributes: {
        'bsi::ifc::class': {
          code: 'IfcWall',
          uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
        },
        'bsi::ifc::prop::Tag': tag,
      },
    },
  ],
});

const attachedNames = (store: object): string[] | undefined => {
  const buffers = Reflect.get(store, '_federatedBuffers');
  if (!Array.isArray(buffers)) return undefined;
  return buffers.map((entry: { name: string }) => entry.name);
};

/** Strip the composed-layer snapshot symbol to simulate a low-level recomposed result carrying `layerStack`. */
const asLowLevelRecomposed = <T extends object>(parsed: T): T => ({ ...parsed });

describe('buildIfcxDataStore federated enabled layers (#15115)', () => {
  it('leaves single-file parseIfcx stores without _federatedBuffers', async () => {
    const buf = bytesOf(makeFile('wall-1', 'W-1'));
    const store = buildIfcxDataStore(await parseIfcx(buf), buf);
    expect(attachedNames(store)).toBeUndefined();
  });

  it('pins the composed layer list on parseFederatedIfcx/addIfcxOverlay results even if layerStack is toggled later without recomposing', async () => {
    const baseBuf = bytesOf(makeFile('wall-1', 'W-BASE'));
    const overBuf = bytesOf(makeFile('wall-1', 'W-OVER'));
    const thirdBuf = bytesOf(makeFile('wall-1', 'W-THIRD'));
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: overBuf },
    ]);
    const overLayer = parsed.layerStack.getLayers().find((l) => l.name === 'over.ifcx')!;

    parsed.layerStack.setLayerEnabled(overLayer.id, false);
    // Without recomposing, `parsed` tables still include over.ifcx, so its buffer snapshot stays aligned.
    expect(attachedNames(buildIfcxDataStore(parsed, baseBuf))).toEqual(['base.ifcx', 'over.ifcx']);

    // Once recomposed via addIfcxOverlay, the new result snapshots only the enabled layers.
    const recomposed = await addIfcxOverlay(parsed, thirdBuf, 'third.ifcx');
    expect(attachedNames(buildIfcxDataStore(recomposed, baseBuf))).toEqual(['base.ifcx', 'third.ifcx']);
  });

  it('snapshots composed layers before awaiting finalizeIfcx when two addIfcxOverlay calls overlap', async () => {
    const baseBuf = bytesOf(makeFile('wall-1', 'W-BASE'));
    const over1Buf = bytesOf(makeFile('wall-1', 'W-ONE'));
    const over2Buf = bytesOf(makeFile('wall-1', 'W-TWO'));
    const parsed = await parseFederatedIfcx([{ name: 'base.ifcx', buffer: baseBuf }]);

    const [first, second] = await Promise.all([
      addIfcxOverlay(parsed, over1Buf, 'over1.ifcx'),
      addIfcxOverlay(parsed, over2Buf, 'over2.ifcx'),
    ]);

    expect(attachedNames(buildIfcxDataStore(first, baseBuf))).toEqual(['base.ifcx', 'over1.ifcx']);
    expect(attachedNames(buildIfcxDataStore(second, baseBuf))).toEqual(['base.ifcx', 'over1.ifcx', 'over2.ifcx']);
  });

  it('attaches only enabled layers in weakest-first order for recomposed LayerStack inputs', async () => {
    const baseBuf = bytesOf(makeFile('wall-1', 'W-BASE'));
    const overBuf = bytesOf(makeFile('wall-1', 'W-OVER'));
    const parsed = await parseFederatedIfcx([
      { name: 'base.ifcx', buffer: baseBuf },
      { name: 'over.ifcx', buffer: overBuf },
    ]);
    const overLayer = parsed.layerStack.getLayers().find((l) => l.name === 'over.ifcx')!;
    const baseLayer = parsed.layerStack.getLayers().find((l) => l.name === 'base.ifcx')!;

    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), baseBuf))).toEqual(['base.ifcx', 'over.ifcx']);

    parsed.layerStack.setLayerEnabled(overLayer.id, false);
    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), baseBuf))).toEqual(['base.ifcx']);

    parsed.layerStack.setLayerEnabled(overLayer.id, true);
    parsed.layerStack.setLayerEnabled(baseLayer.id, false);
    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), baseBuf))).toEqual(['over.ifcx']);

    parsed.layerStack.setLayerEnabled(overLayer.id, false);
    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), baseBuf))).toEqual([]);

    parsed.layerStack.setLayerEnabled(baseLayer.id, true);
    parsed.layerStack.setLayerEnabled(overLayer.id, true);
    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), baseBuf))).toEqual(['base.ifcx', 'over.ifcx']);
  });

  it('tracks a single-layer federated stack when enabled and when disabled', async () => {
    const singleBuf = bytesOf(makeFile('wall-1', 'W-SINGLE'));
    const parsed = await parseFederatedIfcx([{ name: 'single.ifcx', buffer: singleBuf }]);
    const onlyLayer = parsed.layerStack.getLayers()[0]!;

    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), singleBuf))).toEqual(['single.ifcx']);

    parsed.layerStack.setLayerEnabled(onlyLayer.id, false);
    expect(attachedNames(buildIfcxDataStore(asLowLevelRecomposed(parsed), singleBuf))).toEqual([]);
  });
});
