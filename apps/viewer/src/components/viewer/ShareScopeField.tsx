/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Share dialog's scope field (#4444): with several models loaded, what
 * the room carries — the active model only, or every loaded model, each in
 * its own room slot — and the consent step that creates the room (#5599).
 *
 * The choice is live until the room exists (`editable`): a room's scope is
 * fixed by its seed, so the dialog creates the room only on "Create link".
 * Creating it uploads the model, so that step is asked for at every model
 * count and says so; with one model only the scope radios are left out.
 * Once the room exists the radios stay visible but disabled and the caption
 * reports how many models the room actually carries, which is what the seed
 * put there rather than the radio's current value.
 */

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/i18n';
import type { ShareScope } from '@/lib/collab/share-scope';

interface ShareScopeFieldProps {
  /** False with one model: no scope to pick, only the consent step. */
  showScope: boolean;
  scope: ShareScope;
  onScopeChange: (scope: ShareScope) => void;
  /** True until the room exists: the radios and "Create link" are live. */
  editable: boolean;
  onConfirm: () => void;
  /** Number of models loaded in the workspace. */
  loadedCount: number;
  /**
   * How many of them a share of every model would carry: a GLB, a point cloud
   * or a model still loading has no parsed store and nothing to seed, so the
   * option must not promise more models than the room will hold.
   */
  seedableCount: number;
  /** Name of the active model (the "active only" option's subject). */
  activeModelName: string;
  /** Number of models the room carries once it exists, else `null`. */
  roomModelCount: number | null;
  /**
   * When the current scope holds nothing the seed can carry, so no room will
   * be created at all (`shareRefusesEveryModel`): the id of the dialog's
   * "Nothing here can be shared" sentence. Otherwise `null`.
   *
   * The caption then says nothing, because "Only “x” is shared" would be a
   * promise the sentence below refuses. Create link is disabled and described
   * by that sentence: confirming a refused scope locks the scope picker and
   * then creates no room.
   */
  refusalId: string | null;
}

export function ShareScopeField({
  showScope,
  scope,
  onScopeChange,
  editable,
  onConfirm,
  loadedCount,
  seedableCount,
  activeModelName,
  roomModelCount,
  refusalId,
}: ShareScopeFieldProps) {
  const { t } = useTranslation();
  const partial = seedableCount !== loadedCount;
  const allLabel = partial
    ? t('shareScopeField.allPartial', { seedable: seedableCount, loaded: loadedCount })
    : t('shareScopeField.allFull', { loaded: loadedCount });
  const caption =
    roomModelCount !== null
      ? t('shareScopeField.roomCarries', { count: roomModelCount })
      : refusalId
        ? null
        : scope === 'all'
          ? partial
            ? t('shareScopeField.partialCanBeShared', { seedable: seedableCount, loaded: loadedCount })
            : t('shareScopeField.allShared')
          : t('shareScopeField.onlyActiveShared', { model: activeModelName });
  return (
    <div className="flex flex-col gap-2">
      {showScope && (
        <>
          <Label>{t('shareScopeField.shareLabel')}</Label>
          <div className="grid grid-cols-2 gap-0.5 rounded-md border p-0.5" role="radiogroup" aria-label={t('shareScopeField.scopeAriaLabel')}>
            <Button
              type="button"
              // Segmented scope toggle uses ARIA radiogroup/radio semantics with Button primitive styling.
              // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
              role="radio"
              aria-checked={scope === 'active'}
              variant="toggle"
              size="sm"
              className="truncate"
              disabled={!editable}
              onClick={() => onScopeChange('active')}
            >
              {t('shareScopeField.activeOnly')}
            </Button>
            <Button
              type="button"
              // Segmented scope toggle uses ARIA radiogroup/radio semantics with Button primitive styling.
              // eslint-disable-next-line jsx-a11y/prefer-tag-over-role
              role="radio"
              aria-checked={scope === 'all'}
              variant="toggle"
              size="sm"
              disabled={!editable}
              onClick={() => onScopeChange('all')}
            >
              {allLabel}
            </Button>
          </div>
          {caption && <p className="text-xs text-muted-foreground">{caption}</p>}
        </>
      )}
      {editable && (
        <>
          {!refusalId && <p className="text-xs text-muted-foreground">{t('shareScopeField.uploadNotice')}</p>}
          <Button type="button" size="sm" className="self-start" disabled={Boolean(refusalId)}
            aria-describedby={refusalId ?? undefined} onClick={onConfirm}>
            {t('shareScopeField.createLink')}
          </Button>
        </>
      )}
    </div>
  );
}
