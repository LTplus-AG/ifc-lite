/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helpers for >4 GiB / 100 GB unbounded probe runs:
 *   - manifest loading (expected entity count + sampled entities at >4.5 GB & >50 GB)
 *   - PNG non-blank pixel verification (pure Node `zlib.inflateSync`, no deps)
 *   - multi-angle screenshot capture (home, 120-deg orbit, zoomed close-up)
 *   - warm reopen from OPFS tile pyramid in a fresh page on the same profile
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { runInteractivityChecks } from './gigabyte-memory-page.mjs';
import { openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';

/**
 * Wait for the streaming background full-file scan + OPFS index
 * commit to finish (no-op on default non-unbounded loads).
 */
export async function waitForUnboundedIndexReady(page, timeoutMs = 600_000, { required = false } = {}) {
  const hasHook = await page.evaluate(() => typeof globalThis.__ifc_lite_unbounded__?.whenIndexReady === 'function').catch(() => false);
  if (!hasHook) {
    return required
      ? { ok: false, reason: 'Streaming expected but __ifc_lite_unbounded__ index hook is unavailable' }
      : null;
  }
  const t0 = Date.now();
  await page.waitForFunction(
    () => globalThis.__ifc_lite_unbounded__?.isIndexReady?.() === true,
    null,
    { timeout: timeoutMs, polling: 500 },
  );
  const stats = await page.evaluate(() => globalThis.__ifc_lite_unbounded__?.getStats?.() ?? null).catch(() => null);
  return { ok: true, waitMs: Date.now() - t0, stats };
}

/**
 * Verify whether a picked entity satisfies the late-offset locality and
 * property-hydration requirements for `runLateOffsetPickCheck`.
 */
export function evaluateLateOffsetPick(picked, { targetId, targetByteOffset = null, focused = null, allowNoPsets = false }) {
  if (!picked || !(picked.id > 0)) return { ok: false, reason: 'no entity picked' };
  const windowBytes = 512 * 1024 ** 2;
  const minLateByteOffset = targetByteOffset !== null
    ? (targetByteOffset >= 4.5 * 1024 ** 3
      ? Math.max(4.5 * 1024 ** 3, targetByteOffset - windowBytes)
      : Math.floor(targetByteOffset * 0.5))
    : 0;
  const maxLateByteOffset = targetByteOffset !== null ? targetByteOffset + windowBytes : Infinity;
  const hasFocusedRange = Number.isInteger(focused?.minExpressId) && Number.isInteger(focused?.maxExpressId);
  const idInTargetRange = picked.id === targetId
    || (hasFocusedRange && picked.id >= focused.minExpressId && picked.id <= focused.maxExpressId);
  const offsetMatchesLate = targetByteOffset !== null
    ? (Number.isFinite(picked.byteOffset)
      && picked.byteOffset >= minLateByteOffset
      && picked.byteOffset <= maxLateByteOffset
      && (!hasFocusedRange || idInTargetRange))
    : idInTargetRange;
  const hasHydratedMeta = Boolean(picked.type);
  const hasHydratedProps = allowNoPsets || (picked.propSetCount ?? 0) > 0 || (picked.quantitySetCount ?? 0) > 0;
  const ok = offsetMatchesLate && hasHydratedMeta && hasHydratedProps;
  return { ok, offsetMatchesLate, hasHydratedMeta, hasHydratedProps, minLateByteOffset, maxLateByteOffset };
}

/**
 * Focus on the manifest sample tile and perform a real canvas click at its projected
 * screen center, and verify a real GPU pick + hydrated properties in the
 * focused late region.
 */
export async function runLateOffsetPickCheck(page, sampleIds, {
  targetSample = null, allowNoPsets = false, requireSamples = false,
} = {}) {
  const hasFocus = await page.evaluate(() => typeof globalThis.__ifc_lite_unbounded__?.focusEntityForPick === 'function').catch(() => false);
  if (!hasFocus) {
    return requireSamples ? { ok: false, reason: 'unbounded focusEntityForPick hook unavailable for requested late-offset pick check' } : null;
  }
  if (!Array.isArray(sampleIds) || sampleIds.length === 0) {
    return requireSamples ? { ok: false, reason: 'manifest yielded no late-offset sample entities' } : null;
  }
  const targetId = targetSample?.expressId ?? sampleIds[sampleIds.length - 1];
  const targetByteOffset = Number.isFinite(targetSample?.byteOffset) ? targetSample.byteOffset : null;
  const focused = await page.evaluate((id) => globalThis.__ifc_lite_unbounded__.focusEntityForPick(id), targetId)
    .catch(error => ({ error: String(error?.message ?? error).split('\n')[0].slice(0, 500) }));
  if (!focused || focused.error) return { ok: false, targetId, targetByteOffset, reason: focused?.error ?? 'Streaming pick focus cancelled' };
  const box = await page.locator('canvas').first().boundingBox({ timeout: 5000 }).catch(() => null);
  if (!box) return { ok: false, targetId, targetByteOffset, reason: 'canvas not visible' };
  const offsets = [[0, 0], [0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]];
  let lastMismatch = null;
  for (const [dx, dy] of offsets) {
    await page.evaluate(() => {
      const s = globalThis.__ifc_lite_viewer_store__;
      s?.getState().setSelectedEntityId?.(null);
      s?.getState().setSelectedEntity?.(null);
    });
    await page.mouse.click(box.x + focused.screenX + box.width * dx, box.y + focused.screenY + box.height * dy);
    await page.waitForTimeout(350);
    const picked = await page.evaluate(async () => {
      const st = globalThis.__ifc_lite_viewer_store__?.getState();
      const id = st?.selectedEntity?.expressId ?? st?.selectedEntityId ?? null;
      if (id == null) return null;
      const ds = [...(st?.models?.values?.() ?? [])][0]?.ifcDataStore ?? st?.ifcDataStore;
      const ent = typeof ds?.getEntityAsync === 'function' ? await ds.getEntityAsync(id) : ds?.getEntity?.(id);
      const props = typeof ds?.getPropertiesAsync === 'function'
        ? await ds.getPropertiesAsync(id)
        : (ds?.getProperties?.(id) ?? []);
      const qtys = typeof ds?.getQuantitiesAsync === 'function'
        ? await ds.getQuantitiesAsync(id)
        : (ds?.getQuantities?.(id) ?? []);
      const rawType = ent?.type ?? ds?.entities?.getTypeName?.(id) ?? '';
      return {
        id,
        type: rawType && rawType !== 'Unknown' ? rawType : '',
        guid: ent?.globalId ?? ent?.guid ?? ds?.entities?.getGlobalId?.(id) ?? '',
        byteOffset: Number.isFinite(ent?.byteOffset) ? ent.byteOffset : null,
        propSetCount: Array.isArray(props) ? props.length : 0,
        quantitySetCount: Array.isArray(qtys) ? qtys.length : 0,
      };
    }).catch(() => null);
    if (picked && picked.id > 0) {
      const verdict = evaluateLateOffsetPick(picked, { targetId, targetByteOffset, focused, allowNoPsets });
      if (verdict.ok) {
        return {
          ok: true, targetId, targetByteOffset, tileId: focused.tileId,
          pickedId: picked.id, pickedType: picked.type, pickedGuid: picked.guid,
          pickedByteOffset: picked.byteOffset,
          propSetCount: picked.propSetCount, quantitySetCount: picked.quantitySetCount,
        };
      }
      lastMismatch = { ...picked, ...verdict };
    }
  }
  return {
    ok: false, targetId, targetByteOffset, tileId: focused.tileId,
    ...(lastMismatch ? { lastMismatch } : {}),
    reason: lastMismatch
      ? 'canvas click did not match late-offset entity with hydrated properties'
      : 'no canvas click hit entity in focused late tile',
  };
}

/**
 * Load a tiler or huge-geometry manifest JSON and select up to 6 probe
 * entities spanning tile 0, >4.5 GiB, >50 GiB, and EOF for `fixturePath`.
 */
export function loadManifestSamples(manifestPath, fixturePath = null, { allowNoPsets = false } = {}) {
  const raw = JSON.parse(readFileSync(resolve(manifestPath), 'utf8'));
  let selectedModel = null;
  if (Array.isArray(raw.models) && raw.models.length > 0) {
    if (fixturePath) {
      const resolvedFixture = resolve(fixturePath);
      const fixtureBase = basename(resolvedFixture);
      selectedModel = raw.models.find((m) => typeof m?.file === 'string' && resolve(m.file) === resolvedFixture)
        ?? raw.models.find((m) => typeof m?.file === 'string' && basename(m.file) === fixtureBase)
        ?? null;
      if (!selectedModel && raw.models.length > 1) {
        throw new Error(`Manifest ${manifestPath} lists ${raw.models.length} models, none matching fixture ${fixtureBase}`);
      }
    }
    selectedModel ??= raw.models[0];
  }
  const all = Array.isArray(raw.samples) ? raw.samples : (Array.isArray(selectedModel?.samples) ? selectedModel.samples : []);
  const chosen = [], seen = new Set();
  const pickPreferred = (pred) => {
    const hit = (!allowNoPsets ? all.find((s) => !seen.has(s.expressId) && (s.propSetCount ?? 0) > 0 && pred(s)) : null)
      ?? all.find((s) => !seen.has(s.expressId) && pred(s));
    if (hit) { seen.add(hit.expressId); chosen.push(hit); }
  };
  const G = 1024 ** 3;
  pickPreferred((s) => s.tile === 0 || s.byteOffset < 1024 ** 2);
  pickPreferred((s) => s.byteOffset >= 4.5 * G && s.byteOffset < 10 * G);
  pickPreferred((s) => s.byteOffset >= 10 * G && s.byteOffset < 50 * G);
  pickPreferred((s) => s.byteOffset >= 50 * G);
  if (all.length > 0) {
    const eof = all[all.length - 1];
    const lastHyd = !allowNoPsets
      ? [...all].reverse().find((s) => !seen.has(s.expressId) && (s.propSetCount ?? 0) > 0 && s.byteOffset >= eof.byteOffset * 0.5)
      : null;
    if (lastHyd && lastHyd !== eof) { seen.add(lastHyd.expressId); chosen.push(lastHyd); }
    const eofIdx = chosen.findIndex((s) => s.expressId === eof.expressId);
    if (eofIdx >= 0 && eofIdx < chosen.length - 1) chosen.push(chosen.splice(eofIdx, 1)[0]);
    else if (eofIdx < 0) { seen.add(eof.expressId); chosen.push(eof); }
  }
  if (chosen.length === 0 && all.length > 0) pickPreferred(() => true);
  const totalEntities = selectedModel?.entities ?? raw.totalEntities ?? raw.totals?.entities ?? null;
  return {
    expectedEntities: Number.isInteger(totalEntities) ? totalEntities : null,
    samples: chosen, allSamples: all,
    sampleIds: chosen.map((s) => s.expressId),
    propExpectedIds: chosen.filter((s) => (s.propSetCount ?? 0) > 0).map((s) => s.expressId),
    sampleGuids: chosen.map((s) => s.guid).filter(Boolean),
  };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
}

/**
 * Decode an 8-bit RGB/RGBA PNG and verify it is non-blank (contains substantial
 * non-background geometry pixels and distinct shaded colors).
 */
export function analyzePngNonBlank(pngPath) {
  const buf = readFileSync(pngPath);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) {
    return { ok: false, reason: 'invalid PNG signature' };
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const dataStart = off + 8;
    if (type === 'IHDR' && len >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    off = dataStart + len + 4;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    return { ok: false, width, height, reason: `unsupported PNG format depth=${bitDepth} type=${colorType}` };
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const buckets = new Map();
  let sampled = 0, edgePixels = 0;
  let prevSampleRow = null;

  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    for (let x = 0; x < stride; x++) {
      const v = raw[src++];
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let rec = v;
      if (filter === 1) rec = (v + a) & 0xff;
      else if (filter === 2) rec = (v + b) & 0xff;
      else if (filter === 3) rec = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) rec = (v + paeth(a, b, c)) & 0xff;
      cur[x] = rec;
    }
    const inCenterY = y >= Math.floor(height * 0.2) && y < Math.floor(height * 0.8);
    if (inCenterY && (y & 3) === 0) {
      const xStart = Math.floor(width * 0.2), xEnd = Math.floor(width * 0.8);
      const rowCols = Math.ceil((xEnd - xStart) / 4);
      const rowRgb = new Uint8Array(rowCols * 3);
      for (let col = 0, px = xStart; px < xEnd; px += 4, col++) {
        const i = px * bpp;
        const r = cur[i], g = cur[i + 1], b = cur[i + 2];
        rowRgb[col * 3] = r; rowRgb[col * 3 + 1] = g; rowRgb[col * 3 + 2] = b;
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
        const hDiff = col > 0
          ? Math.abs(r - rowRgb[(col - 1) * 3]) + Math.abs(g - rowRgb[(col - 1) * 3 + 1]) + Math.abs(b - rowRgb[(col - 1) * 3 + 2])
          : 0;
        const vDiff = prevSampleRow
          ? Math.abs(r - prevSampleRow[col * 3]) + Math.abs(g - prevSampleRow[col * 3 + 1]) + Math.abs(b - prevSampleRow[col * 3 + 2])
          : 0;
        if (hDiff >= 24 || vDiff >= 24) edgePixels++;
        sampled++;
      }
      prevSampleRow = rowRgb;
    }
    prev.set(cur);
  }
  let topCount = 0;
  for (const c of buckets.values()) if (c > topCount) topCount = c;
  const nonBgPercent = sampled > 0 ? +(((sampled - topCount) / sampled) * 100).toFixed(2) : 0;
  const edgePercent = sampled > 0 ? +((edgePixels / sampled) * 100).toFixed(2) : 0;
  const uniqueColors = buckets.size;
  const ok = width >= 64 && height >= 64 && nonBgPercent >= 1.0 && uniqueColors >= 6 && edgePercent >= 0.5;
  return { ok, width, height, nonBgPercent, edgePercent, uniqueColors };
}

const SET_CAMERA_ANGLE = async ({ azimuthDeg, zoomFactor }) => {
  const s = globalThis.__ifc_lite_viewer_store__?.getState();
  const cam = s?.cameraCallbacks;
  if (!cam?.getViewpoint || !cam?.applyViewpoint) return false;
  const home = globalThis.__probeHomeViewpoint ?? (globalThis.__probeHomeViewpoint = cam.getViewpoint());
  const T = home.target, P = home.position;
  const dx = P.x - T.x, dy = P.y - T.y, dz = P.z - T.z;
  const zUp = Math.abs(home.up.z) >= Math.abs(home.up.y);
  const rad = (azimuthDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  let nx, ny, nz;
  if (zUp) {
    nx = (dx * cos - dy * sin) * zoomFactor;
    ny = (dx * sin + dy * cos) * zoomFactor;
    nz = dz * zoomFactor;
  } else {
    nx = (dx * cos - dz * sin) * zoomFactor;
    ny = dy * zoomFactor;
    nz = (dx * sin + dz * cos) * zoomFactor;
  }
  cam.applyViewpoint({ ...home, position: { x: T.x + nx, y: T.y + ny, z: T.z + nz } }, false);
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
  return true;
};

/** Capture home, orbited, and zoomed screenshots and verify each is non-blank. */
export async function captureMultiAngleScreenshots(page, screenshotsDir) {
  const dir = resolve(screenshotsDir);
  mkdirSync(dir, { recursive: true });
  const views = [
    { name: 'home', azimuthDeg: 0, zoomFactor: 1.0 },
    { name: 'orbit-120', azimuthDeg: 120, zoomFactor: 1.0 },
    { name: 'closeup', azimuthDeg: 45, zoomFactor: 0.35 },
  ];
  const out = [];
  for (const v of views) {
    const moved = await page.evaluate(SET_CAMERA_ANGLE, v);
    if (!moved) {
      out.push({ name: v.name, path: null, ok: false, reason: 'camera viewpoint callbacks unavailable' });
      continue;
    }
    await page.waitForTimeout(350);
    const shotPath = join(dir, `${v.name}.png`);
    await page.locator('canvas').first().screenshot({ path: shotPath, timeout: 20_000 });
    const stats = analyzePngNonBlank(shotPath);
    out.push({ name: v.name, path: shotPath, ...stats });
  }
  await page.evaluate(SET_CAMERA_ANGLE, { azimuthDeg: 0, zoomFactor: 1.0 });
  return { ok: out.every((s) => s.ok), shots: out };
}

/** Evaluate warm-reopen acceptance: checks + screenshots + OPFS cache hit + valid [0, 1000) ms paint. */
export function evaluateWarmReopenResult({ checks, shots, hasUnboundedHook, warmStats, timings }) {
  const rawPaint = warmStats?.firstPaintMs
    ?? (timings.firstFrameMs != null ? Math.round(timings.firstFrameMs) : Math.round(timings.interactiveMs));
  const warmPaintMs = typeof rawPaint === 'number' && Number.isFinite(rawPaint) && rawPaint >= 0 ? rawPaint : null;
  const warmHit = warmStats?.warmHit ?? null;
  const warmUnder1s = warmPaintMs !== null && warmPaintMs < 1000;
  const warmHitOk = hasUnboundedHook && warmHit === true;
  const ok = Object.values(checks).every((c) => c?.ok) && (!shots || shots.ok) && warmHitOk && warmUnder1s;
  return { ok, warmPaintMs, warmHit, warmUnder1s };
}

/**
 * Reopen the same file in a fresh page on the same browser context (shared OPFS)
 * and measure warm-reopen latency, memory, and interactivity.
 */
export async function runWarmReopenCheck({
  context, coldPage, baseUrl, cleanQuery, fixturePath, makeTargetPage, initPage = null,
  timeoutSec, orbitFrames, zoomFrames = 0, guids, sampleIds, propExpectedIds = null, expectedEntities, allowNoPsets, screenshotsDir,
}) {
  if (coldPage) {
    await coldPage.evaluate(async () => {
      await globalThis.__ifc_lite_unbounded__?.flushManifest?.();
      globalThis.__ifc_lite_unbounded__?.dispose?.();
    }).catch(() => { /* swallow-ok: cold page may not be unbounded */ });
  }
  const warmPage = await context.newPage();
  try {
    if (initPage) await initPage(warmPage);
    if (coldPage) {
      await coldPage.close().catch(() => { /* swallow-ok: cold page cleanup */ });
      await new Promise((r) => setTimeout(r, 250));
    }
    const url = cleanQuery ? `${baseUrl}/?${cleanQuery}` : `${baseUrl}/`;
    await openViewerPage(context, url, { page: warmPage });
    await warmPage.setViewportSize({ width: 1600, height: 900 }).catch(() => { /* swallow-ok: viewport already set */ });
    const targetPage = await makeTargetPage(warmPage);
    const t0 = Date.now();
    const timings = await openAndWaitInteractive(targetPage, [fixturePath], { timeoutMs: Math.min(timeoutSec, 120) * 1000 });
    const wallMs = Date.now() - t0;
    const checks = await runInteractivityChecks(warmPage, {
      orbitFrames, zoomFrames, guids, sampleIds, propExpectedIds, expectedEntities, allowNoPsets,
    });
    const shots = screenshotsDir
      ? await captureMultiAngleScreenshots(warmPage, join(resolve(screenshotsDir), 'warm-reopen'))
      : null;
    const hasUnboundedHook = await warmPage.evaluate(() => typeof globalThis.__ifc_lite_unbounded__?.getStats === 'function').catch(() => false);
    const warmStats = hasUnboundedHook ? await warmPage.evaluate(() => globalThis.__ifc_lite_unbounded__.getStats()).catch(() => null) : null;
    const { ok, warmPaintMs, warmHit, warmUnder1s } = evaluateWarmReopenResult({ checks, shots, hasUnboundedHook, warmStats, timings });
    return {
      ok, wallMs, warmPaintMs, warmHit, warmUnder1s,
      firstFrameMs: timings.firstFrameMs !== null ? Math.round(timings.firstFrameMs) : null,
      interactiveMs: Math.round(timings.interactiveMs),
      loadPaths: timings.loadPaths, warmStats, checks, shots,
    };
  } finally {
    await warmPage.close().catch(() => { /* swallow-ok: warm page cleanup */ });
  }
}
