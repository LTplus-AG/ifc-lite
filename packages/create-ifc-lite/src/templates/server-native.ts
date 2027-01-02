/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { writeServerNativeExamples } from './server-native-examples.js';
import { MESH_COUNT_NOTE } from './server-meshes-readme.js';
import { getPinnedPackageVersion } from '../utils/config-fixers.js';

/**
 * Scaffold a native-binary IFC processing server with TypeScript client examples.
 * No Docker required -- the server binary is downloaded and run via npm scripts.
 */
export function createServerNativeTemplate(targetDir: string, projectName: string) {
  const serverBinVersion = getPinnedPackageVersion('@ifc-lite/server-bin');
  const serverClientVersion = getPinnedPackageVersion('@ifc-lite/server-client');

  // package.json
  writeFileSync(join(targetDir, 'package.json'), JSON.stringify({
    name: projectName,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: 'IFC processing server (native binary) with TypeScript client',
    scripts: {
      'server:start': 'npx @ifc-lite/server-bin',
      'server:download': 'npx @ifc-lite/server-bin download',
      'server:info': 'npx @ifc-lite/server-bin info',
      'example': 'npx tsx src/example.ts',
      'example:stream': 'npx tsx src/example-stream.ts',
      'build': 'tsc',
      'typecheck': 'tsc --noEmit',
    },
    dependencies: {
      '@ifc-lite/server-bin': serverBinVersion,
      '@ifc-lite/server-client': serverClientVersion,
    },
    devDependencies: {
      'typescript': '^5.3.0',
      'tsx': '^4.0.0',
      '@types/node': '^20.0.0',
    },
    optionalDependencies: {
      'parquet-wasm': '^0.7.2',
      'apache-arrow': '^17.0.0',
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
      outDir: 'dist',
      declaration: true,
      lib: ['ES2022'],
    },
    include: ['src'],
    exclude: ['node_modules', 'dist'],
  }, null, 2));

  // .env.example
  writeFileSync(join(targetDir, '.env.example'), `# IFC-Lite Server Configuration (Native Binary)
# These environment variables configure the server

# =============================================================================
# SERVER SETTINGS
# =============================================================================

# Server port
PORT=8080

# Log level: error, warn, info, debug, trace
RUST_LOG=info

# =============================================================================
# FILE PROCESSING
# =============================================================================

# Maximum IFC file size in megabytes
MAX_FILE_SIZE_MB=500

# Request timeout in seconds
REQUEST_TIMEOUT_SECS=300

# Number of worker threads for parallel processing
# Default: number of CPU cores
WORKER_THREADS=4

# =============================================================================
# STREAMING
# =============================================================================

# Initial batch size for fast first frame
INITIAL_BATCH_SIZE=100

# Maximum batch size for throughput
MAX_BATCH_SIZE=1000

# =============================================================================
# CACHING
# =============================================================================

# Cache directory (relative or absolute path)
CACHE_DIR=./.cache

# Days after it was written that a cache entry expires (0 = keep until deleted)
CACHE_MAX_AGE_DAYS=7
`);

  // .gitignore
  writeFileSync(join(targetDir, '.gitignore'), `# Dependencies
node_modules/

# Build output
dist/

# Environment files
.env
.env.local
.env.*.local

# Cache directory
.cache/

# IDE
.idea/
.vscode/
*.swp
*.swo

# OS
.DS_Store
Thumbs.db

# Logs
*.log
npm-debug.log*
`);

  // Create src directory
  mkdirSync(join(targetDir, 'src'));

  writeServerNativeExamples(targetDir);

  // src/index.ts
  writeFileSync(join(targetDir, 'src', 'index.ts'), `/**
 * ${projectName} - IFC Processing Server (Native Binary)
 *
 * Re-exports for custom integrations.
 */

export { IfcServerClient } from '@ifc-lite/server-client';
export type {
  ServerConfig,
  ParseResponse,
  ParquetParseResponse,
  StreamEvent,
  HealthResponse,
  MetadataResponse,
} from '@ifc-lite/server-client';

export const DEFAULT_SERVER_URL = 'http://localhost:8080';
`);

  // README.md
  writeFileSync(join(targetDir, 'README.md'), `# ${projectName}

Native-binary IFC processing server (\`npx @ifc-lite/server-bin\`, port 8080) for local trials, without Docker. For production and containerized deployments, use \`npx create-ifc-lite my-server --template server\` (Docker, port 3001).

## Quick Start

\`\`\`bash
# Install dependencies (downloads server binary automatically)
npm ci

# Start the server
npm run server:start

# In another terminal, run the example
npm run example ./your-model.ifc
\`\`\`

${MESH_COUNT_NOTE}
Leave them out when you draw the model: the [Server Guide](https://ifclite.dev/docs/guide/server/#parseparquetstream)
shows how.

## Features

| Feature | Description |
|---------|-------------|
| **No Docker Required** | Native binary runs directly |
| **Auto-Download** | Binary downloaded on first run |
| **Cross-Platform** | macOS, Linux, Windows support |
| **Content-Addressable Cache** | Same file = instant response |

## Scripts

| Command | Description |
|---------|-------------|
| \`npm run server:start\` | Start the IFC-Lite server |
| \`npm run server:download\` | Download binary without starting |
| \`npm run server:info\` | Show platform and binary info |
| \`npm run example\` | Basic parsing example |
| \`npm run example:stream\` | Streaming example for large files |

## Configuration

Set environment variables (or the matching kebab-case flags) to configure the server:

\`\`\`bash

# Debug logging
RUST_LOG=debug npm run server:start

# Multiple options, as variables or as flags (--port sets PORT)
PORT=3001 WORKER_THREADS=8 npm run server:start
npm run server:start -- --port 3001 --worker-threads 8
\`\`\`

See \`.env.example\` for all options.

## API Endpoints

| Endpoint | Description |
|----------|-------------|
| \`GET /api/v1/health\` | Health check |
| \`POST /api/v1/parse\` | Full parse (JSON) |
| \`POST /api/v1/parse/parquet\` | Full parse (Parquet) |
| \`POST /api/v1/parse/parquet-stream\` | Streaming parse |
| \`GET /api/v1/cache/check/:hash\` | Check cache |

## Supported Platforms

| Platform | Architecture | Status |
|----------|--------------|--------|
| macOS | Intel (x64) | ✅ |
| macOS | Apple Silicon (arm64) | ✅ |
| Linux | x64 | ✅ |
| Linux | arm64 | ✅ |
| Windows | x64 | ✅ |

## Alternatives

If native binaries don't work for your platform:

\`\`\`bash
# Use Docker instead
npx create-ifc-lite my-app --template server
\`\`\`

## Learn More

- [IFC-Lite Documentation](https://ifclite.dev/docs/)
- [GitHub Repository](https://github.com/LTplus-AG/ifc-lite)
`);

  console.log('  Created package.json');
  console.log('  Created tsconfig.json');
  console.log('  Created .env.example');
  console.log('  Created .gitignore');
  console.log('  Created src/example.ts');
  console.log('  Created src/example-stream.ts');
  console.log('  Created src/index.ts');
  console.log('  Created README.md');
}
