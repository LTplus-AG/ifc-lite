/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as telemetry from './telemetry';
import { patchTourState } from './tour-store';
import type { TourId, TourStep, TourStepContext, TourStepGate, ViewerStoreApi } from './types';

const STEP_GATE_SETTLE_DELAY_MS = 300;
const DEFAULT_STEP_HINT_AFTER_MS = 15_000;

export interface StepGateOptions {
  store: Pick<ViewerStoreApi, 'subscribe'>;
  tourId: TourId;
  step: TourStep;
  gate: TourStepGate;
  index: number;
  ctx: TourStepContext;
  isCurrent: () => boolean;
  onComplete: () => void;
}

export function attachStepGate({
  store,
  tourId,
  step,
  gate,
  index,
  ctx,
  isCurrent,
  onComplete,
}: StepGateOptions): () => void {
  const cleanups: Array<() => void> = [];
  let fired = false;
  const fire = () => {
    if (fired || !isCurrent()) return;
    fired = true;
    for (const fn of cleanups) fn();
    // Settle delay: let the UI the action produced (panel opening, zoom)
    // land before the spotlight moves on.
    window.setTimeout(() => {
      if (isCurrent()) onComplete();
    }, STEP_GATE_SETTLE_DELAY_MS);
  };
  if (gate.predicate) {
    const predicate = gate.predicate;
    let last = false;
    const unsub = store.subscribe((state) => {
      let next = false;
      try {
        next = predicate(state, ctx);
      } catch (err) {
        // Degrade to a passive Next step instead of trapping the user.
        console.warn('[tours] step gate predicate threw:', err);
        unsub();
        telemetry.trackStepBroken(tourId, step.id, index, step.anchor, 'predicate-error');
        if (isCurrent()) patchTourState({ gateBroken: true });
        return;
      }
      if (next && !last) fire();
      last = next;
    });
    cleanups.push(unsub);
  }
  if (gate.event) {
    const evt = gate.event;
    const wantedKind = gate.eventKind;
    const onEvent = (e: Event) => {
      if (wantedKind !== undefined) {
        const kind = (e as CustomEvent<{ kind?: string } | undefined>).detail?.kind;
        if (kind !== wantedKind) return;
      }
      fire();
    };
    window.addEventListener(evt, onEvent);
    cleanups.push(() => window.removeEventListener(evt, onEvent));
  }
  const hintTimer = window.setTimeout(() => {
    if (isCurrent()) patchTourState({ hintVisible: true });
  }, gate.hintAfterMs ?? DEFAULT_STEP_HINT_AFTER_MS);
  cleanups.push(() => window.clearTimeout(hintTimer));
  return () => {
    for (const fn of cleanups) fn();
  };
}
