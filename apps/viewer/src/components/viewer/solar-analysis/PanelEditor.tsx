/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useTranslation, type TranslationKey } from '@/i18n';
import { activeFace, equivalent, yieldAc } from '@/lib/solar-analysis/metrics';
import { evaluateLayout, optimise } from '@/lib/solar-analysis/engine';
import { fail, patch, updateStudy, useAnalysis } from '@/lib/solar-analysis/session';
import type { ModulePlacement, PanelSpec, Study, Surface } from '@/lib/solar-analysis/types';

const fields = [
  { key: 'width', label: 'solarAnalysis.width', min: 0.1, max: 10, step: 'any' },
  { key: 'height', label: 'solarAnalysis.height', min: 0.1, max: 10, step: 'any' },
  { key: 'watts', label: 'solarAnalysis.watts', min: 1, max: 5000, step: 'any' },
  { key: 'count', label: 'solarAnalysis.count', min: 0, max: 10000, step: 1 },
  { key: 'margin', label: 'solarAnalysis.margin', min: 0, max: 100, step: 'any' },
  { key: 'gap', label: 'solarAnalysis.gap', min: 0, max: 10, step: 'any' },
] as const satisfies readonly { key: keyof PanelSpec; label: TranslationKey; min: number; max: number; step: number | 'any' }[];

function positionKey({ key, x, y, width, height }: ModulePlacement) {
  return JSON.stringify([key, x, y, width, height]);
}

function cellCentre(face: Surface | undefined, cell: number | null, step: number) {
  if (!face || cell === null || !Number.isInteger(cell) || !(face.areas[cell] > 0)) return undefined;
  const size = face.cellSize ?? step;
  const left = (cell % face.nx) * size;
  const bottom = Math.floor(cell / face.nx) * size;
  return {
    x: (left + Math.min(left + size, face.width)) / 2,
    y: (bottom + Math.min(bottom + size, face.height)) / 2,
  };
}

function centred(panel: ModulePlacement, x: number, y: number): ModulePlacement {
  return { ...panel, x: x - panel.width / 2, y: y - panel.height / 2 };
}

export function PanelEditor({ study }: { study: Study }) {
  const { t } = useTranslation();
  const compare = useAnalysis(s => s.compare);
  const cell = useAnalysis(s => s.cell);
  const showPanels = useAnalysis(s => s.panels);
  const busy = useAnalysis(s => s.busy);
  const [draft, setDraft] = useState<{ spec: PanelSpec; values: Partial<Record<keyof PanelSpec, string>> }>();
  const [selection, setSelection] = useState<ModulePlacement>();
  const [moveSource, setMoveSource] = useState<ModulePlacement>();

  const values = draft?.spec === study.spec ? draft.values : undefined;
  const dirty = fields.some(({ key }) => values?.[key] !== undefined && values[key] !== String(study.spec[key]));
  const face = activeFace(study);
  const pick = useAnalysis(s => s.pick);
  const point = pick ?? cellCentre(face, cell, study.options.step);
  const excluded = face ? study.excluded.includes(face.key) : false;
  const facePanels = study.placements.filter(panel => panel.key === face?.key);
  const moving = moveSource && facePanels.includes(moveSource) ? moveSource : undefined;
  const selected = moving ?? (point ? facePanels.find(panel =>
    point.x >= panel.x && point.x < panel.x + panel.width &&
    point.y >= panel.y && point.y < panel.y + panel.height) : facePanels.find(panel => panel === selection));
  const pinKeys = new Set(study.pinned.map(positionKey));
  const isPinned = (panel: ModulePlacement) => pinKeys.has(positionKey(panel));
  const pinned = selected && isPinned(selected);
  const hasAc = study.faces.some(surface => surface.values.ac !== undefined);
  const canEdit = !busy && !dirty;
  const canPlace = canEdit && !!point && !excluded && !!face?.values.ac;
  const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  function run(action: () => void) {
    try {
      action();
    } catch (error) {
      fail(error);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(() => {
      const spec = { ...study.spec };
      for (const { key, min, max, step } of fields) {
        const raw = values?.[key] ?? String(spec[key]);
        const value = Number(raw);
        if (!raw.trim() || !Number.isFinite(value) || value < min || value > max
          || (step === 1 && !Number.isInteger(value))) throw new Error(t('solarAnalysis.error'));
        spec[key] = value;
      }
      const placements = optimise(study.faces, spec, study.excluded, study.pinned);
      updateStudy({ spec, placements, pinned: placements.slice(0, study.pinned.length) });
      setDraft(undefined);
      setMoveSource(undefined);
    });
  }

  function commitLayout(positions: ModulePlacement[], pins: ModulePlacement[], exclusions = study.excluded) {
    if (positions.length > study.spec.count) throw new Error(t('solarAnalysis.count'));
    const eligible = study.faces.filter(surface => !exclusions.includes(surface.key));
    const placements = evaluateLayout(eligible, study.spec, positions);
    const pinnedPositions = new Set(pins);
    updateStudy({
      placements,
      excluded: exclusions,
      pinned: placements.filter((_, index) => pinnedPositions.has(positions[index])),
    });
    setSelection(undefined);
    setMoveSource(undefined);
    if (placements.length) patch({ panels: true });
  }

  function editModule(previous: ModulePlacement | undefined, next: ModulePlacement | undefined) {
    const positions = study.placements.filter(panel => panel !== previous);
    const pins = positions.filter(isPinned);
    if (next) {
      positions.push(next);
      pins.push(next);
    }
    commitLayout(positions, pins);
  }

  function addModule() {
    if (!face || !point) return;
    const { width, height } = study.spec;
    const panel = { key: face.key, x: 0, y: 0, width, height, energy: 0 };
    if (width !== height) {
      try {
        editModule(undefined, centred(panel, point.x, point.y));
        return;
      } catch {
        // swallow-ok: validate the alternate orientation and report its error if it also fails.
        editModule(undefined, centred({ ...panel, width: height, height: width }, point.x, point.y));
        return;
      }
    }
    editModule(undefined, centred(panel, point.x, point.y));
  }

  function togglePin() {
    if (!selected) return;
    const pins = study.placements.filter(panel => panel === selected ? !pinned : isPinned(panel));
    commitLayout(study.placements, pins);
  }

  function toggleExclusion() {
    if (!face) return;
    const exclusions = excluded ? study.excluded.filter(key => key !== face.key) : [...study.excluded, face.key];
    const positions = study.placements.filter(panel => panel.key !== face.key);
    const pins = positions.filter(isPinned);
    commitLayout(positions, pins, exclusions);
  }

  function useComparison() {
    if (!compare) return;
    const faces = new Map(compare.faces.map(surface => {
      const target = equivalent(surface, study);
      return [surface.key, target && equivalent(target, compare)?.key === surface.key ? target : undefined] as const;
    }));
    const positions = compare.placements.map(panel => {
      const target = faces.get(panel.key);
      if (!target) {
        throw new Error(t('solarAnalysis.compareHint'));
      }
      return { ...panel, key: target.key };
    });
    commitLayout(positions, positions);
  }

  if (!hasAc) return <p className="text-xs text-muted-foreground">{t('solarAnalysis.needWeather')}</p>;

  return (
    <div className="space-y-3 text-xs">
      <form className="space-y-2" onSubmit={submit}>
        <fieldset disabled={busy} className="grid grid-cols-2 gap-2">
          <legend className="mb-2 font-medium">{t('solarAnalysis.module')}</legend>
          {fields.map(({ key, label, min, max, step }) => (
            <label key={key} className="min-w-0 space-y-1">
              <span>{t(label)}</span>
              <Input
                className="h-7"
                type="number"
                required
                min={min}
                max={max}
                step={step}
                value={values?.[key] ?? study.spec[key]}
                onChange={event => setDraft({ spec: study.spec, values: { ...values, [key]: event.target.value } })}
              />
            </label>
          ))}
        </fieldset>
        <Button size="sm" type="submit" disabled={busy}>{t('solarAnalysis.optimise')}</Button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-1.5">
          <Checkbox checked={showPanels} onCheckedChange={panels => patch({ panels })} />
          {t('solarAnalysis.panels')}
        </label>
        <output aria-live="polite" className="tabular-nums">
          {format.format(study.placements.length)} / {format.format(study.spec.count)} · {format.format(yieldAc(study))} {t('solarAnalysis.acUnit')}
        </output>
      </div>
      {!study.placements.length && study.spec.count > 0 && (
        <p className="text-muted-foreground">{t('solarAnalysis.noFit')}</p>
      )}

      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={excluded ? 'secondary' : 'outline'} aria-pressed={excluded}
          disabled={!canEdit || !face} onClick={() => run(toggleExclusion)}>
          {t('solarAnalysis.exclude')}
        </Button>
        {compare && (
          <Button size="sm" variant="outline" disabled={!canEdit || !compare.placements.length}
            onClick={() => run(useComparison)}>
            {t('solarAnalysis.original')}
          </Button>
        )}
      </div>

      <div className="space-y-2 border-t pt-2">
        {facePanels.length > 0 && (
          <select
            aria-label={t('solarAnalysis.panels')}
            className="h-7 w-full rounded-md border bg-background px-2"
            value={selected ? facePanels.indexOf(selected) : ''}
            disabled={!canEdit || !!moving}
            onChange={event => {
              const index = event.target.value;
              setSelection(index === '' ? undefined : facePanels[Number(index)]);
              patch({ cell: null });
            }}
          >
            <option value="">{t('solarAnalysis.panels')}</option>
            {facePanels.map((panel, index) => (
              <option key={index} value={index}>
                {format.format(index + 1)} · ({format.format(panel.x)}, {format.format(panel.y)}) {t('solarAnalysis.metreUnit')} · {format.format(panel.energy)} {t('solarAnalysis.acUnit')}
              </option>
            ))}
          </select>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" disabled={!canPlace || !!moving || study.placements.length >= study.spec.count}
            onClick={() => run(addModule)}>{t('solarAnalysis.add')}</Button>
          <Button size="sm" variant="outline" disabled={!canEdit || !selected || !!moving}
            onClick={() => {
              setMoveSource(selected);
              patch({ cell: null, error: '' });
            }}>
            {t('solarAnalysis.move')}
          </Button>
          {moving && (
            <>
              <Button size="sm" variant="outline" disabled={!canPlace}
                onClick={() => run(() => point && editModule(moving, centred(moving, point.x, point.y)))}>
                {t('solarAnalysis.apply')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMoveSource(undefined)}>
                {t('solarAnalysis.cancel')}
              </Button>
            </>
          )}
          <Button size="sm" variant="outline" disabled={!canEdit || !selected || !!moving || selected.width === selected.height}
            onClick={() => run(() => {
              if (!selected) return;
              const { x, y, width, height } = selected;
              editModule(selected, centred({ ...selected, width: height, height: width }, x + width / 2, y + height / 2));
            })}>
            {t('solarAnalysis.rotate')}
          </Button>
          <Button size="sm" variant="outline" disabled={!canEdit || !selected || !!moving} onClick={() => run(togglePin)}>
            {t(pinned ? 'solarAnalysis.unpin' : 'solarAnalysis.pin')}
          </Button>
          <Button size="sm" variant="outline" disabled={!canEdit || !selected || !!moving}
            onClick={() => run(() => editModule(selected, undefined))}>{t('solarAnalysis.remove')}</Button>
        </div>
        {moving && (
          <p aria-live="polite" className="text-muted-foreground">
            {t('solarAnalysis.cell')} · {cell === null ? '—' : format.format(cell + 1)}
          </p>
        )}
      </div>
      <p className="text-muted-foreground">{t('solarAnalysis.estimate')}</p>
    </div>
  );
}
