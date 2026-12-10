/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { getViewerHtml } from '../src/viewer-html.js';

/** Extract the document title, which is where the model name is interpolated. */
function titleOf(html: string): string {
  const m = html.match(/<title>([\s\S]*?)<\/title>/);
  assert.ok(m, 'viewer HTML must contain a <title>');
  return m[1];
}

describe('getViewerHtml — model name escaping', () => {
  it('escapes every HTML-significant character in the model name', () => {
    // Absolute expectation derived from the HTML spec's five named
    // references, not from the implementation's own output.
    const title = titleOf(getViewerHtml(`&<>"'`));
    assert.equal(title, `&amp;&lt;&gt;&quot;&#39; — ifc-lite 3D`);
  });

  // One case per character, so a kill names the character whose escape was
  // dropped instead of hiding behind a single combined string.
  for (const [raw, escaped] of [
    ['&', '&amp;'],
    ['<', '&lt;'],
    ['>', '&gt;'],
    ['"', '&quot;'],
    ["'", '&#39;'],
  ] as const) {
    it(`escapes ${JSON.stringify(raw)} as ${escaped}`, () => {
      assert.equal(titleOf(getViewerHtml(`a${raw}b`)), `a${escaped}b — ifc-lite 3D`);
    });
  }

  it('escapes every occurrence, not just the first', () => {
    // The replacements use /g. Without it only the leading character is
    // escaped and the rest of the name still reaches the parser raw.
    assert.equal(titleOf(getViewerHtml('<<<')), '&lt;&lt;&lt; — ifc-lite 3D');
    assert.equal(titleOf(getViewerHtml('a&b&c')), 'a&amp;b&amp;c — ifc-lite 3D');
  });

  it('escapes the ampersand FIRST so escapes are not double-encoded', () => {
    // If `&` were escaped after `<`, "&lt;" would become "&amp;lt;" and the
    // browser would render the literal text "&lt;" instead of "<".
    const title = titleOf(getViewerHtml('a<b'));
    assert.equal(title, 'a&lt;b — ifc-lite 3D');
    assert.doesNotMatch(title, /&amp;lt;/);
  });

  it('neutralises a script-injecting model name', () => {
    const html = getViewerHtml('</title><script>alert(1)</script>');
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(titleOf(html), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  it('neutralises an attribute-breaking model name', () => {
    // Both quote styles must go: a bare " or ' would escape any attribute
    // context the name is later interpolated into.
    const title = titleOf(getViewerHtml(`x" onload="evil()`));
    assert.equal(title, `x&quot; onload=&quot;evil() — ifc-lite 3D`);
    assert.doesNotMatch(title, /x" onload/);
  });

  it('escapes the name at every interpolation site, not only the title', () => {
    // The name is also written into the loading screen and the info panel.
    // A raw copy anywhere is a live injection point.
    const html = getViewerHtml('<img src=x onerror=alert(1)>');
    assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
    assert.equal(
      html.split('&lt;img src=x onerror=alert(1)&gt;').length - 1,
      3,
      'the escaped name must appear at all three interpolation sites',
    );
  });

  it('leaves a name with no special characters byte-for-byte intact', () => {
    // The other direction of the binary signal: escaping must not fire on
    // ordinary names, including non-ASCII ones.
    const title = titleOf(getViewerHtml('Büro-Gebäude_v2 (final).ifc'));
    assert.equal(title, 'Büro-Gebäude_v2 (final).ifc — ifc-lite 3D');
  });

  it('accepts an empty model name', () => {
    assert.equal(titleOf(getViewerHtml('')), ' — ifc-lite 3D');
  });

  it('produces a complete standalone HTML document', () => {
    const html = getViewerHtml('m.ifc');
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<\/html>\s*$/);
    assert.match(html, /<meta charset="utf-8"\/>/);
  });

  it('references only same-origin assets', () => {
    // The viewer must run offline behind `ifc-lite view`; a CDN <script> or
    // remote <link> would make it fail with no network.
    const html = getViewerHtml('m.ifc');
    assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
    assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i);
  });
});

interface MockElement {
  style: Record<string, string>;
  textContent: string;
  title: string;
  innerHTML: string;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  appendChild: () => void;
  addEventListener: () => void;
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
  getContext: (kind: string) => unknown;
}

interface ViewerRuntimeExports {
  mat4: {
    create(): Float32Array;
    multiply(a: Float32Array, b: Float32Array): Float32Array;
  };
  addMeshBatch(meshes: Array<{
    expressId: number;
    ifcType: string;
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    color: [number, number, number, number];
  }>): void;
  entityMap: Map<number, {
    vertexCount: number;
    indexCount: number;
    ifcType: string;
    pickIndex: number;
    boundsMin: [number, number, number];
    boundsMax: [number, number, number];
  }>;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
  fitCamera(): void;
  getCamPos(): [number, number, number];
  handleCommand(cmd: Record<string, unknown>): void;
  colorOverrides: Map<number, [number, number, number, number]>;
  getSection(): { enabled: boolean; plane: [number, number, number, number] };
  getCameraState(): { target: [number, number, number]; dist: number; theta: number; phi: number };
  foldOrigin(positions: Float32Array, origin?: [number, number, number]): Float32Array;
  parseMeshesViaPrePass(
    api: {
      buildPrePassOnce(bytes: Uint8Array): {
        totalJobs: number;
        jobs: Uint32Array;
        unitScale: number;
        rtcOffset: [number, number, number];
        needsShift: boolean;
        voidKeys: Uint32Array;
        voidCounts: Uint32Array;
        voidValues: Uint32Array;
        styleIds: Uint32Array;
        styleColors: Float32Array;
        planeAngleToRadians: number;
        materialElementIds: Uint32Array;
        materialColorCounts: Uint32Array;
        materialColors: Float32Array;
      };
      processGeometryBatch(...args: unknown[]): {
        length: number;
        get(index: number): { expressId: number; free(): void } | undefined;
        free(): void;
      };
      clearPrePassCache(): void;
    },
    content: string,
    opts: {
      batchSize?: number;
      onBatch?: (meshes: Array<{ expressId: number }>, progress: { percent: number }) => void;
      onComplete?: () => void;
    },
  ): Promise<void>;
}

interface ViewerVmResult {
  runtime: ViewerRuntimeExports;
  stats: {
    linkedPrograms: number;
    shaderSources: string[];
    uniformNames: string[];
    bufferUploads: number;
    sseUrls: string[];
  };
}

/** Execute the emitted inline `<script type="module">` in a stubbed browser VM. */
function runViewerScript(modelName: string): ViewerVmResult {
  const html = getViewerHtml(modelName);
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, 'viewer HTML must contain an inline module script');

  let nextHandle = 1;
  const stats = {
    linkedPrograms: 0,
    shaderSources: [] as string[],
    uniformNames: [] as string[],
    bufferUploads: 0,
    sseUrls: [] as string[],
  };

  const glMethods: Record<string, (...args: unknown[]) => unknown> = {
    createShader: () => nextHandle++,
    createProgram: () => nextHandle++,
    createBuffer: () => nextHandle++,
    createVertexArray: () => nextHandle++,
    createTexture: () => nextHandle++,
    createFramebuffer: () => nextHandle++,
    createRenderbuffer: () => nextHandle++,
    getUniformLocation: (_program: unknown, name: unknown) => {
      stats.uniformNames.push(String(name));
      return nextHandle++;
    },
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    shaderSource: (_shader: unknown, source: unknown) => {
      stats.shaderSources.push(String(source));
    },
    linkProgram: () => { stats.linkedPrograms += 1; },
    bufferData: () => { stats.bufferUploads += 1; },
  };
  const gl = new Proxy(glMethods, {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1;
      return () => 0;
    },
  });

  const elements = new Map<string, MockElement>();
  const makeElement = (): MockElement => ({
    style: {},
    textContent: '',
    title: '',
    innerHTML: '',
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    appendChild: () => {},
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: (kind: string) => (kind === 'webgl2' ? gl : null),
  });

  class MockEventSource {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      stats.sseUrls.push(url);
    }
    close(): void {}
  }

  const sandbox: Record<string, unknown> = {
    document: {
      getElementById(id: string): MockElement {
        let el = elements.get(id);
        if (!el) {
          el = makeElement();
          elements.set(id, el);
        }
        return el;
      },
      createElement: () => makeElement(),
    },
    window: {
      devicePixelRatio: 1,
      addEventListener: () => {},
    },
    EventSource: MockEventSource,
    requestAnimationFrame: () => 0,
    setTimeout: (fn: () => void, ms?: number) => {
      if ((ms ?? 0) === 0) queueMicrotask(fn);
      return 1;
    },
    clearTimeout: () => {},
    fetch: async () => ({ status: 204, arrayBuffer: async () => new ArrayBuffer(0) }),
    console: { log: () => {}, warn: () => {}, error: () => {} },
    performance,
    TextEncoder,
    TextDecoder,
  };

  const epilogue = `\nglobalThis.__viewer = {
    mat4,
    addMeshBatch,
    entityMap,
    boundsMin,
    boundsMax,
    fitCamera,
    getCamPos,
    handleCommand,
    colorOverrides,
    foldOrigin,
    parseMeshesViaPrePass,
    getSection: () => ({ enabled: sectionEnabled, plane: sectionPlane }),
    getCameraState: () => ({ target: camTarget, dist: camDist, theta: camTheta, phi: camPhi }),
  };`;
  const context = vm.createContext(sandbox);
  new vm.Script(`${match[1]}${epilogue}`, {
    // Reject browser-only dynamic `/wasm/ifc-lite.js` imports immediately so
    // `loadModel()` settles inside its catch block without touching Node's loader.
    importModuleDynamically: () => Promise.reject(new Error('WASM import disabled in headless VM test')),
  }).runInContext(context);

  return {
    runtime: sandbox.__viewer as ViewerRuntimeExports,
    stats,
  };
}

describe('getViewerHtml — inline client script execution', () => {
  it('submits GLSL ES 3.00 shader sources, looks up uniforms, and exposes mat4 utilities', () => {
    const { runtime, stats } = runViewerScript('house.ifc');
    assert.equal(stats.linkedPrograms, 3, 'main, grid, and pick programs must be linked');
    assert.equal(stats.shaderSources.length, 6, 'three vertex/fragment shader pairs must be submitted');
    for (const src of stats.shaderSources) {
      assert.match(src, /^#version 300 es\b/, 'every shader must target GLSL ES 3.00');
      assert.match(src, /\bvoid\s+main\s*\(\s*\)/, 'every shader must define main()');
      assert.equal(
        (src.match(/\{/g) ?? []).length,
        (src.match(/\}/g) ?? []).length,
        'every submitted shader source must have balanced braces',
      );
    }
    for (const uniform of ['uMVP', 'uNormMat', 'uSectionPlane', 'uSectionEnabled', 'uEdgeStrength', 'uGridY', 'uGridScale', 'uGridExtent']) {
      assert.ok(stats.uniformNames.includes(uniform), `missing uniform lookup: ${uniform}`);
    }
    assert.deepEqual(stats.sseUrls, ['/events']);

    const identity = runtime.mat4.create();
    assert.deepEqual(
      Array.from(identity),
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    );
    const product = runtime.mat4.multiply(identity, identity);
    assert.deepEqual(Array.from(product), Array.from(identity));
  });

  it('ingests mesh batches into entityMap, tracks bounds, and uploads GPU buffers', () => {
    const { runtime, stats } = runViewerScript('house.ifc');
    const beforeUploads = stats.bufferUploads;

    runtime.addMeshBatch([
      {
        expressId: 101,
        ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 4, 0, 0, 4, 3, 2]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.8, 0.8, 0.8, 1],
      },
    ]);

    const wall = runtime.entityMap.get(101);
    assert.ok(wall, 'ingested entity must be recorded in entityMap');
    assert.equal(wall.ifcType, 'IfcWall');
    assert.equal(wall.vertexCount, 3);
    assert.equal(wall.indexCount, 3);
    assert.equal(wall.pickIndex, 1);
    assert.deepEqual(Array.from(runtime.boundsMin), [0, 0, 0]);
    assert.deepEqual(Array.from(runtime.boundsMax), [4, 3, 2]);
    assert.ok(stats.bufferUploads > beforeUploads, 'scene upload must issue bufferData calls');
  });

  it('frames ingested bounds with fitCamera and handles color, section, and camera commands', () => {
    const { runtime } = runViewerScript('house.ifc');

    runtime.addMeshBatch([
      {
        expressId: 202,
        ifcType: 'IfcSlab',
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 4, 6]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.7, 0.7, 0.7, 1],
      },
    ]);

    runtime.fitCamera();
    const fitted = runtime.getCameraState();
    assert.deepEqual(Array.from(fitted.target), [5, 2, 3]);
    assert.equal(fitted.dist, 15);
    const camPos = runtime.getCamPos();
    const dx = camPos[0] - fitted.target[0];
    const dy = camPos[1] - fitted.target[1];
    const dz = camPos[2] - fitted.target[2];
    assert.ok(Math.abs(Math.hypot(dx, dy, dz) - fitted.dist) < 1e-6);

    runtime.handleCommand({ action: 'colorizeEntities', ids: [202], color: [1, 0, 0, 1] });
    assert.deepEqual(Array.from(runtime.colorOverrides.get(202) ?? []), [1, 0, 0, 1]);

    runtime.handleCommand({ action: 'section', axis: 'y', position: 2.5 });
    assert.equal(runtime.getSection().enabled, true);
    assert.deepEqual(Array.from(runtime.getSection().plane), [0, 1, 0, 2.5]);

    runtime.handleCommand({ action: 'clearSection' });
    assert.equal(runtime.getSection().enabled, false);

    runtime.handleCommand({
      action: 'camera',
      state: { target: [1, 2, 3], position: [1, 2, 13] },
    });
    const moved = runtime.getCameraState();
    assert.deepEqual(Array.from(moved.target), [1, 2, 3]);
    assert.ok(Math.abs(moved.dist - 10) < 1e-6);

    runtime.handleCommand({ action: 'reset' });
    assert.equal(runtime.colorOverrides.size, 0);
    assert.equal(runtime.getSection().enabled, false);
    assert.deepEqual(Array.from(runtime.getCameraState().target), [5, 2, 3]);
  });

  it('folds local mesh origins and streams pre-pass batches with deterministic WASM handle cleanup', async () => {
    const { runtime } = runViewerScript('house.ifc');

    const local = new Float32Array([1, 2, 3, 4, 5, 6]);
    const shifted = runtime.foldOrigin(local, [10, 20, 30]);
    assert.deepEqual(Array.from(shifted), [11, 22, 33, 14, 25, 36]);
    assert.strictEqual(runtime.foldOrigin(local, [0, 0, 0]), local);

    const receivedIds: number[] = [];
    const percents: number[] = [];
    let freedMeshes = 0;
    let freedCollections = 0;
    let cacheCleared = 0;
    let completed = 0;

    const mockApi = {
      buildPrePassOnce: () => ({
        totalJobs: 2,
        jobs: new Uint32Array([101, 0, 10, 202, 10, 20]),
        unitScale: 1,
        rtcOffset: [0, 0, 0] as [number, number, number],
        needsShift: false,
        voidKeys: new Uint32Array(0),
        voidCounts: new Uint32Array(0),
        voidValues: new Uint32Array(0),
        styleIds: new Uint32Array(0),
        styleColors: new Float32Array(0),
        planeAngleToRadians: 1,
        materialElementIds: new Uint32Array(0),
        materialColorCounts: new Uint32Array(0),
        materialColors: new Float32Array(0),
      }),
      processGeometryBatch: (_bytes: unknown, jobSlice: unknown) => {
        const ids = Array.from(jobSlice as Uint32Array);
        const batchMeshes = [{ expressId: ids[0], free: () => { freedMeshes += 1; } }];
        return {
          length: batchMeshes.length,
          get: (index: number) => batchMeshes[index],
          free: () => { freedCollections += 1; },
        };
      },
      clearPrePassCache: () => { cacheCleared += 1; },
    };

    await runtime.parseMeshesViaPrePass(mockApi, 'ISO-10303-21;', {
      batchSize: 1,
      onBatch: (meshes, progress) => {
        for (const mesh of meshes) receivedIds.push(mesh.expressId);
        percents.push(progress.percent);
      },
      onComplete: () => { completed += 1; },
    });

    assert.deepEqual(receivedIds, [101, 202]);
    assert.deepEqual(percents, [50, 100]);
    assert.equal(freedMeshes, 2, 'every MeshDataJs handle must be freed');
    assert.equal(freedCollections, 2, 'every MeshCollection handle must be freed');
    assert.equal(cacheCleared, 1, 'pre-pass cache must be cleared in finally');
    assert.equal(completed, 1, 'onComplete must run once after streaming');
  });
});
