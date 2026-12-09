/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12776: a drawing that carries its own grid (`Drawing2D.gridSymbols`) asks the
 * annotation overlay to leave that store's grid out, so a plan does not draw every axis
 * twice, while a sibling model's grid stays in the overlay.
 * Driven through the real hook and the real symbolic parse of a two-axis IfcGrid
 * beside an IfcAnnotation outline, both loose (no storey), surfaced via `fallbackY`.
 */

import '@/test/setup-dom.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { installInProcessOverlayWorker } from '@/test/overlay-worker-shim.js';
import { useSymbolicAnnotationsForDrawing, type DrawingAnnotationData } from './useSymbolicAnnotations.js';

let restore: Array<() => void> = [];

before(() => {
  const upstream = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    if (href.startsWith('file:')) {
      return new Response(await readFile(fileURLToPath(href)), { headers: { 'content-type': 'application/wasm' } });
    }
    return upstream(input, init);
  };
  const hadStreaming = 'instantiateStreaming' in WebAssembly;
  const streaming = WebAssembly.instantiateStreaming;
  Reflect.deleteProperty(WebAssembly, 'instantiateStreaming');
  const shim = installInProcessOverlayWorker();
  restore = [
    () => shim.restore(),
    () => { globalThis.fetch = upstream; },
    () => { if (hadStreaming) WebAssembly.instantiateStreaming = streaming; },
  ];
});
after(() => { for (const undo of restore) undo(); });

const GRID_AND_ANNOTATION_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('grid overlay #12776'),'2;1');
FILE_NAME('grid.ifc','2026-12-08T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((10.,0.));
#12=IFCCARTESIANPOINT((5.,-3.));
#13=IFCCARTESIANPOINT((5.,3.));
#20=IFCPOLYLINE((#10,#11));
#21=IFCPOLYLINE((#12,#13));
#30=IFCGRIDAXIS('A',#20,.T.);
#31=IFCGRIDAXIS('1',#21,.T.);
#40=IFCLOCALPLACEMENT($,#5);
#41=IFCGRID('1xScRe4drECQ4DMSqUjd6d',$,'Grid',$,$,#40,$,(#30),(#31),$);
#50=IFCCARTESIANPOINT((0.,0.));
#51=IFCCARTESIANPOINT((1.,0.));
#52=IFCCARTESIANPOINT((1.,1.));
#55=IFCPOLYLINE((#50,#51,#52,#50));
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#55));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('2xScRe4drECQ4DMSqUjd6d',$,'Outline',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
`;

async function parseStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(GRID_AND_ANNOTATION_IFC);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/** Overlay lines once the parse has landed (the annotation outline is always there). */
async function overlayLines(gridDrawnFor: object | null): Promise<DrawingAnnotationData['lines']> {
  let latest: DrawingAnnotationData = { lines: [], texts: [], fills: [], exportTexts: [], exportFills: [] };
  function Harness(): null {
    latest = useSymbolicAnnotationsForDrawing({ enabled: true, axis: 'down', sectionPosWorld: 0, viewDepth: 1.2, flipped: false, fallbackY: 0, gridDrawnFor });
    return null;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root!: Root;
  await act(async () => { root = createRoot(container); root.render(<Harness />); });
  try {
    const deadline = Date.now() + 4000;
    while (latest.lines.length === 0 && Date.now() < deadline) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    }
    return latest.lines;
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}

/** The grid's two axes in the overlay's plan frame: y = 0 (axis A) and x = 5 (axis 1). */
const isGridAxisLine = ({ line: { start, end } }: DrawingAnnotationData['lines'][number]) =>
  (start.y === 0 && end.y === 0 && Math.abs(start.x - end.x) === 10) || (start.x === 5 && end.x === 5 && Math.abs(start.y - end.y) === 6);

describe('the drawing overlay leaves the grid to the drawing (#12776)', () => {
  it('draws the grid axes by default, beside the annotation', async () => {
    useViewerStore.setState({ ifcDataStore: await parseStore() });
    const lines = await overlayLines(null);
    assert.equal(lines.filter(isGridAxisLine).length, 2, `grid axes in the overlay: ${JSON.stringify(lines.map((l) => l.line))}`);
  });

  it('leaves the grid out, and keeps the annotation, when the drawing draws this store\'s grid', async () => {
    const store = await parseStore();
    useViewerStore.setState({ ifcDataStore: store });
    const lines = await overlayLines(store);
    assert.ok(lines.length > 0, 'the annotation outline is still drawn');
    assert.equal(lines.filter(isGridAxisLine).length, 0);
  });

  it('keeps the grid of a store the drawing did not parse (a federated sibling)', async () => {
    useViewerStore.setState({ ifcDataStore: await parseStore() });
    const lines = await overlayLines(await parseStore());
    assert.equal(lines.filter(isGridAxisLine).length, 2);
  });
});
