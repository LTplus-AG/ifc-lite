/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { writeModelMeshesSource } from './model-meshes.js';
import { getPinnedPackageVersion, MODULE_WORKER_CONFIG } from '../utils/config-fixers.js';
import { writeGitignore } from '../utils/gitignore.js';

/**
 * Scaffold a Three.js IFC viewer project using @ifc-lite/geometry.
 * No WebGPU required — renders via Three.js WebGLRenderer.
 */
export function createThreejsTemplate(targetDir: string, projectName: string) {
  const geometryVersion = getPinnedPackageVersion('@ifc-lite/geometry');

  // package.json
  writeFileSync(join(targetDir, 'package.json'), JSON.stringify({
    name: projectName,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'tsc && vite build',
      preview: 'vite preview',
      typecheck: 'tsc --noEmit',
    },
    dependencies: {
      '@ifc-lite/geometry': geometryVersion,
      three: '^0.183.0',
    },
    devDependencies: {
      '@types/three': '^0.183.0',
      typescript: '^5.3.0',
      vite: '^7.0.0',
    },
  }, null, 2));

  // tsconfig.json
  writeFileSync(join(targetDir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ['src'],
  }, null, 2));

  // vite.config.ts
  writeFileSync(join(targetDir, 'vite.config.ts'), `import { defineConfig } from 'vite';

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
${MODULE_WORKER_CONFIG}  optimizeDeps: {
    // Both packages load files next to their own code. Pre-bundled, Vite 7 no longer finds them.
    exclude: ['@ifc-lite/wasm', '@ifc-lite/geometry'],
  },
  server: {
    headers: isolationHeaders,
  },
  preview: {
    headers: isolationHeaders,
  },
});
`);

  // index.html
  writeFileSync(join(targetDir, 'index.html'), `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${projectName}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: system-ui, sans-serif; background: #1a1a2e; color: #fff; overflow: hidden; }
    #app { display: flex; flex-direction: column; height: 100vh; }
    header { padding: 0.75rem 1rem; background: #16213e; display: flex; gap: 1rem; align-items: center; }
    header h1 { font-size: 1rem; font-weight: 600; }
    #file-input { padding: 0.4rem 0.8rem; background: #0f3460; border: 1px solid #533483; border-radius: 4px; color: #fff; cursor: pointer; }
    #status { color: #888; font-size: 0.85rem; }
    #canvas-container { flex: 1; position: relative; }
    canvas { display: block; width: 100%; height: 100%; }
  </style>
</head>
<body>
  <div id="app">
    <header>
      <h1>${projectName}</h1>
      <input type="file" id="file-input" accept=".ifc" />
      <span id="status">Choose an IFC file to view</span>
    </header>
    <div id="canvas-container">
      <canvas id="viewer"></canvas>
    </div>
  </div>
  <script type="module" src="/src/main.ts"></script>
</body>
</html>
`);

  // src/
  mkdirSync(join(targetDir, 'src'));

  // src/ifc-to-threejs.ts
  writeFileSync(join(targetDir, 'src', 'ifc-to-threejs.ts'), `import * as THREE from 'three';
import type { MeshData } from '@ifc-lite/geometry';

/**
 * Convert a single MeshData into a Three.js Mesh.
 */
export function meshDataToThree(mesh: MeshData): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

  const [r, g, b, a] = mesh.color;
  const material = new THREE.MeshStandardMaterial({
    // IFC colours are sRGB. new THREE.Color(r, g, b) would read them as linear and draw them too pale.
    color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
    transparent: a < 1,
    opacity: a,
    // DoubleSide even for opaque: IFC triangle winding isn't reliably outward,
    // and culling one side of two coincident coplanar walls (a facing wall flush
    // on a thicker one) leaves the survivors z-fighting into a comb along the seam.
    side: THREE.DoubleSide,
    depthWrite: a >= 1,
  });

  const threeMesh = new THREE.Mesh(geometry, material);
  // Fold the per-element local frame: \`positions\` are relative to \`origin\`,
  // so the render position of vertex i is origin + positions[3i..3i+3]. Most
  // elements carry one (it is what keeps building-scale coordinates inside f32
  // precision); dropping it scatters every element to its local offset.
  if (mesh.origin) threeMesh.position.fromArray(mesh.origin);
  threeMesh.userData.expressId = mesh.expressId;
  return threeMesh;
}
`);

  // src/model-meshes.ts
  writeModelMeshesSource(targetDir);

  // src/main.ts
  writeFileSync(join(targetDir, 'src', 'main.ts'), `import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createGeometryProcessor, describeMissing, streamModelMeshes } from './model-meshes.js';
import { meshDataToThree } from './ifc-to-threejs.js';

const canvas = document.getElementById('viewer') as HTMLCanvasElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const status = document.getElementById('status')!;
if (!canvas || !fileInput || !status) {
  throw new Error('Required DOM elements not found: viewer, file-input, or status');
}

// Three.js setup
// logarithmicDepthBuffer spreads depth precision across the scene so the
// near-coplanar surfaces common in IFC (a roof slab on a gable wall, stacked
// wall layers) far from the origin don't z-fight into stair-stepped seams.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a2e);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10000);
camera.position.set(20, 15, 20);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;

// Lighting
scene.add(new THREE.AmbientLight(0xffffff, 1.4));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.8);
dirLight.position.set(50, 80, 50);
scene.add(dirLight);

// IFC-Lite geometry processor
const geometry = createGeometryProcessor();

// Resize
function resize() {
  const container = canvas.parentElement ?? document.body;
  renderer.setSize(container.clientWidth, container.clientHeight);
  camera.aspect = container.clientWidth / container.clientHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// Render loop
(function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
})();

// File loading
// One load at a time. A new file stops the load before it, or the parts of both
// models end up in one scene.
let current = new AbortController();
let running: Promise<void> = Promise.resolve();
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  current.abort();
  const { signal } = (current = new AbortController());
  running = running.then(() => load(file, signal));
});

let model = new THREE.Group();

async function load(file: File, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  status.textContent = 'Loading ' + file.name + '...';

  try {
    await geometry.init();
    const buffer = new Uint8Array(await file.arrayBuffer());
    if (signal.aborted) return;

    // Clear previous model and release GPU resources
    scene.remove(model);
    model.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.geometry.dispose();
      child.material.dispose();
    });
    model = new THREE.Group();
    scene.add(model);

    // Stream geometry
    let count = 0;
    let skipped = 0;
    let partialUnitRefused = false;
    for await (const meshes of streamModelMeshes(geometry, buffer, {
      signal,
      onSkipped: (n) => { skipped = n; },
      onPartialUnitRefused: () => { partialUnitRefused = true; },
    })) {
      if (signal.aborted) return;
      for (const mesh of meshes) {
        model.add(meshDataToThree(mesh));
      }
      count += meshes.length;
      status.textContent = 'Loaded ' + count + ' meshes...';
    }

    if (signal.aborted) return;
    const missing = describeMissing(skipped, partialUnitRefused);
    if (count === 0) {
      status.textContent = missing
        ? file.name + ' — ' + missing + '; nothing left to show'
        : file.name + ' — no drawable parts. An unsupported length unit can also leave nothing to show.';
      return; // nothing to fit the camera to: it stays as it is
    }

    // Fit camera
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const d = Math.max(size.x, size.y, size.z) * 1.5;
    camera.position.set(center.x + d * 0.5, center.y + d * 0.5, center.z + d * 0.5);
    controls.target.copy(center);
    controls.update();
    camera.near = Math.max(size.x, size.y, size.z) * 0.001;
    camera.far = Math.max(size.x, size.y, size.z) * 100;
    camera.updateProjectionMatrix();

    status.textContent = missing
      ? file.name + ' — ' + count + ' meshes (' + missing + ')'
      : file.name + ' — ' + count + ' meshes';
  } catch (err) {
    if (signal.aborted) return;
    status.textContent = 'Error: ' + (err instanceof Error ? err.message : String(err));
    console.error(err);
  }
}
`);

  writeGitignore(targetDir);

  // README
  writeFileSync(join(targetDir, 'README.md'), `# ${projectName}

Three.js IFC viewer using [IFC-Lite](https://github.com/LTplus-AG/ifc-lite).

## Quick Start

\`\`\`bash
npm ci
npm run dev
\`\`\`

Open the URL Vite prints (http://localhost:5173 by default) and pick an IFC file.

No IFC file handy? [AC20-FZK-Haus.ifc](https://github.com/LTplus-AG/ifc-lite/releases/download/fixtures-v1/d42ab0dee01173106c16cd823b4614efe188fa15dd65195d95b9879bec59acc5) is a small public test model.

## Hosting

\`npm run dev\` and \`npm run preview\` send the headers \`Cross-Origin-Opener-Policy: same-origin\` and \`Cross-Origin-Embedder-Policy: require-corp\`. Send them from your own server too, so that the geometry workers can share one copy of the file. Without them the viewer still works, but every worker needs its own copy. For large files it then starts fewer workers, or loads on the main thread.

## Learn More

- [Three.js Integration Guide](https://ifclite.dev/docs/tutorials/threejs-integration/)
- [IFC-Lite Documentation](https://ifclite.dev/docs/)
`);
}
