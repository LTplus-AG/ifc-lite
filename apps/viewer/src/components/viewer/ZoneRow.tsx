/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editable row for a single box or prism zone inside `ZonesPanel`.
 */

import { useRef, useState } from 'react';
import { MousePointerClick, Pencil, Scissors, Trash2 } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n';
import type { Zone } from '@/lib/zones';

const DEG = 180 / Math.PI;

function toDeg(rad: number): number {
  return Math.round((rad * DEG) % 360 * 10) / 10;
}

function fromDeg(deg: number): number {
  return (Number(deg) || 0) / DEG;
}

/** Numeric input that commits on blur/Enter rather than every keystroke, so
 *  typing "-1.5" doesn't briefly parse "-1" mid-edit and fight the drag
 *  handles for the same field. Resyncs its draft from `value` whenever the
 *  field ISN'T focused, so a live 3D-gizmo drag (which updates `value` every
 *  frame) is visible in the panel instead of only after a refocus. */
function NumberField({
  value, onCommit, className, title,
}: { value: number; onCommit: (v: number) => void; className?: string; title?: string }) {
  const round = (v: number) => String(Math.round(v * 1000) / 1000);
  const [draft, setDraft] = useState(round(value));
  const inputRef = useRef<HTMLInputElement>(null);
  const lastValueRef = useRef(value);
  if (value !== lastValueRef.current) {
    lastValueRef.current = value;
    if (typeof document === 'undefined' || document.activeElement !== inputRef.current) {
      // Safe to update synchronously during render: this only fires when an
      // EXTERNAL value change (gizmo drag / another user in future collab)
      // arrives while unfocused, not in response to this component's own state.
      if (draft !== round(value)) setDraft(round(value));
    }
  }
  return (
    <Input
      ref={inputRef}
      value={draft}
      title={title}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => setDraft(round(value))}
      onBlur={() => {
        const n = Number(draft);
        if (Number.isFinite(n)) onCommit(n);
        else setDraft(round(value));
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      className={className ?? 'h-6 w-16 px-1 text-2xs'}
    />
  );
}

export interface ZoneRowProps {
  zone: Zone;
  editing: boolean;
  /** A geometry export for THIS zone is running: the control is disabled and
   *  says so, because the cut takes hundreds of milliseconds per element. */
  exporting: boolean;
  /** Elements cut so far, while `exporting`. Worth rendering only because the
   *  cutting moved to a worker: on the main thread nothing could repaint
   *  between the first element and the last. */
  exportProgress?: { done: number; total: number } | null;
  onEdit: () => void;
  onUpdate: (patch: Partial<Omit<Zone, 'id'>>) => void;
  onRemove: () => void;
  onSelect: () => void;
  onExportGeometry: () => void;
}

export function ZoneRow({
  zone, editing, exporting, exportProgress, onEdit, onUpdate, onRemove, onSelect, onExportGeometry,
}: ZoneRowProps) {
  const { t } = useTranslation();
  return (
    <div className={`rounded-md border p-2 text-xs space-y-1.5 ${editing ? 'border-active-border bg-active-surface' : 'border-border/60'}`}>
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={t('zonesPanel.zoneRow.nameAriaLabel')}
          value={zone.name}
          onChange={(e) => onUpdate({ name: e.target.value })}
          className="h-6 flex-1 px-1.5 text-xs font-medium"
        />
        {/* Hidden for a prism: the 3D gizmo edits the box fields, which a
            prism derives from its footprint, so the handles would move nothing
            (see `ZoneOverlay`). A control that does nothing is worse than no
            control. */}
        {!zone.footprint && (
          <IconButton
            label={editing ? t('zonesPanel.zoneRow.stopEditingTitle') : t('zonesPanel.zoneRow.editIn3dTitle')}
            variant="toggle"
            aria-pressed={editing}
            className="h-6 w-6"
            onClick={onEdit}
          >
            <Pencil className="h-3 w-3" />
          </IconButton>
        )}
        <IconButton label={t('zonesPanel.zoneRow.selectTitle')} className="h-6 w-6" onClick={onSelect}>
          <MousePointerClick className="h-3 w-3" />
        </IconButton>
        {/* The geometry half of #2508: elements wholly in this zone plus the
            CUT pieces of the straddlers, as one model of this section. */}
        <IconButton
          label={t('zonesPanel.zoneRow.exportGeometryAriaLabel', { name: zone.name })}
          tooltip={exporting ? t('zonesPanel.zoneRow.exportingTitle') : t('zonesPanel.zoneRow.exportGeometryTitle')}
          className="h-6 w-6"
          disabled={exporting}
          onClick={onExportGeometry}
        >
          <Scissors className={`h-3 w-3${exporting ? ' animate-pulse' : ''}`} />
        </IconButton>
        {exporting && exportProgress && (
          <output className="text-2xs tabular-nums text-muted-foreground" aria-live="polite">
            {t('zonesPanel.zoneRow.cuttingProgress', { done: exportProgress.done, total: exportProgress.total })}
          </output>
        )}
        <IconButton label={t('zonesPanel.zoneRow.deleteZoneTitle')} className="h-6 w-6 text-destructive" onClick={onRemove}>
          <Trash2 className="h-3 w-3" />
        </IconButton>
      </div>
      {/* A PRISM zone (#2508 item 4) owns only its vertical extent: its X/Z
          centre, size and rotation are DERIVED from the footprint, so offering
          them as editable fields would show numbers that snap back on the next
          import and change nothing in between. */}
      {zone.footprint ? (
        <div className="grid grid-cols-3 gap-1">
          <label className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">{t('zonesPanel.zoneRow.baseYLabel')}</span>
            <NumberField
              value={zone.center[1] - zone.size[1] / 2}
              onCommit={(v) => onUpdate({ center: [zone.center[0], v + zone.size[1] / 2, zone.center[2]] })}
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">{t('zonesPanel.zoneRow.prismHeightLabel')}</span>
            <NumberField
              value={zone.size[1]}
              onCommit={(v) => {
                const height = Math.max(0.05, v);
                const base = zone.center[1] - zone.size[1] / 2;
                onUpdate({
                  size: [zone.size[0], height, zone.size[2]],
                  center: [zone.center[0], base + height / 2, zone.center[2]],
                });
              }}
            />
          </label>
          <span className="self-end text-2xs text-muted-foreground truncate" title={t('zonesPanel.zoneRow.footprintTitle')}>
            {t('zonesPanel.zoneRow.prismPts', { count: zone.footprint.length })}
          </span>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-1">
          {(['zonesPanel.zoneRow.centerXLabel', 'zonesPanel.zoneRow.centerYLabel', 'zonesPanel.zoneRow.centerZLabel'] as const).map((labelKey, i) => (
            <label key={labelKey} className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">{t(labelKey)}</span>
              <NumberField
                value={zone.center[i]}
                onCommit={(v) => {
                  const center: [number, number, number] = [...zone.center];
                  center[i] = v;
                  onUpdate({ center });
                }}
              />
            </label>
          ))}
          {(['zonesPanel.zoneRow.widthLabel', 'zonesPanel.zoneRow.heightLabel', 'zonesPanel.zoneRow.depthLabel'] as const).map((labelKey, i) => (
            <label key={labelKey} className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">{t(labelKey)}</span>
              <NumberField
                value={zone.size[i]}
                onCommit={(v) => {
                  const size: [number, number, number] = [...zone.size];
                  size[i] = Math.max(0.05, v);
                  onUpdate({ size });
                }}
              />
            </label>
          ))}
          <label className="flex flex-col gap-0.5">
            <span className="text-muted-foreground">{t('zonesPanel.zoneRow.rotationLabel')}</span>
            <NumberField value={toDeg(zone.rotationY)} onCommit={(v) => onUpdate({ rotationY: fromDeg(v) })} />
          </label>
        </div>
      )}
    </div>
  );
}
