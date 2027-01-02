/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

function snippet(path, heading, marker = '') {
  const md = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const start = md.indexOf(heading);
  assert.ok(start >= 0, `${path}: missing ${heading}`);
  const section = md.slice(start + heading.length).split(/^(?:#+ |=== )/m)[0];
  const blocks = [...section.matchAll(/^([ \t]*)```typescript\r?\n([\s\S]*?)^\1```\r?$/gm)]
    .map(match => match[2]).filter(body => body.includes(marker));
  assert.equal(blocks.length, 1, `${path}: expected one TypeScript example under ${heading} ${marker}`);
  return blocks[0]; // including indentation, comments and final newline
}

const canvas = "const canvas = document.querySelector('#viewer');\n";
const file = "const file = new File([await (await fetch('/model.ifc')).arrayBuffer()], 'model.ifc');\n";
const buffer = "const buffer = await (await fetch('/model.ifc')).arrayBuffer();\n";
const quickstartDom = "document.body.insertAdjacentHTML('beforeend', " +
  "'<input type=\"file\"><button disabled></button><p role=\"status\"></p><output></output><main></main>');\n";
const quickstartRun = `{
  const status = document.querySelector('p[role="status"]')!;
  const observer = new MutationObserver(() => {
    if (status.textContent?.startsWith('Could not show ')) {
      observer.disconnect();
      throw new Error(status.textContent);
    }
  });
  observer.observe(status, { childList: true, characterData: true, subtree: true });
  const transfer = new DataTransfer();
  transfer.items.add(new File([await (await fetch('/model.ifc')).arrayBuffer()], 'model.ifc'));
  input.files = transfer.files;
  input.dispatchEvent(new Event('change'));
}
`;
const streaming = `import { GeometryProcessor } from '@ifc-lite/geometry';
import { Renderer } from '@ifc-lite/renderer';
const processor = new GeometryProcessor();
const renderer = new Renderer(canvas);
await Promise.all([processor.init(), renderer.init()]);
`;

export function prepareExamples() {
  const guide = 'docs/guide/quickstart.md';
  // The README hands over the parts; only the upload is added here.
  const geometryReadme = snippet('packages/geometry/README.md', '## Load placed geometry');
  const streamGuide = snippet('docs/guide/geometry.md', '### Streaming Example');
  assert.ok(streamGuide.includes('.processAdaptive('), 'The geometry guide streaming example no longer calls processAdaptive');
  const upload = "import { Renderer } from '@ifc-lite/renderer';\n" +
    'const renderer = new Renderer(canvas);\nawait renderer.init();\nrenderer.loadGeometry(meshes);\n';
  const typeLibrary = canvas + buffer + `import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import { Renderer } from '@ifc-lite/renderer';

const geometry = new GeometryProcessor({ enableInstancing: false });
const renderer = new Renderer(canvas);
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
try {
  await Promise.all([geometry.init(), renderer.init()]);
  const meshes: MeshData[] = [];
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unsupported length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) throw new Error('Geometry incomplete');
  }
  const model = selectModelMeshes(meshes).filter((m) => !notBuilt.includes(m.ifcType ?? ''));
  if (!model.length) throw new Error('No geometry');
  const upload = renderer.loadGeometry(model);
  if (upload.ok === false) throw new Error(upload.reason);
  renderer.fitToView();
  if (!renderer.renderWithResult()) throw new Error('The picture was not drawn');
} finally {
  geometry.dispose();
}
`;
  const sources = {
    index: canvas + buffer + snippet('docs/index.md', '=== "3D viewer (WebGPU)"'),
    quickstart: quickstartDom + snippet(guide, '### 2. Or Add to Existing Project', '// main.ts') + quickstartRun,
    renderer: snippet('packages/renderer/README.md', '## Render an IFC model'),
    streaming: canvas + geometryReadme + upload,
    // The streaming guide on the main thread: no guide example calls processStreaming any more.
    mainThread: canvas + buffer + streamGuide.replace('.processAdaptive(', '.processStreaming('),
    streamGuide: canvas + buffer + streamGuide,
    typeLibrary,
    // Negative control: an upload and a render request alone leave a blank canvas.
    blank: canvas + file + streaming + `const meshes = [];
for await (const event of processor.processAdaptive(new Uint8Array(await file.arrayBuffer()))) {
  if (event.type === 'batch') meshes.push(...event.meshes);
}
renderer.loadGeometry(meshes);
renderer.requestRender();
`,
    original: canvas + file + snippet('scripts/consumer/incomplete-readme.md', '## View in 3D'),
  };

  // Vite resolves every application import (including the observer's) from
  // the temporary consumer's npm install, outside the monorepo.
  copyFileSync(new URL('./observe.mjs', import.meta.url), 'observe.mjs');
  for (const [name, source] of Object.entries(sources)) writeFileSync(`recipe-${name}.ts`, source);
  writeFileSync('index.html', '<canvas id="viewer" width="640" height="480"></canvas>' +
    '<script type="module" src="/browser-entry.mjs"></script>');
  writeFileSync('browser-entry.mjs', `import { finish } from './observe.mjs';
const recipes = import.meta.glob('./recipe-*.ts');
await recipes['./recipe-' + location.search.slice(1) + '.ts']();
window.receipt = await finish();
`);
  return Object.keys(sources).filter(name => name !== 'original' && name !== 'blank');
}
