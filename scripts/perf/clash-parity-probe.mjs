#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-browser bit-exact parity probe: compares the new multi-worker Rust/WASM
 * clash pipeline against the original sequential TypeScript oracle
 * (`gatherClashElements` + `createClashEngine({ backend: 'ts' })` + `findDuplicates`)
 * on the EXACT same loaded scene in the same browser tab.
 *
 * Supports single-model and federated multi-model loads (`--fixtures a.ifc,b.ifc`).
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { HARNESS_INIT, SCENE_STATS } from './huge-geometry-page.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, withTimeout } from './oom-load-probe-lib.mjs';
import { DIALOG_MARKS } from './oom-load-probe-page.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';
import { CLASH_PROBE_INIT, startClashViewerServer } from './clash-1gb-probe-env.mjs';
import { ensureClashControlsOpen, readClashResultSummary } from './clash-1gb-probe-scenarios.mjs';

function loadPlaywright() {
  return createRequire(new URL('../../package.json', import.meta.url))('@playwright/test');
}

const SCENARIO_BUTTONS = {
  all: /Detect all clashes/i,
  matrix: /Discipline matrix/i,
  duplicates: /Find duplicates/i,
};

async function runOneMode(page, mode, timeoutSec) {
  await ensureClashControlsOpen(page);
  await page.waitForTimeout(150);
  const prevSeq = await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunSeq ?? 0);
  const btn = page.getByRole('button', { name: SCENARIO_BUTTONS[mode] }).first();
  if ((await btn.count()) === 0) throw new Error(`Button for mode ${mode} not found`);
  const t0 = Date.now();
  await btn.click({ timeout: 30_000, noWaitAfter: true });
  const deadline = t0 + timeoutSec * 1000;
  let started = false;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const s = globalThis.__ifc_lite_viewer_store__?.getState();
      return { running: Boolean(s?.clashRunning), seq: s?.clashRunSeq ?? 0, error: s?.clashError ?? null };
    });
    if (st.running) started = true;
    if ((started && !st.running) || st.seq > prevSeq) break;
    if (!started && Date.now() - t0 > 1500 && st.error) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  const wallMs = Date.now() - t0;
  const summary = await readClashResultSummary(page);
  const snapshot = await page.evaluate(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    const res = s?.clashRawResult ?? s?.clashResult;
    const clashes = (res?.clashes ?? []).map((c) => ({
      id: c.id, rule: c.rule, status: c.status, severity: c.severity,
      distanceKind: c.distanceKind ?? null, distance: c.distance,
      depthFloor: c.depthFloor ?? null,
      a: { model: c.a?.model, key: c.a?.key, ref: c.a?.ref, tag: c.a?.tag },
      b: { model: c.b?.model, key: c.b?.key, ref: c.b?.ref, tag: c.b?.tag },
      point: c.point, bounds: c.bounds,
    }));
    return { clashes };
  });
  return { wallMs, summary, clashes: snapshot.clashes };
}

function diffClashLists(oracle, worker) {
  const diffs = [];
  if (oracle.length !== worker.length) {
    diffs.push(`count mismatch: oracle=${oracle.length} worker=${worker.length}`);
  }
  const byIdO = new Map(oracle.map((c) => [c.id, c]));
  const byIdW = new Map(worker.map((c) => [c.id, c]));
  for (const [id, c] of byIdO) {
    if (!byIdW.has(id)) {
      diffs.push(`missing in worker: ${id} (status=${c.status} dist=${c.distance} kind=${c.distanceKind})`);
      if (diffs.length >= 10) return diffs;
    }
  }
  for (const [id, c] of byIdW) {
    if (!byIdO.has(id)) {
      diffs.push(`extra in worker: ${id} (status=${c.status} dist=${c.distance} kind=${c.distanceKind})`);
      if (diffs.length >= 10) return diffs;
    }
  }
  let maxDistDiff = 0;
  for (let i = 0; i < Math.min(oracle.length, worker.length); i++) {
    const o = oracle[i], w = worker[i];
    if (o.id !== w.id) {
      diffs.push(`order mismatch at [${i}]: oracle=${o.id} worker=${w.id}`);
      if (diffs.length >= 10) return diffs;
      continue;
    }
    const dDist = Math.abs(o.distance - w.distance);
    if (dDist > maxDistDiff) maxDistDiff = dDist;
    if (
      o.status !== w.status || o.severity !== w.severity || o.distanceKind !== w.distanceKind
      || !Object.is(o.distance, w.distance) || !Object.is(o.depthFloor, w.depthFloor)
      || JSON.stringify(o.point) !== JSON.stringify(w.point)
      || JSON.stringify(o.bounds) !== JSON.stringify(w.bounds)
    ) {
      diffs.push(`field diff on ${o.id}: oracle=${JSON.stringify({ status: o.status, sev: o.severity, kind: o.distanceKind, dist: o.distance, df: o.depthFloor, pt: o.point, b: o.bounds })} vs worker=${JSON.stringify({ status: w.status, sev: w.severity, kind: w.distanceKind, dist: w.distance, df: w.depthFloor, pt: w.point, b: w.bounds })}`);
      if (diffs.length >= 10) return diffs;
    }
  }
  if (diffs.length === 0 && maxDistDiff > 0) diffs.push(`maxDistDiff=${maxDistDiff}`);
  return diffs;
}

export async function runParityCheck(opts) {
  const fixturePaths = opts.fixtures.map((f) => resolve(f));
  for (const f of fixturePaths) {
    if (!existsSync(f)) throw new Error(`Fixture not found: ${f}`);
  }
  const { chromium } = loadPlaywright();
  const { server, baseUrl } = await startClashViewerServer(opts.dist, { coi: true });
  const profileDir = mkdtempSync(join(tmpdir(), 'clash-parity-ch-'));
  let context = null;
  try {
    const fromHost = (process.env.IFC_GPU_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);
    const hwBase = fromHost.length > 0 ? fromHost : ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan'];
    context = await chromium.launchPersistentContext(profileDir, {
      headless: true,
      viewport: { width: 1400, height: 900 },
      args: [...hwBase, '--use-webgpu-power-preference=default-high-performance', '--no-first-run', '--hide-scrollbars'],
    });
    for (const init of [COUNT_FRAMES, DIALOG_MARKS, HARNESS_INIT, CLASH_PROBE_INIT]) {
      await context.addInitScript(init);
    }
    const page = await openViewerPage(context, `${baseUrl}/?perfTrace=1`);
    const pageConsole = [];
    page.on('console', (m) => { if (pageConsole.length < 200) pageConsole.push(`[${m.type()}] ${m.text().slice(0, 300)}`); });
    const loadDone = { v: false };
    const loadP = openAndWaitInteractive(page, fixturePaths, { timeoutMs: 180_000 })
      .then(() => ({ ok: true }))
      .catch((err) => ({ ok: false, error: String(err?.message ?? err) }))
      .finally(() => { loadDone.v = true; });
    const dialogWatch = (async () => {
      let clicked = false;
      while (!loadDone.v) {
        await new Promise((r) => setTimeout(r, 600));
        if (loadDone.v || clicked) break;
        const dialog = page.locator('[role=dialog],[role=alertdialog]').filter({ hasText: MEMORY_WARNING });
        if ((await dialog.count().catch(() => 0)) > 0) {
          try {
            await dialog.first().locator('button').filter({ hasText: DIALOG_BUTTONS.continue }).first().click({ timeout: 5000 });
            clicked = true;
          } catch { /* swallow-ok: retry dialog click */ }
        }
      }
    })();
    const loadRes = await loadP;
    await dialogWatch;
    if (!loadRes.ok) {
      const diag = await page.evaluate(() => {
        const s = globalThis.__ifc_lite_viewer_store__?.getState();
        const hook = globalThis.__ifc_lite_scene_settled__;
        return { loading: Boolean(s?.loading), streaming: Boolean(s?.geometryStreamingActive), models: s?.models?.size ?? 0, hasHook: typeof hook === 'function', settled: typeof hook === 'function' ? Boolean(hook()) : null };
      }).catch(() => null);
      throw new Error(`Load failed: ${loadRes.error} | diag=${JSON.stringify(diag)} | console=${JSON.stringify(pageConsole.slice(-8))}`);
    }
    await page.waitForTimeout(800);

    const scene = await page.evaluate(SCENE_STATS);
    const meshBreakdown = await page.evaluate(() => {
      const s = globalThis.__ifc_lite_viewer_store__?.getState();
      const models = [...(s?.models?.values?.() ?? [])];
      let compact = 0, flat = 0;
      for (const m of models) {
        for (const mesh of m?.geometryResult?.meshes ?? []) {
          if (mesh?.compact) compact++; else flat++;
        }
      }
      const rStats = globalThis.__ifc_lite_render_stats__?.();
      return { models: models.length, compactMeshes: compact, flatMeshes: flat, instancedDrawn: rStats?.frame?.instancedDrawn ?? null };
    });

    const modes = {};
    let allExact = true;
    for (const mode of opts.modes) {
      // 1. Multi-worker Rust/WASM pool
      const worker = await runOneMode(page, mode, opts.timeoutSec);
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clearClash?.());
      await page.waitForTimeout(150);

      // 2. Original sequential TS oracle on the EXACT same loaded scene
      await page.evaluate(() => {
        globalThis.__savedWorkerCtor__ = globalThis.Worker;
        globalThis.Worker = undefined;
      });
      let oracle;
      try {
        oracle = await runOneMode(page, mode, opts.timeoutSec);
      } finally {
        await page.evaluate(() => {
          if (globalThis.__savedWorkerCtor__) globalThis.Worker = globalThis.__savedWorkerCtor__;
        });
      }
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clearClash?.());
      await page.waitForTimeout(150);

      const bitExactDigest = worker.summary.digest === oracle.summary.digest;
      const countMatch = worker.summary.clashCount === oracle.summary.clashCount;
      const covMatch = JSON.stringify(worker.summary.ruleCoverage) === JSON.stringify(oracle.summary.ruleCoverage);
      const diffs = bitExactDigest && countMatch ? [] : diffClashLists(oracle.clashes, worker.clashes);
      const exact = bitExactDigest && countMatch && covMatch && diffs.length === 0;
      if (!exact) allExact = false;

      modes[mode] = {
        exact,
        bitExactDigest,
        countMatch,
        covMatch,
        workerWallMs: worker.wallMs,
        oracleWallMs: oracle.wallMs,
        clashCount: oracle.summary.clashCount,
        candidatesExamined: oracle.summary.candidatesExamined,
        workerCandidatesExamined: worker.summary.candidatesExamined,
        oracleDigest: oracle.summary.digest,
        workerDigest: worker.summary.digest,
        diffs: diffs.slice(0, 5),
      };
    }

    return {
      ok: allExact,
      fixtures: fixturePaths.map((f) => basename(f)),
      scene: { triangles: scene?.triangles, meshes: scene?.meshes, ...meshBreakdown },
      modes,
    };
  } finally {
    if (context) await withTimeout(context.close(), 8000, () => {});
    await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
    rmSync(profileDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      dist: { type: 'string', default: 'apps/viewer/dist' },
      fixtures: { type: 'string' },
      modes: { type: 'string', default: 'all,matrix,duplicates' },
      'timeout-sec': { type: 'string', default: '180' },
      out: { type: 'string' },
    },
  });
  if (!values.fixtures) {
    console.error('Usage: node scripts/perf/clash-parity-probe.mjs --dist apps/viewer/dist --fixtures a.ifc[,b.ifc] [--modes all,matrix,duplicates]');
    process.exit(2);
  }
  const res = await runParityCheck({
    dist: values.dist,
    fixtures: values.fixtures.split(',').map((s) => s.trim()).filter(Boolean),
    modes: values.modes.split(',').map((s) => s.trim()).filter(Boolean),
    timeoutSec: Number(values['timeout-sec']),
  });
  if (values.out) {
    mkdirSync(resolve(values.out, '..'), { recursive: true });
    writeFileSync(resolve(values.out), JSON.stringify(res, null, 2));
  }
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}

if (isMainEntry(import.meta.url)) main();
