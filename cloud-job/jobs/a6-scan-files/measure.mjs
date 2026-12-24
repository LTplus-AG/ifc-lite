// node measure.mjs --after <checkout> [--before <checkout>] --dir <scratch folder> [--scale 1] [--runs 3] [--only jumps,ascending] [--limit <blocks>]
// --limit replaces the 2,097,152 blocks of the index for a small --scale (only `after` knows it).
// Both checkouts need installed packages, their package dist folders and packages/wasm/pkg.
// Generates each file, scans it before and after, prints one JSON line per run, and deletes the file again.
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { END, GROUP, HEADER, kinds, record } from './shape.mjs';
const arg = (name, other) => { const i = process.argv.indexOf('--' + name); return i < 0 ? other : process.argv[i + 1]; };
const dir = resolve(arg('dir')), scale = Number(arg('scale', 1)), runs = Number(arg('runs', 3)), here = dirname(fileURLToPath(import.meta.url));
const roots = Object.entries({ before: arg('before'), after: arg('after') }).filter(([, root]) => root);
mkdirSync(dir, { recursive: true });
for (const kind of arg('only', Object.keys(kinds).join()).split(',')) {
  const n = Math.ceil(kinds[kind].records * scale / GROUP) * GROUP, path = join(dir, `a6-14661-${kind}.ifc`), fd = openSync(path, 'w');
  try {
    let text = HEADER;
    for (let i = 0; i < n; i++) { text += record(kind, i, n); if (text.length > 2 ** 22) { writeSync(fd, text); text = ''; } }
    writeSync(fd, text + END);
    closeSync(fd);
    for (let run = 0; run < runs; run++) for (const [name, root] of roots) {
      const viewer = join(resolve(root), 'apps/viewer');
      const { stdout, stderr, status } = spawnSync(join(viewer, 'node_modules/.bin/tsx'), ['--import', './src/test/vite-module-hooks.mjs', join(here, 'run.mjs'), resolve(root), path, kind, String(n), arg('limit', '')], { cwd: viewer, encoding: 'utf8', timeout: 900_000 });
      console.log(name, stdout.split('\n').find(line => line.startsWith('{')) || `status ${status}: ${stderr.slice(-2000)}`);
    }
  } finally { rmSync(path, { force: true }); }
}
