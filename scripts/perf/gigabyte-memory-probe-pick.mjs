/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
  const isolated = await page.evaluate(id => {
    const state = globalThis.__ifc_lite_viewer_store__?.getState();
    if (!state?.setIsolatedEntities) return null;
    const previous = state.isolatedEntities ? [...state.isolatedEntities] : null;
    state.setIsolatedEntities(new Set([id]));
    return { previous };
  }, targetId);
  try {
    return await clickFocusedProduct(page, targetId, targetByteOffset, allowNoPsets);
  } finally {
    await page.evaluate(prior => {
      globalThis.__ifc_lite_unbounded__?.releasePickFocus?.();
      if (!prior) return;
      globalThis.__ifc_lite_viewer_store__?.getState().setIsolatedEntities(prior.previous ? new Set(prior.previous) : null);
    }, isolated);
  }
}

async function clickFocusedProduct(page, targetId, targetByteOffset, allowNoPsets) {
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
      if (verdict.ok && picked.id === targetId) {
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
