// SPDX-License-Identifier: MPL-2.0

import { createReadStream } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { addModel, createReport, evaluateGate, validateThresholds } from './report.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    fixtures: { type: 'boolean' }, corpus: { type: 'boolean' }, software: { type: 'boolean' }, measure: { type: 'boolean' },
    gate: { type: 'string' }, json: { type: 'string' }, 'expect-models': { type: 'string' },
  },
});
if ([values.fixtures, values.corpus, positionals.length > 0].filter(Boolean).length !== 1) {
  throw new Error('Usage: node tests/benchmark/gpu-tessellation/run.mjs (--fixtures | --corpus | path [path ...]) [--gate thresholds.json] [--json report.json]');
}
if (values.software && values.measure) throw new Error('Timing requires a hardware adapter');
const expectedModels = values['expect-models'] === undefined ? undefined : Number(values['expect-models']);
if (expectedModels !== undefined && (!Number.isSafeInteger(expectedModels) || expectedModels < 1)) {
  throw new Error('--expect-models must be a positive integer');
}

const fixtures = [
  'tests/fixtures/synthetic-retained/f-c-extrusion.ifc',
  // A fillet tangent on the vertical axis can silently change volume on Metal.
  'tests/benchmark/gpu-tessellation/filleted-beam.ifc',
];
const corpus = new URL('./corpus-models.txt', import.meta.url);
const gateFile = values.gate ?? (values.fixtures ? new URL('./fixture-thresholds.json', import.meta.url) : null);
const thresholds = gateFile ? validateThresholds(JSON.parse(await readFile(gateFile, 'utf8'))) : {};
const port = Number(process.env.PLAYWRIGHT_PORT ?? 5413);
const viewerRequire = createRequire(new URL('../../../apps/viewer/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(viewerRequire.resolve('vite')));

async function discover(path) {
  const item = await stat(path);
  if (item.isFile() && /\.ifc$/i.test(path)) return [path];
  if (!item.isDirectory()) return [];
  const entries = await readdir(path, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const isFixture = /\.ifc$/i.test(entry.name);
    const isGroupLink = entry.isSymbolicLink() && path === resolve(root, 'tests/models');
    if (entry.isDirectory() || isGroupLink || (isFixture && (entry.isFile() || entry.isSymbolicLink()))) {
      files.push(...await discover(resolve(path, entry.name)));
    }
  }
  return files;
}

const files = new Set();
const inputs = values.corpus
  ? (await readFile(corpus, 'utf8')).trim().split(/\r?\n/).map(path => resolve(root, 'tests/models', path))
  : values.fixtures ? fixtures.map(path => resolve(root, path)) : positionals;
for (const path of inputs) {
  for (const f of await discover(resolve(path))) files.add(f);
}
if (!files.size) throw new Error('No IFC fixtures found. Populate tests/models with pnpm fixtures or select an IFC file.');

const server = await createServer({
  root, configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] },
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null },
});
let current;
server.middlewares.use((req, res, next) => {
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>GPU tessellation corpus</title>');
  } else if (req.url === '/corpus-model.ifc' && current) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    const stream = createReadStream(current);
    stream.on('error', error => res.destroy(error));
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } else {
    next();
  }
});

const report = createReport();
report.mode = values.measure ? 'timed' : values.software ? 'software-allowed' : 'hardware';
const launchArgs = process.env.IFC_GPU_CHROME_ARGS?.split(/\s+/).filter(Boolean)
  ?? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan'];
let browser;
try {
  await server.listen();
  browser = process.env.IFC_GPU_CDP_URL
    ? await chromium.connectOverCDP(process.env.IFC_GPU_CDP_URL)
    : await chromium.launch({
        executablePath: process.env.GPU_CHROME,
        args: values.software
          ? ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface']
          : launchArgs,
      });
  const context = await browser.newContext();
  try {
    const runtime = { software: Boolean(values.software), measure: Boolean(values.measure) };
    for (const [index, file] of [...files].sort().entries()) {
      current = file;
      const rel = relative(root, file);
      const model = isAbsolute(rel) || rel.startsWith('../') ? file : rel;
      const page = await context.newPage();
      try {
        await page.goto(`http://127.0.0.1:${port}/`);
        const output = await page.evaluate(async runtime => {
          const { createOracle } = await import('/tests/benchmark/gpu-tessellation/corpus-browser.mjs');
          const oracle = await createOracle(runtime);
          try { return { ...await oracle.run('/corpus-model.ifc'), adapter: oracle.adapter }; }
          finally { oracle.close(); }
        }, runtime);
        if (report.adapter && JSON.stringify(report.adapter) !== JSON.stringify(output.adapter)) {
          throw new Error('WebGPU adapter changed during the run');
        }
        report.adapter = output.adapter;
        addModel(report, model, output);
        console.error(`[${index + 1}/${files.size}] ${model}: ${output.rows.length} class/product pairs`);
      } catch (error) {
        report.modelErrors.push({ model, error: String(error) });
        console.error(`[${index + 1}/${files.size}] ${model}: ${error}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await context.close();
  }

  report.gateFailures = evaluateGate(report, thresholds, expectedModels ?? (values.corpus ? inputs.length : files.size));
  const percent = n => n === null ? '—' : `${n.toFixed(2)}%`;
  console.error('\n| IFC class | Seen | GPU accepted | Coverage | Equivalent | CPU fallback by route | Eligible |');
  console.error('| --- | ---: | ---: | ---: | ---: | --- | --- |');
  for (const [name, s] of Object.entries(report.classes)) {
    const reasons = Object.entries(s.cpuFallback).map(([reason, count]) => `${reason} ${count}`).join(', ');
    const eligible = s.rolloutEligible === null ? '—' : s.rolloutEligible ? 'yes' : 'no';
    console.error(`| ${name} | ${s.seen} | ${s.accepted} | ${percent(s.coveragePercent)} | ${s.passed}/${s.accepted} (${percent(s.equivalencePercent)}) | ${reasons || '—'} | ${eligible} |`);
  }
  if (values.measure) {
    const median = samples => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    console.error('\n| IFC class | Products | CPU ms | GPU ms with readback |');
    console.error('| --- | ---: | ---: | ---: |');
    for (const [name, timing] of Object.entries(report.timings)) {
      console.error(`| ${name} | ${timing.elements} | ${median(timing.cpuMs).toFixed(2)} | ${median(timing.gpuMs).toFixed(2)} |`);
    }
  }
  for (const failure of report.gateFailures) console.error(`Gate: ${failure}`);
  const json = JSON.stringify(report, (_key, value) => (
    typeof value === 'number' && !Number.isFinite(value) ? String(value) : value
  ), 2) + '\n';
  if (values.json) await writeFile(values.json, json);
  else process.stdout.write(json);
  if (report.gateFailures.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
