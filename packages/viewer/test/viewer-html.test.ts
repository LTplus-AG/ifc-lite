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
    hasTexture?: boolean;
    uvs?: Float32Array;
    textureRgba?: Uint8Array;
    textureUrl?: string;
    textureId?: number;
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

interface SubDataUpload {
  offset: number;
  values: number[];
}

interface ViewerVmResult {
  runtime: ViewerRuntimeExports;
  elements: Map<string, MockElement>;
  loaded: Promise<void>;
  stats: {
    prePassCalls: number;
    linkedPrograms: number[];
    shaderTypes: Map<number, number>;
    shaderSourcesByHandle: Map<number, string>;
    attachedShadersByProgram: Map<number, number[]>;
    linkedAttachedByProgram: Map<number, number[]>;
    uniformsByProgram: Map<number, string[]>;
    vaoAttribBuffers: Map<number, Map<number, number>>;
    subDataByBuffer: Map<number, SubDataUpload[]>;
    sseUrls: string[];
    warnings: string[];
  };
}

interface MockWasmApiFactory {
  (): Record<string, unknown>;
}

const GL_VERTEX_SHADER = 0x8b31;
const GL_FRAGMENT_SHADER = 0x8b30;
const GL_ARRAY_BUFFER = 0x8892;
const GL_ELEMENT_ARRAY_BUFFER = 0x8893;

/** Execute the emitted inline `<script type="module">` in a stubbed browser VM. */
function runViewerScript(
  modelName: string,
  response = new Response(null, { status: 204 }),
  wasmApiFactory?: MockWasmApiFactory,
): ViewerVmResult {
  const html = getViewerHtml(modelName);
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, 'viewer HTML must contain an inline module script');

  let nextHandle = 1;
  let boundVao = 0;
  const boundBufferByTarget = new Map<number, number>();
  const stats: ViewerVmResult['stats'] = {
    prePassCalls: 0,
    linkedPrograms: [],
    shaderTypes: new Map(),
    shaderSourcesByHandle: new Map(),
    attachedShadersByProgram: new Map(),
    linkedAttachedByProgram: new Map(),
    uniformsByProgram: new Map(),
    vaoAttribBuffers: new Map(),
    subDataByBuffer: new Map(),
    sseUrls: [],
    warnings: [],
  };

  const glConstants: Record<string, number> = {
    VERTEX_SHADER: GL_VERTEX_SHADER,
    FRAGMENT_SHADER: GL_FRAGMENT_SHADER,
    ARRAY_BUFFER: GL_ARRAY_BUFFER,
    ELEMENT_ARRAY_BUFFER: GL_ELEMENT_ARRAY_BUFFER,
  };
  const glMethods: Record<string, (...args: unknown[]) => unknown> = {
    createShader: (type: unknown) => {
      const handle = nextHandle++;
      stats.shaderTypes.set(handle, Number(type));
      return handle;
    },
    createProgram: () => nextHandle++,
    createBuffer: () => nextHandle++,
    createVertexArray: () => nextHandle++,
    createTexture: () => nextHandle++,
    createFramebuffer: () => nextHandle++,
    createRenderbuffer: () => nextHandle++,
    getUniformLocation: (program: unknown, name: unknown) => {
      const p = Number(program);
      const list = stats.uniformsByProgram.get(p) ?? [];
      list.push(String(name));
      stats.uniformsByProgram.set(p, list);
      return nextHandle++;
    },
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    shaderSource: (shader: unknown, source: unknown) => {
      stats.shaderSourcesByHandle.set(Number(shader), String(source));
    },
    attachShader: (program: unknown, shader: unknown) => {
      const p = Number(program);
      const list = stats.attachedShadersByProgram.get(p) ?? [];
      list.push(Number(shader));
      stats.attachedShadersByProgram.set(p, list);
    },
    linkProgram: (program: unknown) => {
      const p = Number(program);
      stats.linkedPrograms.push(p);
      stats.linkedAttachedByProgram.set(p, [...(stats.attachedShadersByProgram.get(p) ?? [])]);
    },
    bindVertexArray: (vao: unknown) => {
      boundVao = vao == null ? 0 : Number(vao);
    },
    bindBuffer: (target: unknown, buffer: unknown) => {
      boundBufferByTarget.set(Number(target), buffer == null ? 0 : Number(buffer));
    },
    vertexAttribPointer: (index: unknown) => {
      if (boundVao === 0) return;
      const buf = boundBufferByTarget.get(GL_ARRAY_BUFFER) ?? 0;
      let attribs = stats.vaoAttribBuffers.get(boundVao);
      if (!attribs) {
        attribs = new Map();
        stats.vaoAttribBuffers.set(boundVao, attribs);
      }
      attribs.set(Number(index), buf);
    },
    bufferSubData: (target: unknown, offset: unknown, data: unknown) => {
      const buf = boundBufferByTarget.get(Number(target)) ?? 0;
      const values = ArrayBuffer.isView(data) ? Array.from(data as Float32Array | Uint32Array) : [];
      const list = stats.subDataByBuffer.get(buf) ?? [];
      list.push({ offset: Number(offset), values });
      stats.subDataByBuffer.set(buf, list);
    },
  };
  const gl = new Proxy(glMethods, {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      if (typeof prop === 'string' && prop in glConstants) return glConstants[prop];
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
    fetch: async () => response,
    wasmStub: {
      default: async () => {},
      IfcAPI: wasmApiFactory
        ? function MockIfcApi() {
            return wasmApiFactory();
          }
        : class {
            buildPrePassOnce() {
              stats.prePassCalls++;
              return { totalJobs: 0 };
            }
          },
    },
    console: {
      log: () => {},
      warn: (...args: unknown[]) => {
        stats.warnings.push(args.map(String).join(' '));
      },
      error: () => {},
    },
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
  // Supply the browser-only module and retain the page's own startup promise.
  const page = match[1]
    .replace("import('/wasm/ifc-lite.js')", 'wasmStub')
    .replace('loadModel();', 'globalThis.loaded = loadModel();');
  new vm.Script(page + epilogue).runInContext(context);

  return {
    runtime: sandbox.__viewer as ViewerRuntimeExports,
    elements,
    loaded: sandbox.loaded as Promise<void>,
    stats,
  };
}

describe('getViewerHtml — inline client script execution', () => {
  it('shows a 403 without reading the error body or parsing it as IFC (#11534)', async () => {
    const response = new Response('Model unavailable', { status: 403 });
    const { loaded, elements, stats } = runViewerScript('house.ifc', response);
    await loaded;
    assert.equal(elements.get('loading-text')?.textContent,
      'Error: The model file is unavailable or was replaced. Reopen the viewer.');
    assert.notEqual(elements.get('loading')?.style.display, 'none');
    assert.equal(response.bodyUsed, false);
    assert.equal(stats.prePassCalls, 0);
  });

  it('parses a successful download and leaves an empty viewer waiting for commands', async () => {
    const model = runViewerScript('house.ifc', new Response('ISO-10303-21;'));
    const empty = runViewerScript('empty.ifc');
    await Promise.all([model.loaded, empty.loaded]);
    assert.equal(model.stats.prePassCalls, 1);
    assert.equal(model.elements.get('loading')?.style.display, 'none');
    assert.equal(empty.stats.prePassCalls, 0);
    assert.equal(empty.elements.get('model-stats')?.textContent, 'Empty scene — waiting for geometry');
  });

  it('links each program with vertex/fragment shaders, looks up per-program uniforms, and multiplies non-commuting matrices', () => {
    const { runtime, stats } = runViewerScript('house.ifc');
    assert.equal(stats.linkedPrograms.length, 3, 'main, grid, and pick programs must be linked');
    const [mainProg, gridProg, pickProg] = stats.linkedPrograms;

    assert.equal(stats.shaderSourcesByHandle.size, 6, 'three vertex/fragment shader pairs must be submitted');
    for (const src of stats.shaderSourcesByHandle.values()) {
      assert.match(src, /^#version 300 es\b/, 'every shader must target GLSL ES 3.00');
      assert.match(src, /\bvoid\s+main\s*\(\s*\)/, 'every shader must define main()');
      assert.equal(
        (src.match(/\{/g) ?? []).length,
        (src.match(/\}/g) ?? []).length,
        'every submitted shader source must have balanced braces',
      );
    }

    const expectedProgramShaders: Array<[number, RegExp, RegExp]> = [
      [mainProg, /\buNormMat\b/, /\buEdgeStrength\b/],
      [gridProg, /\buGridY\b/, /\buGridExtent\b/],
      [pickProg, /\baPickCol\b/, /\bvPickCol\b/],
    ];
    for (const [program, vsPattern, fsPattern] of expectedProgramShaders) {
      const attached = stats.linkedAttachedByProgram.get(program) ?? [];
      assert.equal(attached.length, 2, 'each linked program must attach both vertex and fragment shaders before linkProgram');
      const vs = attached.find((h) => stats.shaderTypes.get(h) === GL_VERTEX_SHADER);
      const fs = attached.find((h) => stats.shaderTypes.get(h) === GL_FRAGMENT_SHADER);
      assert.ok(vs !== undefined && fs !== undefined, 'each program must attach one VERTEX_SHADER and one FRAGMENT_SHADER');
      assert.match(stats.shaderSourcesByHandle.get(vs) ?? '', vsPattern);
      assert.match(stats.shaderSourcesByHandle.get(fs) ?? '', fsPattern);
    }

    assert.deepEqual(stats.uniformsByProgram.get(mainProg), ['uMVP', 'uNormMat', 'uSectionPlane', 'uSectionEnabled', 'uEdgeStrength']);
    assert.deepEqual(stats.uniformsByProgram.get(gridProg), ['uMVP', 'uGridY', 'uGridScale', 'uGridExtent']);
    assert.deepEqual(stats.uniformsByProgram.get(pickProg), ['uMVP']);
    assert.deepEqual(stats.sseUrls, ['/events']);

    const identity = runtime.mat4.create();
    assert.deepEqual(
      Array.from(identity),
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    );
    const scaleX2 = new Float32Array([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const translateX3 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1]);
    assert.deepEqual(
      Array.from(runtime.mat4.multiply(scaleX2, translateX3)),
      [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 6, 0, 0, 1],
    );
    assert.deepEqual(
      Array.from(runtime.mat4.multiply(translateX3, scaleX2)),
      [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1],
    );
  });

  it('ingests mesh batches into entityMap, tracks bounds, and uploads positions and dense pick RGB bytes to GPU buffers', () => {
    const { runtime, stats } = runViewerScript('house.ifc');
    const namespacedId = 16_800_101;
    const expectedPositions = [0, 0, 0, 4, 0, 0, 4, 3, 2];

    runtime.addMeshBatch([
      {
        expressId: namespacedId,
        ifcType: 'IfcWall',
        positions: new Float32Array(expectedPositions),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.8, 0.8, 0.8, 1],
      },
    ]);

    const wall = runtime.entityMap.get(namespacedId);
    assert.ok(wall, 'ingested entity must be recorded in entityMap');
    assert.equal(wall.ifcType, 'IfcWall');
    assert.equal(wall.vertexCount, 3);
    assert.equal(wall.indexCount, 3);
    assert.equal(wall.pickIndex, 1);
    assert.deepEqual(Array.from(runtime.boundsMin), [0, 0, 0]);
    assert.deepEqual(Array.from(runtime.boundsMax), [4, 3, 2]);

    // First VAO created during script startup is gridVao; ingestion creates main vao then pickVao.
    const vaos = [...stats.vaoAttribBuffers.values()];
    assert.ok(vaos.length >= 3, 'grid, main, and pick VAOs must be configured');
    const mainPosBuffer = vaos[1].get(0);
    const pickColBuffer = vaos[2].get(1);
    assert.ok(mainPosBuffer && pickColBuffer, 'main position and pick color buffers must be bound to their VAOs');

    const posUploads = stats.subDataByBuffer.get(mainPosBuffer) ?? [];
    assert.equal(posUploads.length, 1, 'position buffer must receive geometry via bufferSubData');
    assert.equal(posUploads[0].offset, 0);
    assert.deepEqual(posUploads[0].values, expectedPositions);

    const pickUploads = stats.subDataByBuffer.get(pickColBuffer) ?? [];
    assert.equal(pickUploads.length, 1, 'pick color buffer must receive encoded pick RGB values via bufferSubData');
    assert.equal(pickUploads[0].offset, 0);
    const pickBytes = pickUploads[0].values.map((v) => Math.round(v * 255));
    assert.deepEqual(
      pickBytes,
      [0, 0, 1, 255, 0, 0, 1, 255, 0, 0, 1, 255],
      'each vertex must encode dense pickIndex 1 as [0, 0, 1], not namespaced expressId 16_800_101',
    );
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

  it('meshes each project of a merged file in its own length and angle units (#14634)', async () => {
    const { runtime } = runViewerScript('house.ifc');
    const calls: Array<{ ids: number[]; unitScale: unknown; angle: unknown }> = [];
    const received: number[] = [];
    let freed = 0;
    const none = new Uint32Array(0);
    const prePass = {
      totalJobs: 3,
      jobs: new Uint32Array([101, 0, 10, 202, 10, 20, 303, 20, 30]),
      unitScale: 0.001,
      rtcOffset: [0, 0, 0] as [number, number, number],
      needsShift: false,
      voidKeys: none, voidCounts: none, voidValues: none,
      styleIds: none, styleColors: new Float32Array(0),
      planeAngleToRadians: 1,
      materialElementIds: none, materialColorCounts: none, materialColors: new Float32Array(0),
      projectUnits: {
        jobIds: new Uint32Array([202]), jobClasses: new Uint32Array([1]),
        lengthScales: new Float64Array([0.001, 1]), planeAngles: new Float64Array([1, 0.5]),
      },
    };
    await runtime.parseMeshesViaPrePass({
      buildPrePassOnce: () => prePass,
      processGeometryBatch: (...args: unknown[]) => {
        const ids = Array.from(args[1] as Uint32Array).filter((_, i) => i % 3 === 0);
        calls.push({ ids, unitScale: args[2], angle: args[12] });
        return {
          length: ids.length,
          get: (index: number) => ({ expressId: ids[index], free: () => {} }),
          free: () => { freed += 1; },
        };
      },
      clearPrePassCache: () => {},
    }, 'ISO-10303-21;', { onBatch: (meshes) => { received.push(...meshes.map((mesh) => mesh.expressId)); } });

    assert.deepEqual(calls, [
      { ids: [101, 303], unitScale: 0.001, angle: 1 },
      { ids: [202], unitScale: 1, angle: 0.5 },
    ]);
    assert.deepEqual(received, [101, 303, 202]);
    assert.equal(freed, 2);
  });

  it('surfaces a HUD notice and console warning when a streamed WASM mesh carries surface textures or UVs', async () => {
    const none = new Uint32Array(0);
    const { loaded, elements, stats } = runViewerScript(
      'textured.ifc',
      new Response('ISO-10303-21;'),
      () => ({
        buildPrePassOnce: () => ({
          totalJobs: 1,
          jobs: new Uint32Array([25, 0, 10]),
          unitScale: 1,
          rtcOffset: [0, 0, 0],
          needsShift: false,
          voidKeys: none,
          voidCounts: none,
          voidValues: none,
          styleIds: none,
          styleColors: new Float32Array(0),
          planeAngleToRadians: 1,
          materialElementIds: none,
          materialColorCounts: none,
          materialColors: new Float32Array(0),
        }),
        processGeometryBatch: () => {
          const mesh = {
            expressId: 25,
            ifcType: 'IfcWall',
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            origin: new Float64Array([0, 0, 0]),
            color: new Float32Array([0.8, 0.8, 0.8, 1]),
            hasTexture: true,
            textureId: 25,
            textureRgba: new Uint8Array([255, 0, 0, 255]),
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
            free: () => {},
          };
          return {
            length: 1,
            get: (index: number) => (index === 0 ? mesh : undefined),
            free: () => {},
          };
        },
        clearPrePassCache: () => {},
      }),
    );

    await loaded;

    const notice = elements.get('texture-notice');
    assert.equal(notice?.style.display, 'block');
    assert.match(notice?.textContent ?? '', /Surface textures omitted: 1 textured mesh \(1 entity\)/);
    assert.equal(stats.warnings.length, 1);
    assert.match(stats.warnings[0], /Surface textures omitted: 1 textured mesh \(1 entity\)/);
  });

  it('does not show a texture omission notice or console warning for untextured meshes', async () => {
    const none = new Uint32Array(0);
    const { loaded, elements, stats } = runViewerScript(
      'plain.ifc',
      new Response('ISO-10303-21;'),
      () => ({
        buildPrePassOnce: () => ({
          totalJobs: 1,
          jobs: new Uint32Array([101, 0, 10]),
          unitScale: 1,
          rtcOffset: [0, 0, 0],
          needsShift: false,
          voidKeys: none,
          voidCounts: none,
          voidValues: none,
          styleIds: none,
          styleColors: new Float32Array(0),
          planeAngleToRadians: 1,
          materialElementIds: none,
          materialColorCounts: none,
          materialColors: new Float32Array(0),
        }),
        processGeometryBatch: () => {
          const mesh = {
            expressId: 101,
            ifcType: 'IfcWall',
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            origin: new Float64Array([0, 0, 0]),
            color: new Float32Array([0.8, 0.8, 0.8, 1]),
            hasTexture: false,
            textureId: 0,
            textureRgba: new Uint8Array(0),
            uvs: new Float32Array(0),
            free: () => {},
          };
          return {
            length: 1,
            get: (index: number) => (index === 0 ? mesh : undefined),
            free: () => {},
          };
        },
        clearPrePassCache: () => {},
      }),
    );

    await loaded;

    const notice = elements.get('texture-notice');
    assert.notEqual(notice?.style.display, 'block');
    assert.equal(notice?.textContent ?? '', '');
    assert.equal(stats.warnings.length, 0);
  });

  it('reports UV-only and external textureUrl meshes in addMeshBatch without warning on untextured meshes', () => {
    const { runtime, elements, stats } = runViewerScript('mixed.ifc');

    runtime.addMeshBatch([
      {
        expressId: 1,
        ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.8, 0.8, 0.8, 1],
      },
    ]);
    assert.notEqual(elements.get('texture-notice')?.style.display, 'block');
    assert.equal(stats.warnings.length, 0);

    runtime.addMeshBatch([
      {
        expressId: 2,
        ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.8, 0.8, 0.8, 1],
        uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      },
      {
        expressId: 3,
        ifcType: 'IfcSlab',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.7, 0.7, 0.7, 1],
        textureUrl: 'textures/brick.png',
      },
    ]);

    const notice = elements.get('texture-notice');
    assert.equal(notice?.style.display, 'block');
    assert.match(notice?.textContent ?? '', /Surface textures omitted: 2 textured meshes \(2 entities\)/);
    assert.equal(stats.warnings.length, 1);
    assert.match(stats.warnings[0], /2 textured meshes \(2 entities\)/);
  });
});
