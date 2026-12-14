/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFileSync } from 'fs';
import { join } from 'path';

/** Write the native-server client example scripts. */
export function writeServerNativeExamples(targetDir: string): void {
  // src/example.ts
  writeFileSync(join(targetDir, 'src', 'example.ts'), `/**
 * IFC-Lite Native Server Example
 *
 * This example demonstrates using the IFC-Lite server with native binary.
 * No Docker required - the binary is downloaded and run automatically.
 *
 * Usage:
 *   1. Start the server: npm run server:start
 *   2. In another terminal: npm run example ./your-model.ifc
 */

import { IfcServerClient } from '@ifc-lite/server-client';
import { readFileSync, existsSync } from 'fs';

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:8080';

async function main() {
  const client = new IfcServerClient({
    baseUrl: SERVER_URL,
    timeout: 300000,
  });

  // Check server
  console.log('Checking server health...');
  try {
    const health = await client.health();
    console.log(\`Server status: \${health.status}\`);
  } catch (error) {
    console.error('Failed to connect to server.');
    console.error('Start it with: npm run server:start');
    process.exit(1);
  }

  const ifcPath = process.argv[2];
  if (!ifcPath) {
    console.log(\`
Usage: npm run example <path-to-ifc-file>

Example:
  npm run example ./model.ifc
\`);
    return;
  }

  if (!existsSync(ifcPath)) {
    console.error(\`File not found: \${ifcPath}\`);
    process.exit(1);
  }

  const nodeBuffer = readFileSync(ifcPath);
  const buffer = nodeBuffer.buffer.slice(
    nodeBuffer.byteOffset,
    nodeBuffer.byteOffset + nodeBuffer.byteLength,
  ) as ArrayBuffer;
  console.log(\`\\nParsing: \${ifcPath}\`);
  console.log(\`File size: \${(nodeBuffer.length / 1024 / 1024).toFixed(2)} MB\`);

  const startTime = performance.now();

  try {
    const parquetAvailable = await client.isParquetSupported();

    if (parquetAvailable) {
      console.log('Using Parquet format (15x smaller)');
      const result = await client.parseParquet(buffer);
      const elapsed = performance.now() - startTime;

      console.log(\`\\nComplete in \${elapsed.toFixed(0)}ms\`);
      console.log(\`  Meshes: \${result.meshes.length}\`);
      console.log(\`  Payload: \${(result.parquet_stats.payload_size / 1024).toFixed(1)} KB\`);

      if (result.stats) {
        console.log(\`  Triangles: \${result.stats.total_triangles}\`);
      }
    } else {
      console.log('Using JSON format');
      const result = await client.parse(buffer);
      const elapsed = performance.now() - startTime;

      console.log(\`\\nComplete in \${elapsed.toFixed(0)}ms\`);
      console.log(\`  Meshes: \${result.meshes.length}\`);
    }
  } catch (error) {
    console.error('Parse failed:', error);
    process.exit(1);
  }
}

main().catch(console.error);
`);

  // src/example-stream.ts
  writeFileSync(join(targetDir, 'src', 'example-stream.ts'), `/**
 * IFC-Lite Native Server Streaming Example
 *
 * For large files (>50MB) - geometry arrives in batches.
 *
 * Usage:
 *   1. Start the server: npm run server:start
 *   2. In another terminal: npm run example:stream ./large-model.ifc
 */

import { IfcServerClient } from '@ifc-lite/server-client';
import { readFileSync, existsSync } from 'fs';

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:8080';

async function main() {
  const client = new IfcServerClient({
    baseUrl: SERVER_URL,
    timeout: 600000,
  });

  try {
    await client.health();
    console.log('Server connected');
  } catch {
    console.error('Server not available. Start with: npm run server:start');
    process.exit(1);
  }

  const ifcPath = process.argv[2];
  if (!ifcPath || !existsSync(ifcPath)) {
    console.log('Usage: npm run example:stream <path-to-ifc-file>');
    process.exit(1);
  }

  const parquetAvailable = await client.isParquetSupported();
  if (!parquetAvailable) {
    console.error('Streaming requires parquet-wasm and apache-arrow.');
    console.error('Install with: npm install parquet-wasm apache-arrow');
    process.exit(1);
  }

  const nodeBuffer = readFileSync(ifcPath);
  const buffer = nodeBuffer.buffer.slice(
    nodeBuffer.byteOffset,
    nodeBuffer.byteOffset + nodeBuffer.byteLength,
  ) as ArrayBuffer;
  console.log(\`\\nStreaming: \${ifcPath} (\${(nodeBuffer.length / 1024 / 1024).toFixed(1)} MB)\`);

  const startTime = performance.now();
  let totalMeshes = 0;

  try {
    const result = await client.parseParquetStream(buffer, (batch) => {
      totalMeshes += batch.meshes.length;
      console.log(\`  Batch #\${batch.batch_number}: +\${batch.meshes.length} meshes (total: \${totalMeshes})\`);
    });

    const elapsed = performance.now() - startTime;
    console.log(\`\\nComplete in \${elapsed.toFixed(0)}ms\`);
    console.log(\`  Total meshes: \${result.total_meshes}\`);

  } catch (error) {
    console.error('Streaming failed:', error);
    process.exit(1);
  }
}

main().catch(console.error);
`);
}
