/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { writeModelMeshesSource } from './model-meshes.js';
import { writeReactAppSource } from './react-app.js';
import { getPinnedPackageVersion, MODULE_WORKER_CONFIG } from '../utils/config-fixers.js';
import { writeGitignore } from '../utils/gitignore.js';

/**
 * Scaffold a standalone React + Vite WebGPU viewer.
 */
export function createReactTemplate(targetDir: string, projectName: string) {
  const geometryVersion = getPinnedPackageVersion('@ifc-lite/geometry');
  const rendererVersion = getPinnedPackageVersion('@ifc-lite/renderer');

  writeFileSync(join(targetDir, 'package.json'), JSON.stringify({
    name: projectName,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'tsc && vite build',
      typecheck: 'tsc --noEmit',
      preview: 'vite preview',
    },
    dependencies: {
      '@ifc-lite/geometry': geometryVersion,
      '@ifc-lite/renderer': rendererVersion,
      react: '^18.2.0',
      'react-dom': '^18.2.0',
    },
    devDependencies: {
      '@types/react': '^18.2.0',
      '@types/react-dom': '^18.2.0',
      '@vitejs/plugin-react': '^5.0.0',
      typescript: '^5.3.0',
      vite: '^7.0.0',
    },
  }, null, 2));

  writeFileSync(join(targetDir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      useDefineForClassFields: true,
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      skipLibCheck: true,
      moduleResolution: 'bundler',
      allowImportingTsExtensions: false,
      resolveJsonModule: true,
      isolatedModules: true,
      noEmit: true,
      jsx: 'react-jsx',
      strict: true,
      esModuleInterop: true,
    },
    include: ['src'],
  }, null, 2));

  writeFileSync(join(targetDir, 'vite.config.ts'), `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
${MODULE_WORKER_CONFIG}  plugins: [react()],
  optimizeDeps: {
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

  writeFileSync(join(targetDir, 'index.html'), `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${projectName}</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
`);

  mkdirSync(join(targetDir, 'src'));

  writeFileSync(join(targetDir, 'src/main.tsx'), `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
`);

  writeReactAppSource(targetDir, projectName);
  writeModelMeshesSource(targetDir);

  writeFileSync(join(targetDir, 'src/styles.css'), `:root {
  color-scheme: dark;
  font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  background: #0b1220;
  color: #e5eefc;
}

* {
  box-sizing: border-box;
}

html,
body,
#root {
  margin: 0;
  min-height: 100%;
  height: 100%;
}

body {
  background:
    radial-gradient(circle at top, rgba(59, 130, 246, 0.18), transparent 30%),
    #0b1220;
}

.app {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  min-height: 100vh;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.5rem;
  border-right: 1px solid rgba(148, 163, 184, 0.18);
  background: rgba(15, 23, 42, 0.92);
  backdrop-filter: blur(16px);
}

.eyebrow,
.label {
  margin: 0 0 0.5rem;
  color: #93c5fd;
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.sidebar h1 {
  margin: 0 0 0.75rem;
  font-size: 1.8rem;
}

.muted {
  margin: 0;
  color: #94a3b8;
  line-height: 1.5;
}

.uploadButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 3rem;
  padding: 0.9rem 1rem;
  border-radius: 0.9rem;
  background: linear-gradient(135deg, #2563eb, #0ea5e9);
  color: white;
  font-weight: 700;
  cursor: pointer;
  transition: transform 0.15s ease, opacity 0.15s ease;
  border: none;
}

.uploadButton:hover:not(:disabled) {
  transform: translateY(-1px);
}

.uploadButton:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.visuallyHiddenInput {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.panel {
  padding: 1rem;
  border: 1px solid rgba(148, 163, 184, 0.18);
  border-radius: 1rem;
  background: rgba(15, 23, 42, 0.7);
}

.panel p {
  margin: 0;
  line-height: 1.5;
}

.panel ul {
  margin: 0;
  padding-left: 1.1rem;
  color: #cbd5e1;
  line-height: 1.6;
}

.viewportShell {
  position: relative;
  min-width: 0;
  min-height: 100vh;
  padding: 1rem;
}

.viewport {
  display: block;
  width: 100%;
  height: calc(100vh - 2rem);
  border-radius: 1rem;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: linear-gradient(180deg, #020617, #0f172a);
  outline: none;
}

@media (max-width: 960px) {
  .app {
    grid-template-columns: 1fr;
  }

  .sidebar {
    border-right: none;
    border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  }

  .viewportShell {
    min-height: 60vh;
  }

  .viewport {
    height: 60vh;
  }
}
`);

  writeGitignore(targetDir);

  writeFileSync(join(targetDir, 'README.md'), `# ${projectName}

React + Vite IFC viewer using [IFC-Lite](https://github.com/LTplus-AG/ifc-lite).

## Quick Start

\`\`\`bash
npm ci
npm run dev
\`\`\`

Open the app in your browser and drop an IFC file onto the viewport.

## Features

- React + Vite developer experience
- IFC-Lite geometry streaming for progressive loading
- WebGPU rendering via \`@ifc-lite/renderer\`
- Drag-and-drop or file picker loading
- Orbit, pan, and zoom camera controls

## Hosting

\`npm run dev\` and \`npm run preview\` send the headers \`Cross-Origin-Opener-Policy: same-origin\` and \`Cross-Origin-Embedder-Policy: require-corp\`. Send them from your own server too, so that the geometry workers can share one copy of the file. Without them the viewer still works, but every worker needs its own copy. For large files it then starts fewer workers, or loads on the main thread.

## Learn More

- [IFC-Lite Documentation](https://ifclite.dev/docs/)
- [Rendering Guide](https://ifclite.dev/docs/guide/rendering/)
- [Geometry Guide](https://ifclite.dev/docs/guide/geometry/)
`);
}
