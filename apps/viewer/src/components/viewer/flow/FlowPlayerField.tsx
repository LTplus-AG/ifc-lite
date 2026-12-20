/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One Player form widget (#5167 Phase 4.1): the shape depends on the
 * input's declared `InputKind` and, for `scalar`, the underlying node
 * param's `ParamKind` — same lookup `FlowInspector`'s `ParamField` does
 * for the canvas, but simpler (no code-editor dialog, no lacing).
 */

import { FlowFilesField } from './FlowFilesField';
import type { EntityData } from '@ifc-lite/sdk';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslatableMessage } from '@/i18n/types';
import type { PlayerField } from '@/lib/flow/player-fields';
import { FLOW_FILE_INPUT } from './flow-button';

const input = 'h-auto w-full min-w-0 rounded border border-border bg-transparent px-1.5 py-0.5 text-xs shadow-none';

function ScalarWidget({ field, value, onChange }: { field: PlayerField; value: unknown; onChange: (v: unknown) => void }) {
  switch (field.paramKind) {
    case 'boolean':
      return <Checkbox checked={value === true} onCheckedChange={(checked) => onChange(checked)} className="accent-overlay-accent" />;
    case 'number':
      return <Input type="number" className={input} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    case 'enum':
      return (
        <select className={input} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)}>
          <option value="" disabled>…</option>
          {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    case 'json':
      return <Textarea className={`${input} min-h-0 font-mono`} rows={2} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    case 'code':
      return <Textarea className={`${input} min-h-0 font-mono`} rows={3} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input className={input} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

async function readFileAsText(file: File): Promise<string> {
  return file.text();
}

export interface FlowPlayerFieldProps {
  readonly field: PlayerField;
  readonly value: unknown;
  readonly error: TranslatableMessage | undefined;
  readonly storeys: readonly EntityData[];
  readonly onChange: (v: unknown) => void;
}

export function FlowPlayerField({ field, value, error, storeys, onChange }: FlowPlayerFieldProps) {
  const { t } = useTranslation();
  const kind = field.input.kind;

  let widget: React.ReactNode;
  if (kind === 'scalar') {
    widget = <ScalarWidget field={field} value={value} onChange={onChange} />;
  } else if (kind === 'enum') {
    widget = (
      <select className={input} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>…</option>
        {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  } else if (kind === 'entitySet') {
    widget = (
      <Textarea
        className={`${input} min-h-0 font-mono`}
        rows={2}
        placeholder={t('flowPanel.player.entitySetPlaceholder')}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  } else if (kind === 'storey') {
    widget = (
      <select className={input} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>…</option>
        {storeys.map((s) => <option key={s.globalId} value={s.globalId}>{s.name || s.globalId}</option>)}
      </select>
    );
  } else if (kind === 'files') {
    widget = <FlowFilesField field={field} value={value} onChange={onChange} />;
  } else if (kind === 'file') {
    widget = (
      <Input
        type="file"
        className={`${input} ${FLOW_FILE_INPUT}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) { onChange(undefined); return; }
          void readFileAsText(file).then(onChange).catch((cause: unknown) => {
            console.error('[flow] could not read input file', cause); onChange(undefined);
          });
        }}
      />
    );
  } else if (kind === 'table') {
    widget = (
      <Textarea
        className={`${input} min-h-0 font-mono`}
        rows={3}
        placeholder={t('flowPanel.player.tablePlaceholder')}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  } else {
    widget = <span className="text-danger">{t('flowPanel.player.error.unknownKind', { kind: String(kind as string) })}</span>;
  }

  const Container = kind === 'files' ? 'div' : 'label';
  return (
    <Container className="block">
      <span className="text-muted-foreground">{field.input.label}</span>
      {widget}
      {error && <div className="text-2xs text-danger">{t(error.labelKey, error.params)}</div>}
    </Container>
  );
}
