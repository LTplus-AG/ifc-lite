/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the person is told when edited elements cannot be meshed again: once per model and reason, until a re-mesh of that model lands. */

import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';

export type RemeshRefusal = 'noSource' | 'noFrame' | 'colourMerged' | 'unreadable' | 'alignment';

const noticed = new Set<string>();

export function notice(modelId: string, key: TranslationKey, params?: Record<string, string>): void {
  const id = `${modelId}:${key}`;
  if (noticed.has(id)) return;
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

export function refuse(modelId: string, reason: RemeshRefusal): { status: 'refused'; reason: RemeshRefusal } {
  notice(modelId, REFUSAL_NOTICES[reason]);
  return { status: 'refused', reason };
}

export function forgetNotices(modelId: string): void {
  for (const key of noticed) if (key.startsWith(`${modelId}:`)) noticed.delete(key);
}
