/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Page } from '@playwright/test';

/** Upper limit for one click's pick to be answered. Reaching it fails the test; it never moves on to the next point. */
const PICK_ANSWER_LIMIT_MS = 60_000;

interface PickWindow {
  __ifc_lite_viewer_store__?: { getState(): {
    selectedEntityId: number | null;
    /** Goes up whenever the selection is written: also by a click that hits nothing, never by a pick still pending. */
    selectionRevision: number;
    setSelectedEntityId(id: number | null): void;
    resolveGlobalIdFromModels(globalId: number): { modelId: string; expressId: number } | null;
  } };
}

/**
 * Call once the scene has settled (written or adopted): the finalize's last camera fit voids a pick in flight.
 * Each point waits for its own click's answer. The first pick of a page also waits for the pick pipelines, so on a slow
 * GPU a fixed wait can end before it: the test then moved on to the next point and selected another element (#14580).
 */
export async function pickOnCanvas(page: Page, preferred?: [number, number]): Promise<{ fraction: [number, number]; expressId: number }> {
  const canvas = page.locator('canvas[data-viewport="main"]');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Render canvas missing');
  const probes: Array<[number, number]> = preferred ? [preferred] : [[0.5, 0.5], [0.5, 0.55], [0.45, 0.55], [0.55, 0.45], [0.5, 0.4]];
  for (const [fx, fy] of probes) {
    const revision = await page.evaluate(() => {
      const store = (globalThis as unknown as PickWindow).__ifc_lite_viewer_store__!;
      store.getState().setSelectedEntityId(null);
      return store.getState().selectionRevision;
    });
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await page.waitForFunction((before) => (globalThis as unknown as PickWindow).__ifc_lite_viewer_store__!.getState().selectionRevision > before,
      revision, { timeout: PICK_ANSWER_LIMIT_MS, polling: 100 }).catch((error: Error) => {
      if (error.name !== 'TimeoutError') throw error;
      throw new Error(`the click at probe point ${fx}, ${fy} got no answer within ${PICK_ANSWER_LIMIT_MS / 1000} s`, { cause: error });
    });
    const hit = await page.evaluate(() => {
      const s = (globalThis as unknown as PickWindow).__ifc_lite_viewer_store__!.getState();
      if (s.selectedEntityId === null) return null;
      return s.resolveGlobalIdFromModels(s.selectedEntityId)?.expressId ?? s.selectedEntityId;
    });
    if (typeof hit === 'number' && Number.isInteger(hit) && hit > 0) return { fraction: [fx, fy], expressId: hit };
  }
  throw new Error('Pick probe did not select any entity on canvas');
}
