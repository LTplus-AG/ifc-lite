/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cutting the building pad from the panel, and what it says when that did not work. */

import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { modelLabels } from '@/lib/model-placement/pick-eligibility';
import { cutAnchorFootprintFromTerrain, type PadCutResult } from '@/lib/site-context/cut-terrain-footprint';
import { refusalFrom, shownRefusal, type Refusal } from '@/lib/refusal';
import { useViewerStore } from '@/store';

export interface CutFailure {
  /** The plan the cut was made under. */
  planKey: string;
  /** More than one terrain was there to cut, so the message names the ones left out. */
  several: boolean;
  refused: PadCutResult['refused'];
  /** What went wrong before any terrain was reached. */
  error?: Refusal;
}

/** `loading`: the surroundings are being loaded again. That or another plan ends the last message. */
export function usePadCut(modelId: string, planKey: string, loading: boolean) {
  const [cutting, setCutting] = useState(false);
  const [cutFailure, setCutFailure] = useState<CutFailure | null>(null);
  if (cutFailure && (loading || cutFailure.planKey !== planKey)) setCutFailure(null);

  const cutBuildingPad = async () => {
    setCutting(true);
    setCutFailure(null);
    try {
      const { cut, refused, skipped } = await cutAnchorFootprintFromTerrain(modelId);
      if (refused.length || !(cut.length + skipped.length)) {
        setCutFailure({ planKey, several: cut.length + refused.length + skipped.length > 1, refused });
      }
    } catch (failure) {
      setCutFailure({ planKey, several: false, refused: [], error: refusalFrom(failure) });
    } finally {
      setCutting(false);
    }
  };
  return { cutting, cutBuildingPad, cutFailure };
}

export function PadCutFailure({ failure: { several, refused, error } }: { failure: CutFailure }) {
  const { t } = useTranslation();
  const models = useViewerStore(s => s.models);
  const left = refused.filter(({ modelId }) => models.has(modelId));
  if (refused.length > 0 && left.length === 0) return null;

  /** Models that share a name are numbered, and no label is the name of another model. */
  const labels = modelLabels(models.keys(), id => models.get(id)?.name ?? id);
  const nameOf = (id: string) => labels.get(id) ?? id;
  const missing = left.find(({ missingFile }) => missingFile);
  // The message above already gives the reason of a terrain that lacks a file of the app.
  const lineOf = ({ modelId, missingFile, ...refused }: CutFailure['refused'][number]) => {
    if (missingFile) return several ? [nameOf(modelId)] : [];
    const reason = shownRefusal(refused, t);
    return [several ? `${nameOf(modelId)}: ${reason}` : reason];
  };
  const reasons = error === undefined ? left.flatMap(lineOf) : [shownRefusal(error, t)];
  return (
    <div className="text-2xs">
      <p role="alert" className="text-xs text-error break-words">
        {missing ? shownRefusal(missing, t) : (several && left.length > 0
          ? t('siteContext.worldwide.cutPadIncomplete', { terrains: left.map(({ modelId }) => nameOf(modelId)).join(', ') })
          : t('siteContext.worldwide.cutPadFailed'))}
      </p>
      {reasons.length > 0 && (
        <details className="text-muted-foreground break-words">
          <summary>{t('siteContext.card.issues')}</summary>
          {reasons.map((reason, index) => <p key={index}>{reason}</p>)}
        </details>
      )}
    </div>
  );
}
