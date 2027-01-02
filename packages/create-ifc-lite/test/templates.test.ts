/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/utils/config-fixers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/config-fixers.js')>();
  return { ...actual, getPinnedPackageVersion: () => '1.0.0-test' };
});

import { createBasicTemplate } from '../src/templates/basic.js';
import { createReactTemplate } from '../src/templates/react.js';
import { createServerNativeTemplate } from '../src/templates/server-native.js';
import { createServerTemplate } from '../src/templates/server.js';

describe('scaffold templates', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'ifclite-templates-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(workDir, { recursive: true, force: true });
  });

  it('scaffolds the basic template with parseModel and completeness check', () => {
    createBasicTemplate(workDir, 'demo-basic');

    for (const rel of ['package.json', 'tsconfig.json', 'src/index.ts', 'README.md']) {
      expect(existsSync(join(workDir, rel))).toBe(true);
    }

    const index = readFileSync(join(workDir, 'src/index.ts'), 'utf8');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(index).toContain("import { parseModel } from '@ifc-lite/parser'");
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(index).toContain("report.completeness !== 'complete'");
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(index).not.toContain('parseColumnar');
  });

  it('scaffolds the react template files and project heading', () => {
    createReactTemplate(workDir, 'demo-react');

    const pkg = JSON.parse(readFileSync(join(workDir, 'package.json'), 'utf8')) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('demo-react');
    expect(pkg.dependencies['@ifc-lite/geometry']).toBe('1.0.0-test');

    for (const rel of ['vite.config.ts', 'index.html', 'src/main.tsx', 'src/App.tsx', 'src/styles.css', 'README.md']) {
      expect(existsSync(join(workDir, rel))).toBe(true);
    }

    const app = readFileSync(join(workDir, 'src/App.tsx'), 'utf8');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(app).toContain('<h1>demo-react</h1>');
  });

  it('scaffolds the server-native template files and example URL', () => {
    createServerNativeTemplate(workDir, 'demo-native');

    const pkg = JSON.parse(readFileSync(join(workDir, 'package.json'), 'utf8')) as {
      name: string;
      optionalDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('demo-native');
    expect(pkg.optionalDependencies['parquet-wasm']).toBe('^0.7.2');

    for (const rel of ['tsconfig.json', '.env.example', '.gitignore', 'src/example.ts', 'src/example-stream.ts', 'src/index.ts', 'README.md']) {
      expect(existsSync(join(workDir, rel))).toBe(true);
    }

    const example = readFileSync(join(workDir, 'src/example.ts'), 'utf8');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(example).toContain('http://localhost:8080');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(example).not.toContain('15x smaller');
  });

  it('scaffolds the Docker server template files and client defaults', () => {
    createServerTemplate(workDir, 'demo-server');

    const pkg = JSON.parse(readFileSync(join(workDir, 'package.json'), 'utf8')) as {
      name: string;
      optionalDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('demo-server');
    expect(pkg.optionalDependencies['parquet-wasm']).toBe('^0.7.2');

    for (const rel of [
      'docker-compose.yml',
      'docker-compose.dev.yml',
      '.env.example',
      '.env',
      '.gitignore',
      '.dockerignore',
      'tsconfig.json',
      'src/example.ts',
      'src/example-stream.ts',
      'src/index.ts',
      'README.md',
    ]) {
      expect(existsSync(join(workDir, rel))).toBe(true);
    }

    const index = readFileSync(join(workDir, 'src/index.ts'), 'utf8');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(index).toContain("export const DEFAULT_SERVER_URL = 'http://localhost:3001';");

    const example = readFileSync(join(workDir, 'src/example.ts'), 'utf8');
    // @source-text-assertion-ok asserts on the scaffolder's emitted output file in temp dir, not unexecuted production source
    expect(example).not.toContain('15x smaller');
  });
});
