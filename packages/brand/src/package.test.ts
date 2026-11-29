/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from '../package.json' with { type: 'json' };
import { readRules } from './css-rules.js';

const root = new URL('../', import.meta.url);
const path = (rel: string) => fileURLToPath(new URL(rel, root));
const pkg: { exports: Record<string, string>; files: string[]; sideEffects: string[] } = manifest;

describe('package.json', () => {
  it.each(Object.entries(pkg.exports))('export %s resolves to a non-empty file', (key, target) => {
    // @source-text-assertion-ok package.json is the published manifest; its exports map is the contract under test.
    expect(key.startsWith('./')).toBe(true);
    expect(existsSync(path(target)), `${key} -> ${target} is missing`).toBe(true);
    expect(statSync(path(target)).size).toBeGreaterThan(0);
  });

  it('publishes every exported file through `files`', () => {
    for (const target of Object.values(pkg.exports)) {
      if (target === './package.json') continue;
      const rel = target.slice(2);
      // @source-text-assertion-ok package.json is the published manifest; its exports map is the contract under test.
      expect(pkg.files.some((f) => rel === f || rel.startsWith(`${f}/`)), `${rel} is exported but not in files`).toBe(true);
    }
  });

  it('marks every stylesheet as a side effect so bundlers keep CSS imports', () => {
    // @source-text-assertion-ok package.json is the published manifest; its exports map is the contract under test.
    const sheets = Object.values(pkg.exports).filter((t) => t.endsWith('.css'));
    expect([...pkg.sideEffects].sort()).toEqual([...sheets].sort());
  });

  it('exports every mark size the README promises', () => {
    for (const size of [16, 32, 48, 64, 96, 180, 192, 512, 1024]) {
      expect(pkg.exports[`./mark/mark-${size}.png`], `mark-${size}.png`).toBe(`./mark/mark-${size}.png`);
    }
  });
});

describe('mark PNGs', () => {
  it.each([16, 32, 48, 64, 96, 180, 192, 512, 1024])('mark-%i.png is a %i px square PNG', (size) => {
    const bytes = readFileSync(path(`mark/mark-${size}.png`));
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    // IHDR width and height, big-endian, at bytes 16 and 20.
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
  });
});

describe('fonts.css', () => {
  // fonts.css is a published artefact, not implementation source: its @font-face
  // declarations are what a browser loads, so reading them is the behaviour.
  const faces = readRules(readFileSync(path('fonts.css'), 'utf8')).filter((r) => r.selector === '@font-face');
  const get = (face: (typeof faces)[number], prop: string) => face.declarations.find((d) => d.property === prop)?.value;

  it('declares six faces: Archivo and Fragment Mono regular and italic, each in latin and latin-ext', () => {
    expect(faces).toHaveLength(6);
  });

  it.each(faces.map((f, i) => [i, f] as const))('face %i swaps, has a unicode-range and points at a shipped woff2', (_i, face) => {
    expect(get(face, 'font-display')).toBe('swap');
    // @source-text-assertion-ok fonts.css is the published artefact; its declarations are its behaviour.
    expect(get(face, 'unicode-range')).toMatch(/^U\+/);
    // @source-text-assertion-ok fonts.css is the published artefact; its declarations are its behaviour.
    const url = /url\("([^"]+)"\) format\("woff2"\)/.exec(get(face, 'src') ?? '')?.[1];
    expect(url).toBeDefined();
    expect(pkg.exports[url as string], `${url} is not exported`).toBe(url);
    expect(existsSync(path(url as string))).toBe(true);
  });

  it('ships the OFL licence of both faces', () => {
    for (const licence of ['./fonts/OFL-Archivo.txt', './fonts/OFL-FragmentMono.txt']) {
      expect(pkg.exports[licence], licence).toBe(licence);
      expect(statSync(path(licence)).size).toBeGreaterThan(0);
    }
  });
});
