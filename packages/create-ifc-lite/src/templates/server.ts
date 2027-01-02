/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { writeServerClientFiles } from './server-client-files.js';
import { DRAW_MESHES, MESH_COUNT_NOTE } from './server-meshes-readme.js';
import { getPinnedPackageVersion } from '../utils/config-fixers.js';

/**
 * Scaffold a Docker-based IFC processing server with TypeScript client examples.
 */
export function createServerTemplate(targetDir: string, projectName: string) {
  const serverClientVersion = getPinnedPackageVersion('@ifc-lite/server-client');

  // docker-compose.yml - Production configuration
  writeFileSync(join(targetDir, 'docker-compose.yml'), `# IFC-Lite Server - Production Configuration
# Start with: docker compose up -d

services:
  ifc-server:
    image: ghcr.io/ltplus-ag/ifc-lite-server:latest
    container_name: ${projectName}-server
    ports:
      - "\${PORT:-3001}:8080"
    volumes:
      - ifc-cache:/app/cache
    environment:
      - RUST_LOG=\${RUST_LOG:-info}
      - MAX_FILE_SIZE_MB=\${MAX_FILE_SIZE_MB:-500}
      - REQUEST_TIMEOUT_SECS=\${REQUEST_TIMEOUT_SECS:-300}
      - WORKER_THREADS=\${WORKER_THREADS:-4}
      - INITIAL_BATCH_SIZE=\${INITIAL_BATCH_SIZE:-100}
      - MAX_BATCH_SIZE=\${MAX_BATCH_SIZE:-1000}
      - CACHE_MAX_AGE_DAYS=\${CACHE_MAX_AGE_DAYS:-7}
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/api/v1/health"]
      interval: 30s
      timeout: 3s
      retries: 3
      start_period: 5s
    restart: unless-stopped

volumes:
  ifc-cache:
    name: ${projectName}-cache
`);

  // docker-compose.dev.yml - Development configuration with live logs
  writeFileSync(join(targetDir, 'docker-compose.dev.yml'), `# IFC-Lite Server - Development Configuration
# Start with: docker compose -f docker-compose.dev.yml up

services:
  ifc-server:
    image: ghcr.io/ltplus-ag/ifc-lite-server:latest
    container_name: ${projectName}-server-dev
    ports:
      - "\${PORT:-3001}:8080"
    volumes:
      - ./cache:/app/cache  # Local cache directory for inspection
    environment:
      - RUST_LOG=debug,tower_http=debug,ifc_lite_server=debug
      - MAX_FILE_SIZE_MB=\${MAX_FILE_SIZE_MB:-500}
      - REQUEST_TIMEOUT_SECS=\${REQUEST_TIMEOUT_SECS:-300}
      - WORKER_THREADS=\${WORKER_THREADS:-4}
      - INITIAL_BATCH_SIZE=\${INITIAL_BATCH_SIZE:-100}
      - MAX_BATCH_SIZE=\${MAX_BATCH_SIZE:-1000}
      - CACHE_MAX_AGE_DAYS=\${CACHE_MAX_AGE_DAYS:-30}
    # No restart in dev - easier to debug
`);

  // .env.example - Documented environment variables
  writeFileSync(join(targetDir, '.env.example'), `# IFC-Lite Server Configuration
# Copy this file to .env and modify as needed

# =============================================================================
# SERVER SETTINGS
# =============================================================================

# Port to expose the server on (maps to internal port 8080)
PORT=3001

# Log level: error, warn, info, debug, trace
# Use "debug" for development, "info" for production
RUST_LOG=info

# =============================================================================
# FILE PROCESSING
# =============================================================================

# Maximum IFC file size in megabytes
# Larger files need more memory and processing time
MAX_FILE_SIZE_MB=500

# Request timeout in seconds
# Increase for very large files (500MB+)
REQUEST_TIMEOUT_SECS=300

# Number of worker threads for parallel geometry processing
# Default: number of CPU cores
# Reduce if running alongside other services
WORKER_THREADS=4

# =============================================================================
# STREAMING (Progressive Rendering)
# =============================================================================

# Initial batch size for fast first frame (first 3 batches)
# Smaller = faster first render, but more HTTP overhead
INITIAL_BATCH_SIZE=100

# Maximum batch size for throughput (batches 11+)
# Larger = better throughput, but longer waits between updates
MAX_BATCH_SIZE=1000

# =============================================================================
# CACHING
# =============================================================================

# How long to keep cached results (in days)
# Cached files are served instantly without reprocessing
CACHE_MAX_AGE_DAYS=7
`);

  // Copy .env.example to .env
  writeFileSync(join(targetDir, '.env'), `# IFC-Lite Server Configuration
# See .env.example for all available options with documentation

PORT=3001
RUST_LOG=info
MAX_FILE_SIZE_MB=500
WORKER_THREADS=4
`);

  // .gitignore
  writeFileSync(join(targetDir, '.gitignore'), `# Dependencies
node_modules/

# Build output
dist/

# Environment files (keep .env.example)
.env
.env.local
.env.*.local

# Cache directory (when using dev compose)
cache/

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

  // .dockerignore
  writeFileSync(join(targetDir, '.dockerignore'), `node_modules
dist
.git
.gitignore
*.md
.env
.env.*
cache
`);

  // package.json
  writeFileSync(join(targetDir, 'package.json'), JSON.stringify({
    name: projectName,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: 'IFC processing server with TypeScript client',
    scripts: {
      'example': 'npx tsx src/example.ts',
      'example:stream': 'npx tsx src/example-stream.ts',
      'server:start': 'docker compose up -d',
      'server:stop': 'docker compose down',
      'server:logs': 'docker compose logs -f',
      'server:dev': 'docker compose -f docker-compose.dev.yml up',
      'build': 'tsc',
      'typecheck': 'tsc --noEmit',
    },
    dependencies: {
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

  // Create src directory
  mkdirSync(join(targetDir, 'src'));

  writeServerClientFiles(targetDir, projectName);

  // README.md
  writeFileSync(join(targetDir, 'README.md'), `# ${projectName}

Docker IFC processing server using [IFC-Lite](https://github.com/LTplus-AG/ifc-lite), for production and containerized deployments (port 3001). For a local trial without Docker, use \`npx create-ifc-lite my-server --template server-native\` (\`npx @ifc-lite/server-bin\`, port 8080).

## Quick Start

\`\`\`bash
# 1. Start the server
docker compose up -d

# 2. Install client dependencies
npm ci

# 3. Run the example (replace with your IFC file)
npm run example ./your-model.ifc
\`\`\`

## Features

| Feature | Description |
|---------|-------------|
| **Content-Addressable Cache** | Same file = instant response (no reprocessing) |
| **Parquet Format** | Compact binary geometry payloads |
| **Streaming** | Progressive geometry for large files |
| **Parallel Processing** | Multi-threaded geometry processing |

## Architecture

\`\`\`
┌─────────────────┐     ┌──────────────────┐     ┌─────────────┐
│  Your App       │────▶│  IFC-Lite Server │────▶│  Cache      │
│  (TypeScript)   │◀────│  (Docker)        │◀────│  (Volume)   │
└─────────────────┘     └──────────────────┘     └─────────────┘
\`\`\`

## Scripts

| Command | Description |
|---------|-------------|
| \`npm run example\` | Basic parsing example |
| \`npm run example:stream\` | Streaming example for large files |
| \`npm run server:start\` | Start server in background |
| \`npm run server:stop\` | Stop server |
| \`npm run server:logs\` | View server logs |
| \`npm run server:dev\` | Start with debug logging |

## Configuration

Copy \`.env.example\` to \`.env\` to customize:

| Variable | Default | Description |
|----------|---------|-------------|
| \`PORT\` | 3001 | Server port |
| \`MAX_FILE_SIZE_MB\` | 500 | Max upload size |
| \`WORKER_THREADS\` | 4 | Parallel processing threads |
| \`CACHE_MAX_AGE_DAYS\` | 7 | Cache retention |

See \`.env.example\` for all options with documentation.

## API Endpoints

| Endpoint | Description |
|----------|-------------|
| \`GET /api/v1/health\` | Health check |
| \`POST /api/v1/parse\` | Full parse (JSON response) |
| \`POST /api/v1/parse/parquet\` | Full parse (Parquet) |
| \`POST /api/v1/parse/parquet-stream\` | Streaming parse (SSE + Parquet) |
| \`GET /api/v1/cache/check/:hash\` | Check if file is cached |

## Client Usage

### Basic Parse

\`\`\`typescript
import { IfcServerClient } from '@ifc-lite/server-client';

const client = new IfcServerClient({
  baseUrl: 'http://localhost:3001'
});

const result = await client.parseParquet(ifcBuffer);
console.log(\`Meshes: \${result.meshes.length}\`);
\`\`\`

${MESH_COUNT_NOTE}

### Streaming (Large Files)

${DRAW_MESHES}

### Cache-First Pattern

\`\`\`typescript
// Client automatically:
// 1. Computes file hash locally
// 2. Checks server cache
// 3. Skips upload if cached (instant response!)
const result = await client.parseParquet(ifcBuffer);
\`\`\`

## Production Deployment

### Railway / Render / Fly.io

The Docker image works on any container platform:

\`\`\`bash
# Pull and run
docker pull ghcr.io/ltplus-ag/ifc-lite-server:latest
docker run -p 8080:8080 -v ifc-cache:/app/cache ghcr.io/ltplus-ag/ifc-lite-server
\`\`\`

### Environment Variables

Set these in your deployment platform:

\`\`\`
PORT=8080
MAX_FILE_SIZE_MB=500
WORKER_THREADS=4
CACHE_MAX_AGE_DAYS=30
RUST_LOG=info
\`\`\`

## Learn More

- [IFC-Lite Documentation](https://ifclite.dev/docs/)
- [Server Guide](https://ifclite.dev/docs/guide/server/)
- [GitHub Repository](https://github.com/LTplus-AG/ifc-lite)
`);

  console.log('  Created docker-compose.yml');
  console.log('  Created docker-compose.dev.yml');
  console.log('  Created .env.example');
  console.log('  Created .env');
  console.log('  Created package.json');
  console.log('  Created tsconfig.json');
  console.log('  Created src/example.ts');
  console.log('  Created src/example-stream.ts');
  console.log('  Created src/index.ts');
  console.log('  Created README.md');
  console.log('  Created .gitignore');
  console.log('  Created .dockerignore');
}
