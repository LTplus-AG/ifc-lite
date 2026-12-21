/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasmMocks = vi.hoisted(() => {
  const parseGridLinesInFrame = vi.fn((_content: string, _frame: unknown) => new Float32Array([1, 2, 3, 4, 5, 6]));
  const alignmentLines = new Float32Array([7, 8, 9, 10, 11, 12]);
  const parseAlignmentLinesInFrame = vi.fn((_content: string, _frame: unknown) => alignmentLines);
  const symbols = { polylineCount: 1 };
  const parseSymbolicRepresentationsInFrame = vi.fn((_content: string, _frame: unknown) => symbols);
  const exportObj = vi.fn(
    (_buffer: Uint8Array, _includeNormals: boolean, _hidden: Uint32Array, _isolated: Uint32Array | undefined) =>
      new Uint8Array([79, 66, 74]),
  );
  const doorTopology = vi.fn(
    (_buffer: Uint8Array, _from: number | undefined, _to: number | undefined, _spatial: boolean) => '{"doors":[]}',
  );

  class MockIfcAPI {
    setMergeLayers() {}
    setTessellationQuality() {}
    setSkipSmallCuts() {}
    setSkipVoids() {}
    parseGridLines(_content: string) {
      return new Float32Array();
    }
    parseGridLinesInFrame(content: string, frame: unknown) {
      return parseGridLinesInFrame(content, frame);
    }
    parseAlignmentLines(_content: string) {
      return new Float32Array();
    }
    parseAlignmentLinesInFrame(content: string, frame: unknown) {
      return parseAlignmentLinesInFrame(content, frame);
    }
    parseSymbolicRepresentations(_content: string) {
      return null;
    }
    parseSymbolicRepresentationsInFrame(content: string, frame: unknown) {
      return parseSymbolicRepresentationsInFrame(content, frame);
    }
    exportObj(buffer: Uint8Array, includeNormals: boolean, hidden: Uint32Array, isolated: Uint32Array | undefined) {
      return exportObj(buffer, includeNormals, hidden, isolated);
    }
    doorTopology(buffer: Uint8Array, from: number | undefined, to: number | undefined, spatial: boolean) {
      return doorTopology(buffer, from, to, spatial);
    }
    free() {}
  }

  return {
    init: vi.fn(async () => undefined),
    parseGridLinesInFrame,
    alignmentLines,
    parseAlignmentLinesInFrame,
    symbols,
    parseSymbolicRepresentationsInFrame,
    exportObj,
    doorTopology,
    MockIfcAPI,
  };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasmMocks.init,
  IfcAPI: wasmMocks.MockIfcAPI,
}));

import { GeometryProcessor } from './index.js';

describe('GeometryProcessor streaming and query/export facade', () => {
  beforeEach(() => {
    wasmMocks.init.mockClear();
    wasmMocks.parseGridLinesInFrame.mockClear();
    wasmMocks.parseAlignmentLinesInFrame.mockClear();
    wasmMocks.parseSymbolicRepresentationsInFrame.mockClear();
    wasmMocks.exportObj.mockClear();
    wasmMocks.doorTopology.mockClear();
  });

  it('guards uninitialized overlay/export queries and native-only streaming paths', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    const bytes = new TextEncoder().encode('ISO-10303-21;');

    expect(processor.parseGridLines(bytes)).toBeNull();
    expect(processor.exportObj(bytes)).toBeNull();
    expect(processor.diagnoseGeometry(bytes)).toBeUndefined();
    expect(() => processor.doorTopology(bytes)).toThrow('IFC-Lite not initialized. Call init() first.');

    await expect(processor.processStreamingPath('/tmp/model.ifc').next()).rejects.toThrow(
      'File-path geometry streaming is only available in native desktop builds',
    );
    await expect(processor.processStreamingCache('cache-key').next()).rejects.toThrow(
      'Native cached geometry streaming is only available in native desktop builds',
    );
  });

  it('delegates frame-aware overlay queries, door topology, and exports after init()', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    await processor.init();

    const bytes = new TextEncoder().encode('ISO-10303-21;');
    const frame = { x: 1, y: 2, z: 3, needsShift: true };

    const grid = processor.parseGridLines(bytes, frame);
    expect(grid).toEqual(new Float32Array([1, 2, 3, 4, 5, 6]));
    expect(wasmMocks.parseGridLinesInFrame).toHaveBeenCalledWith('ISO-10303-21;', frame);

    expect(processor.parseAlignmentLines(bytes, frame)).toBe(wasmMocks.alignmentLines);
    expect(wasmMocks.parseAlignmentLinesInFrame).toHaveBeenCalledWith('ISO-10303-21;', frame);

    expect(processor.parseSymbolicRepresentations(bytes, frame)).toBe(wasmMocks.symbols);
    expect(wasmMocks.parseSymbolicRepresentationsInFrame).toHaveBeenCalledWith('ISO-10303-21;', frame);

    const hidden = new Uint32Array([7]);
    const isolated = new Uint32Array();
    expect(processor.exportObj(bytes, false, hidden, isolated)).toEqual(new Uint8Array([79, 66, 74]));
    expect(wasmMocks.exportObj).toHaveBeenCalledWith(bytes, false, hidden, isolated);

    expect(processor.doorTopology(bytes, 1, 2, true)).toBe('{"doors":[]}');
    expect(wasmMocks.doorTopology).toHaveBeenCalledWith(bytes, 1, 2, true);
  });
});
