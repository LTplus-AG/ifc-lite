/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Words for storey plans and refusals (#9013). `@ifc-lite/create` decides
 * every refusal with a stable `code` and the parameters a sentence needs;
 * this turns them into the viewer's language. A refusal with no catalogue
 * sentence (one an element-specific editor raised, such as a door that would
 * stand above its wall's new top) keeps the core's own words, prefixed.
 */

import { shownRefusal, type Refusal, type RefusalMessage, type Refused } from '@/lib/refusal';
import type { StoreyLevelPlan, StoreyNotice, StoreyRefusal } from '@ifc-lite/create';
import type { TranslationKey } from '@/i18n';
import type { UseTranslationResult } from '@/i18n/useTranslation';
import { formatElevation } from './storey-length.js';

type T = UseTranslationResult['t'];

const text = (value: unknown): string => (typeof value === 'string' ? value : String(value ?? ''));

/** A storey refusal as data: it is resolved when shown, so a language switch rewrites it. */
export function storeyRefusal(refusal: StoreyRefusal): Refusal {
  const p = refusal.params ?? {};
  const count = refusal.elementIds?.length ?? 0;
  const say = (labelKey: TranslationKey, params?: RefusalMessage['params']): Refusal => ({ reason: refusal.message, message: { labelKey, params } });
  switch (refusal.code) {
    case 'spacing':
      return say('storeyManager.refusal.spacing', { storey: text(p.storey), neighbour: text(p.neighbour) });
    case 'crossing':
      return say(p.side === 'below' ? 'storeyManager.refusal.crossingBelow' : 'storeyManager.refusal.crossingAbove', {
        storey: text(p.storey), neighbour: text(p.neighbour),
        neighbourElevation: typeof p.neighbourElevation === 'number' ? formatElevation(p.neighbourElevation) : '',
      });
    case 'topStorey':
      return say('storeyManager.refusal.topStorey', { storey: text(p.storey) });
    case 'sharedPlacement':
      return say('storeyManager.refusal.shared', { count });
    case 'unplaced':
      return say('storeyManager.refusal.unplaced', { count });
    case 'unreadablePlacement':
      return say('storeyManager.refusal.unreadable', { count });
    case 'onlyStorey':
      return say('storeyManager.refusal.onlyStorey');
    case 'stale':
      return say('storeyManager.refusal.stale');
    case 'tooLarge':
      return say('storeyManager.refusal.tooLarge', { storey: text(p.storey) });
    case 'invalidValue':
      return say('storeyManager.invalid.length');
    default:
      return notApplied({ reason: refusal.message });
  }
}

export const refusalText = (t: T, refusal: StoreyRefusal): string => shownRefusal(storeyRefusal(refusal), t);

/** "Not applied: …" around a refusal that has no storey sentence of its own. */
export const notApplied = (refusal: Refusal): Refusal =>
  ({ reason: refusal.reason, message: { labelKey: 'storeyManager.refusal.other', params: { reason: refusal } } });

/** Why a storey edit was refused: the planner's first refusal, else the outcome's own reason. */
export const storeyOutcomeRefusal = (outcome: Refused & { readonly refusals: readonly StoreyRefusal[] }): Refusal =>
  outcome.refusals[0] ? storeyRefusal(outcome.refusals[0]) : notApplied(outcome);

export function noticeText(t: T, notice: StoreyNotice): string {
  const count = notice.elementIds.length;
  const kinds = {
    IfcWall: ['storeyManager.notice.wallNotResized', 'storeyManager.notice.wallAttachmentUnresolved'],
    IfcColumn: ['storeyManager.notice.columnNotResized', 'storeyManager.notice.columnAttachmentUnresolved'],
    IfcBeam: ['storeyManager.notice.beamNotResized', 'storeyManager.notice.beamAttachmentUnresolved'],
    IfcMember: ['storeyManager.notice.memberNotResized', 'storeyManager.notice.memberAttachmentUnresolved'],
    IfcCurtainWall: ['storeyManager.notice.curtainWallNotResized', 'storeyManager.notice.curtainWallAttachmentUnresolved'],
  } as const;
  if (notice.code === 'attachedNotResized') return t(notice.elementType ? kinds[notice.elementType][0] : 'storeyManager.notice.elementNotResized', { count });
  if (notice.code === 'wallAttachmentUnresolved') return t(kinds[notice.elementType ?? 'IfcWall'][1], { count });
  if (notice.code === 'wallNotResized') return t('storeyManager.notice.wallNotResized', { count });
  if (notice.code === 'stairNotRefit') return t('storeyManager.notice.stairNotRefit', { count });
  if (notice.code === 'wallQuantitiesPartial') return t('storeyManager.notice.wallQuantitiesPartial', { count });
  return notice.message;
}

/** "Moves 2 storeys · moves 24 elements · resizes 8 walls · refits 1 stair". */
export function impactParts(t: T, plan: StoreyLevelPlan): string[] {
  if (plan.storeys.length === 0) return [t('storeyManager.impact.nothing')];
  const parts = [t('storeyManager.impact.storeys', { count: plan.storeys.length })];
  if (plan.movedElementCount > 0) parts.push(t('storeyManager.impact.elements', { count: plan.movedElementCount }));
  if (plan.walls.length > 0) parts.push(t('storeyManager.impact.walls', { count: plan.walls.length }));
  if (plan.stairs.length > 0) parts.push(t('storeyManager.impact.stairs', { count: plan.stairs.length }));
  if (plan.held.length > 0) parts.push(t('storeyManager.impact.held', { count: plan.held.length }));
  return parts;
}
