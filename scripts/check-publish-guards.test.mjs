/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for the pre-merge publish guards (scripts/check-publish-guards.mjs,
 * scripts/lib/publish-guards.mjs): (a) unresolved `catalog:` specs in published
 * packages, (b) public packages without a listed npm trusted publisher. Each
 * has a positive and a negative case, on the pure functions and on the CLI
 * over a synthetic tree, plus a run over this repository's real tree.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findMissingTrustedPublishers,
  findUnresolvedCatalogSpecs,
  parseWorkspaceCatalogs,
  trustCommand,
} from './lib/publish-guards.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'check-publish-guards.mjs');

// ── catalog parsing ─────────────────────────────────────────────────────────

test('parses the default catalog and named catalogs, block style', () => {
  const cats = parseWorkspaceCatalogs(
    [
      'packages:',
      "  - 'packages/*'",
      'catalog:',
      '  esbuild: ^0.28.2',
      "  'react': ^19.0.0 # comment",
      'catalogs:',
      '  legacy:',
      '    react: ^18.3.1',
      '  empty: {}',
      'onlyBuiltDependencies:',
      "  - 'esbuild'",
    ].join('\n'),
  );
  assert.deepEqual([...cats.get('default')].sort(), ['esbuild', 'react']);
  assert.deepEqual([...cats.get('legacy')], ['react']);
  assert.deepEqual([...cats.get('empty')], []);
  assert.equal(cats.size, 3);
});

test('a workspace with no catalog keys defines no catalogs (the real file today)', () => {
  const cats = parseWorkspaceCatalogs("packages:\n  - 'packages/*'\nonlyBuiltDependencies:\n  - 'esbuild'\n");
  assert.equal(cats.size, 0);
});

test('an inline catalog map it cannot read is refused, not guessed', () => {
  assert.throws(() => parseWorkspaceCatalogs('catalog: { esbuild: ^0.28.2 }\n'), /use block style/);
});

// ── guard (a) ───────────────────────────────────────────────────────────────

const mcp = (spec, extra = {}) => ({
  path: 'packages/mcp/package.json',
  json: { name: '@ifc-lite/mcp', version: '1.0.0', devDependencies: { esbuild: spec }, ...extra },
});

test('(a) negative: the packages/mcp case — `catalog:` with no catalog defined — fails, naming file and dep', () => {
  const problems = findUnresolvedCatalogSpecs([mcp('catalog:')], new Map());
  assert.equal(problems.length, 1);
  assert.match(problems[0], /packages\/mcp\/package\.json devDependencies\.esbuild = "catalog:"/);
  assert.match(problems[0], /defines no default catalog/);
});

test('(a) negative: a named catalog, or an entry, that does not exist fails', () => {
  const cats = new Map([['default', new Set(['react'])]]);
  assert.match(findUnresolvedCatalogSpecs([mcp('catalog:')], cats)[0], /has no entry for esbuild/);
  assert.match(findUnresolvedCatalogSpecs([mcp('catalog:build')], cats)[0], /no catalog `build`/);
});

test('(a) positive: resolvable catalog specs, concrete ranges and private packages pass', () => {
  const cats = new Map([['default', new Set(['esbuild'])], ['build', new Set(['esbuild'])]]);
  assert.deepEqual(findUnresolvedCatalogSpecs([mcp('catalog:'), mcp('catalog:default'), mcp('catalog:build')], cats), []);
  assert.deepEqual(findUnresolvedCatalogSpecs([mcp('^0.28.2')], new Map()), []);
  assert.deepEqual(findUnresolvedCatalogSpecs([mcp('catalog:', { private: true })], new Map()), []);
});

// ── guard (b) ───────────────────────────────────────────────────────────────

const pkg = (name, extra = {}) => ({ path: `packages/${name.split('/').pop()}/package.json`, json: { name, version: '1.0.0', ...extra } });

test('(b) negative: a new public package that is not listed fails with the npm trust command', () => {
  const { problems } = findMissingTrustedPublishers([pkg('@ifc-lite/a'), pkg('@ifc-lite/new-thing')], ['@ifc-lite/a']);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /@ifc-lite\/new-thing is a public package with no npm trusted publisher/);
  assert.ok(
    problems[0].includes(
      'npm trust github @ifc-lite/new-thing --file release.yml --repo LTplus-AG/ifc-lite --env release-publish --allow-publish',
    ),
    problems[0],
  );
  assert.match(problems[0], /2FA/);
  assert.match(problems[0], /add "@ifc-lite\/new-thing" to scripts\/npm-trusted-publishers\.json/);
});

test('(b) positive: listed public packages and unlisted PRIVATE packages pass; a stale entry is only a note', () => {
  const { problems, stale } = findMissingTrustedPublishers(
    [pkg('@ifc-lite/a'), pkg('@ifc-lite/internal', { private: true })],
    ['@ifc-lite/a', '@ifc-lite/retired'],
  );
  assert.deepEqual(problems, []);
  assert.deepEqual(stale, ['@ifc-lite/retired']);
  assert.equal(
    trustCommand('@ifc-lite/x'),
    'npm trust github @ifc-lite/x --file release.yml --repo LTplus-AG/ifc-lite --env release-publish --allow-publish',
  );
});

test('(b) the list is seeded with the packages configured on 2026-11-29', () => {
  const list = JSON.parse(readFileSync(join(HERE, 'npm-trusted-publishers.json'), 'utf8')).packages;
  for (const name of ['@ifc-lite/a2ui', '@ifc-lite/validate', '@ifc-lite/source-bimcollab']) {
    // @source-text-assertion-ok data-file pin: the subject IS the parsed JSON list guard (b) reads, not source text
    assert.ok(list.includes(name), name);
  }
  assert.deepEqual(list, [...list].sort(), 'keep scripts/npm-trusted-publishers.json sorted');
  assert.equal(new Set(list).size, list.length, 'no duplicates');
});

// ── CLI over a synthetic tree ───────────────────────────────────────────────

function tree({ workspace = "packages:\n  - 'packages/*'\n", listed = [], packages = [] }) {
  const root = mkdtempSync(join(tmpdir(), 'publish-guards-'));
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), workspace);
  writeFileSync(join(root, 'scripts', 'npm-trusted-publishers.json'), JSON.stringify({ packages: listed }));
  for (const p of packages) {
    const dir = join(root, 'packages', p.name.split('/').pop());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(p));
  }
  return root;
}

const cli = (root) => {
  const r = spawnSync(process.execPath, [CLI, '--root', root], { encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test('CLI positive: a clean tree exits 0', () => {
  const root = tree({ listed: ['@x/a'], packages: [{ name: '@x/a', version: '1.0.0', devDependencies: { esbuild: '^0.28.2' } }] });
  const { status, out } = cli(root);
  assert.equal(status, 0, out);
  assert.match(out, /1 public package\(s\)/);
  rmSync(root, { recursive: true, force: true });
});

test('CLI negative: both guards fire as ::error annotations and exit 1', () => {
  const root = tree({
    listed: [],
    packages: [{ name: '@x/a', version: '1.0.0', devDependencies: { esbuild: 'catalog:' } }],
  });
  const { status, out } = cli(root);
  assert.equal(status, 1, out);
  assert.match(out, /::error title=Unresolved catalog spec::packages\/a\/package\.json devDependencies\.esbuild/);
  assert.match(out, /::error title=No npm trusted publisher::.*npm trust github @x\/a --file release\.yml/);
  rmSync(root, { recursive: true, force: true });
});

test('CLI: an unreadable tree exits 2, not 0', () => {
  const root = mkdtempSync(join(tmpdir(), 'publish-guards-empty-'));
  const { status } = cli(root);
  assert.equal(status, 2);
  rmSync(root, { recursive: true, force: true });
});

test('this repository: every public package has a listed trusted publisher', () => {
  // Guard (b) over the real tree. Guard (a) is exercised on the real tree by
  // the CI step itself; asserting it here would tie this test to #12004.
  const { status, out } = cli(join(HERE, '..'));
  assert.doesNotMatch(out, /No npm trusted publisher/, out);
  assert.notEqual(status, 2, out);
});

test('CLI: examples/* is walked too — it is a workspace glob, so a public example would be published', () => {
  const root = tree({ listed: ['@x/a'], packages: [{ name: '@x/a', version: '1.0.0' }] });
  const dir = join(root, 'examples', 'demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@x/demo', version: '1.0.0', dependencies: { y: 'catalog:' } }));
  const { status, out } = cli(root);
  assert.equal(status, 1, out);
  assert.match(out, /examples\/demo\/package\.json dependencies\.y = "catalog:"/);
  assert.match(out, /No npm trusted publisher::examples\/demo\/package\.json: @x\/demo/);
  // A private example (the repo's real case) is ignored by both guards.
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@x/demo', private: true, dependencies: { y: 'catalog:' } }));
  assert.equal(cli(root).status, 0);
  rmSync(root, { recursive: true, force: true });
});

test('the walk covers every pnpm-workspace.yaml package glob', async () => {
  const { PARENTS } = await import('./check-publish-guards.mjs');
  const globs = readFileSync(join(HERE, '..', 'pnpm-workspace.yaml'), 'utf8')
    .split('\n')
    // @source-text-assertion-ok config-data pin: the subject IS pnpm-workspace.yaml's package globs, which the walk must cover
    .map((l) => /^\s*-\s*'?([\w-]+)\/\*'?\s*$/.exec(l)?.[1])
    .filter(Boolean);
  assert.ok(globs.length > 0);
  for (const g of globs) assert.ok(PARENTS.includes(g), `workspace glob ${g}/* is not walked`);
});
