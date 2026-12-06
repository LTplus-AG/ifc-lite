/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Model inspector's Dimensions section (charter #6232, M2 §1.7.2).
 *
 * Defaults mode edits what the next element is built with (the defaults
 * slice the command bars read too). Selection mode edits the element's own
 * size, one undo step each, re-meshed through the transaction: a wall's
 * thickness and height, a slab's thickness, a column's or beam's length and
 * section. It is the write the push / pull handles make (`setElementSize`),
 * so a handle and a typed value cannot disagree.
 */

import '@/i18n/catalogues/stair-railing.register';
import '@/i18n/catalogues/storey-manager.register';
import '@/i18n/catalogues/model-inspector.register';
import { WallTopRow, readWallTop, setWallHeightFixed } from './WallTopRow';
import { resolveWallTop, typeWallHeight } from '@/lib/commands/modeling/wall-top';
import { getCommandRuntime } from '@/lib/commands/modeling/runtime';
import { planeZ } from '@/lib/commands/modeling/commands/placement-shared';
import { useId, useMemo } from 'react';
import { readHostedElementSize, readStairDimensions, type StairDimensions } from '@ifc-lite/create';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { authoringDim, type AuthoredElementKind } from '@/store/slices/authoringDefaultsSlice';
import { CommitField, InspectorCaption, InspectorRow, InspectorSection } from './InspectorControls';
import { DEFAULT_DIMS, DIM_LABEL, METRE_SYMBOL, formatMetres, parseMetres, type DimParam } from './inspector-fields';
import { readElementSize } from '@/store/slices/mutation-element-size';
import { setElementDimensions, setHostedElementDimensions, setStairDimensions, setWallLength } from './inspector-edits';
import type { InspectorSelection } from './useInspectorTarget';

function MetreRow({ param, value, onCommit }: { param: DimParam; value: number | null; onCommit?: (metres: number) => boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const label = t(DIM_LABEL[param]);
  const commit = (text: string) => {
    const metres = parseMetres(text);
    if (metres === null) { toast.error(t('modelInspector.dims.invalid')); return false; }
    return onCommit?.(metres) ?? false;
  };
  return (
    <InspectorRow label={label} htmlFor={id}>
      <CommitField
        id={id}
        value={value === null ? '' : formatMetres(value)}
        onCommit={commit}
        readOnly={!onCommit}
        suffix={METRE_SYMBOL}
        ariaLabel={t('modelInspector.dims.fieldAria', { label })}
      />
    </InspectorRow>
  );
}

export function DefaultDimensions({ kind }: { kind: AuthoredElementKind }) {
  const { t } = useTranslation();
  const defaults = useViewerStore((s) => s.authoringDefaults);
  const setDims = useViewerStore((s) => s.setAuthoringDims);
  // The height the Wall tool will place: the storey spacing while walls go to the storey above (#9013).
  const nextWallHeight = useViewerStore((s) => {
    const session = s.session;
    if (kind !== 'wall' || !session) return authoringDim(s.authoringDefaults, 'wall', 'Height');
    const ctx = getCommandRuntime().ctx;
    const baseZ = ctx?.modelId === session.modelId ? planeZ(ctx.workplane) : 0;
    return resolveWallTop(s, session.modelId, session.storeyId, baseZ).Height;
  });
  // A picked section replaces the rectangle's own sides (Width x Height, Width x Depth): they are the Profile section's.
  const sectioned = (kind === 'beam' || kind === 'member' || kind === 'column') && defaults.profiles[kind].type !== 'Rectangle';
  const rectangleSides: readonly DimParam[] = ['Width', 'Depth', ...(kind === 'column' ? [] : ['Height' as const])];
  const params = DEFAULT_DIMS[kind].filter((param) => !sectioned || !rectangleSides.includes(param));
  if (params.length === 0) return null;
  return (
    <InspectorSection title={t('modelInspector.dims.title')}>
      {params.map((param) => (
        <MetreRow
          key={param}
          param={param}
          value={kind === 'wall' && param === 'Height' ? nextWallHeight : authoringDim(defaults, kind, param)}
          onCommit={(metres) => {
            // A typed wall height means that height, as in the Wall tool's own field.
            if (kind === 'wall' && param === 'Height') typeWallHeight(useViewerStore.getState(), metres);
            else setDims(kind, { [param]: metres });
            return true;
          }}
        />
      ))}
    </InspectorSection>
  );
}

type Measured =
  | { kind: 'wall'; length: number; thickness: number; height: number }
  | { kind: 'slab'; thickness: number }
  | { kind: 'linear'; column: boolean; length: number; width: number; cross: number; profiled: boolean }
  | { kind: 'hosted'; width: number; height: number }
  | { kind: 'stair'; dimensions: StairDimensions }
  | { kind: 'none'; reason: 'modelInspector.dims.notRectangular' | 'modelInspector.dims.unknown' };

function measure(selection: InspectorSelection): Measured {
  const s = useViewerStore.getState();
  const { modelId, expressId, kind } = selection;
  if (isStairSelection(selection)) {
    const dimensions = readStairDimensions(selection.live.dataStore, expressId, s.mutationViews.get(modelId));
    return dimensions ? { kind: 'stair', dimensions } : { kind: 'none', reason: 'modelInspector.dims.unknown' };
  }
  if (kind === 'door' || kind === 'window') {
    const size = readHostedElementSize(selection.live.dataStore, expressId, s.mutationViews.get(modelId));
    return size ? { kind: 'hosted', width: size.OverallWidth, height: size.OverallHeight } : { kind: 'none', reason: 'modelInspector.dims.unknown' };
  }
  if (kind === 'wall') {
    const wall = s.readWallEndpoints(modelId, expressId);
    if (!wall) return { kind: 'none', reason: 'modelInspector.dims.notRectangular' };
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    return { kind: 'wall', length, thickness: wall.thickness, height: wall.height };
  }
  const size = readElementSize(s, modelId, expressId);
  if (size?.kind === 'slab' && (kind === 'slab' || kind === 'roof' || kind === 'plate')) return size;
  if (size?.kind === 'linear' && (kind === 'column' || kind === 'beam' || kind === 'member')) return { ...size, column: kind === 'column' };
  return { kind: 'none', reason: 'modelInspector.dims.unknown' };
}

export function SelectionDimensions({ selection }: { selection: InspectorSelection }) {
  const { t } = useTranslation();
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const measured = useMemo(() => { void mutationVersion; return measure(selection); }, [selection, mutationVersion]);
  const { modelId, expressId } = selection;
  const wallTop = measured.kind === 'wall' ? readWallTop(modelId, expressId) : null;
  const heightFrom = wallTop && wallTop.top !== 'fixed' ? wallTop.target?.from : undefined;

  return (
    <InspectorSection title={t('modelInspector.dims.title')}>
      {measured.kind === 'wall' && (
        <>
          <MetreRow param="Length" value={measured.length} onCommit={(length) => setWallLength(modelId, expressId, length)} />
          <MetreRow param="Thickness" value={measured.thickness} onCommit={(thickness) => setElementDimensions(modelId, expressId, { kind: 'wall', thickness })} />
          {/* A resolved storey drives this height; fixed fallback heights remain editable. */}
          <MetreRow param="Height" value={measured.height} onCommit={heightFrom ? undefined : (height) => setWallHeightFixed(modelId, expressId, height)} />
          {heightFrom && <InspectorCaption>{t('storeyManager.wallHeightFrom', { storey: heightFrom })}</InspectorCaption>}
          <WallTopRow modelId={modelId} wallId={expressId} />
        </>
      )}
      {measured.kind === 'slab' && (
        <MetreRow param="Thickness" value={measured.thickness} onCommit={(thickness) => setElementDimensions(modelId, expressId, { kind: 'slab', thickness })} />
      )}
      {measured.kind === 'linear' && (
        <>
          {/* A column runs up (Height) with a Width x Depth section; a beam or member runs along (Length) with Width x Height. */}
          {/* A profiled section's outer size is shown, not typed: the Profile section edits its own dimensions. */}
          <MetreRow param={measured.column ? 'Width' : 'Length'} value={measured.column ? measured.width : measured.length}
            onCommit={measured.column && measured.profiled ? undefined : (metres) => setElementDimensions(modelId, expressId, { kind: 'linear', ...(measured.column ? { width: metres } : { length: metres }) })} />
          <MetreRow param={measured.column ? 'Depth' : 'Width'} value={measured.column ? measured.cross : measured.width}
            onCommit={measured.profiled ? undefined : (metres) => setElementDimensions(modelId, expressId, { kind: 'linear', ...(measured.column ? { cross: metres } : { width: metres }) })} />
          <MetreRow param="Height" value={measured.column ? measured.length : measured.cross}
            onCommit={!measured.column && measured.profiled ? undefined : (metres) => setElementDimensions(modelId, expressId, { kind: 'linear', ...(measured.column ? { length: metres } : { cross: metres }) })} />
          {measured.profiled && <InspectorCaption>{t('profileSection.inspector.outerSize')}</InspectorCaption>}
        </>
      )}
      {measured.kind === 'hosted' && (
        <>
          <MetreRow param="Width" value={measured.width} onCommit={OverallWidth => setHostedElementDimensions(modelId, expressId, { OverallWidth })} />
          <MetreRow param="Height" value={measured.height} onCommit={OverallHeight => setHostedElementDimensions(modelId, expressId, { OverallHeight })} />
        </>
      )}
      {measured.kind === 'stair' && (
        <>
          {(['Width', 'RiserHeight', 'TreadLength', 'WaistThickness'] as const)
            .filter(param => measured.dimensions[param] !== undefined).map(param => (
            <MetreRow key={param} param={param}
              value={measured.dimensions[param] ?? null}
              onCommit={metres => setStairDimensions(modelId, expressId, { [param]: metres })} />
          ))}
          <InspectorCaption>{t('stairRailing.inspector.effect')}</InspectorCaption>
        </>
      )}
      {measured.kind === 'none' && <InspectorCaption>{t(measured.reason)}</InspectorCaption>}
    </InspectorSection>
  );
}

export function isStairSelection(selection: InspectorSelection): boolean {
  return selection.ifcClass === 'IfcStair' || selection.ifcClass === 'IfcStairFlight';
}
