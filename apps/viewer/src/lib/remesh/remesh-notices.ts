/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the person is told when edited elements cannot be meshed again: once per model and reason, until a re-mesh of that model lands.
 * A turn is only seen once it is meshed, so it says so each time (`always`, #14913). */

import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';

export type RemeshRefusal = 'noSource' | 'noFrame' | 'colourMerged' | 'unreadable' | 'alignment';

const noticed = new Set<string>();

export function notice(modelId: string, key: TranslationKey, params?: Record<string, string>, always = false): void {
  const id = `${modelId}:${key}`;
  if (noticed.has(id) && !always) return;
  noticed.add(id);
  toast.error(resolve(key, params));
}

const REFUSAL_NOTICES: Record<RemeshRefusal, TranslationKey> = {
  noSource: 'remesh.refused.noSource',
  noFrame: 'remesh.refused.noFrame',
  colourMerged: 'remesh.refused.colourMerged',
  unreadable: 'remesh.refused.unreadable',
  alignment: 'remesh.refused.alignment',
};

export function refuse(modelId: string, reason: RemeshRefusal, always = false): { status: 'refused'; reason: RemeshRefusal } {
  notice(modelId, REFUSAL_NOTICES[reason], undefined, always);
  return { status: 'refused', reason };
}

export function forgetNotices(modelId: string): void {
  for (const key of noticed) if (key.startsWith(`${modelId}:`)) noticed.delete(key);
}
