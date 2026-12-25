/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The selected node: label, parameters (from the node's `ParamDef`s),
 * lacing, tracking, Player input / graph output markers, and the last
 * run's report and port values.
 */

import { useId, useState } from 'react';
import type { FlowDocument, Lacing, NodeDef, NodeRegistry, ParamDef, RunResult, TrackingMode } from '@ifc-lite/flow';
import { useTranslation } from '@/i18n/useTranslation';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { removeNode, setLacing, setParam, setTracking, toggleInput, toggleOutput, updateNode } from '@/lib/flow/editor-ops';
import { KIND_COLOR, describeData } from '@/lib/flow/view-model';
import { nodeRefusal } from '@/lib/flow/run-refusals';
import { shownRefusal } from '@/lib/refusal';
import { FlowFileSlotsEditor } from './FlowFileSlotsEditor';
import { FlowAutomationEditor } from './FlowAutomationEditor';
import { FlowCodeParam } from './FlowCodeParam';
import { FlowValuePreview } from './FlowValuePreview';

const input = 'h-auto w-full min-w-0 rounded border border-border bg-transparent px-1.5 py-0.5 text-xs shadow-none';
const LACINGS: readonly Lacing[] = ['shortest', 'longest', 'cross'];
const TRACKINGS: readonly TrackingMode[] = ['update', 'replace', 'disabled'];

function ParamField({ def, value, onChange, invalidLabel, node }: { def: ParamDef; value: unknown; onChange: (v: unknown) => void; invalidLabel: string; node: NodeDef<unknown> }) {
  const [jsonText, setJsonText] = useState<string | null>(null);
  const current = value ?? def.default;
  switch (def.kind) {
    case 'code':
      return (
        <FlowCodeParam
          def={def}
          value={value}
          nodeTitle={node.title}
          inputNames={node.inputs.map((p) => p.name)}
          outputName={node.outputs[0]?.name ?? 'result'}
          onChange={onChange}
        />
      );
    case 'boolean':
      return <Checkbox aria-label={def.name} checked={current === true} onCheckedChange={(checked) => onChange(checked)} className="accent-overlay-accent" />;
    case 'number':
      return <Input type="number" aria-label={def.name} className={input} value={typeof current === 'number' ? current : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />;
    case 'enum':
      return (
        <select aria-label={def.name} className={input} value={String(current ?? '')} onChange={(e) => onChange(e.target.value)}>
          {(def.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    case 'json': {
      const text = jsonText ?? JSON.stringify(current ?? null);
      let invalid = false;
      try { JSON.parse(text); } catch { invalid = true; }
      return (
        <div>
          <Textarea
            aria-label={def.name}
            className={`${input} min-h-0 font-mono ${invalid ? 'border-danger-border' : ''}`}
            rows={2}
            value={text}
            onChange={(e) => {
              setJsonText(e.target.value);
              let parsed: unknown;
              try {
                parsed = JSON.parse(e.target.value);
              } catch {
                // swallow-ok: while typing, the input border shows incomplete JSON
                return;
              }
              onChange(parsed);
            }}
            onBlur={() => setJsonText(null)}
          />
          {invalid && <div className="text-2xs text-danger">{invalidLabel}</div>}
        </div>
      );
    }
    default:
      return <Input aria-label={def.name} className={input} value={typeof current === 'string' ? current : ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

export interface FlowInspectorProps {
  readonly doc: FlowDocument;
  readonly registry: NodeRegistry<unknown>;
  readonly nodeId: string | null;
  readonly lastRun: RunResult | null;
  readonly onDocChange: (doc: FlowDocument) => void;
  readonly onSelect: (nodeId: string | null) => void;
}

export function FlowInspector({ doc, registry, nodeId, lastRun, onDocChange, onSelect }: FlowInspectorProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const node = doc.nodes.find((n) => n.id === nodeId);
  if (!node) return <div className="w-64 shrink-0 border-l border-border p-2 text-xs text-muted-foreground">{t('flowPanel.inspector.empty')}</div>;
  const def = registry.get(node.type);
  const report = lastRun?.reports.find((r) => r.nodeId === node.id);
  const failure = nodeRefusal(lastRun, report);
  const outputs = lastRun?.outputs.get(node.id);
  const hasItemPort = def?.inputs.some((p) => p.type.access === 'item') ?? false;

  return (
    <div className="flex w-64 shrink-0 flex-col gap-2 overflow-y-auto border-l border-border p-2 text-xs" data-flow-inspector>
      <div>
        <div className="font-medium">{def?.title ?? node.type}</div>
        <div className="font-mono text-2xs text-muted-foreground">{node.id} · {node.type}</div>
        {!def && <div className="text-danger">{t('flowPanel.inspector.unknownType', { type: node.type })}</div>}
        {/* The palette only shows the doc as a tooltip, which is unreachable once the node is on the canvas. */}
        {def?.doc && <div className="mt-1 text-2xs leading-snug text-muted-foreground">{def.doc}</div>}
        {def && def.capabilities.length > 0 && <div className="text-2xs text-muted-foreground">{t('flowPanel.inspector.capabilities')}: {def.capabilities.join(', ')}</div>}
      </div>

      <label className="block">
        <span className="text-muted-foreground">{t('flowPanel.inspector.label')}</span>
        <Input className={input} value={node.label ?? ''} onChange={(e) => onDocChange(updateNode(doc, node.id, { label: e.target.value || undefined }))} />
      </label>

      <FlowAutomationEditor doc={doc} nodeId={node.id} onChange={onDocChange} />

      {def && def.params.length > 0 && (
        <div>
          <div className="text-muted-foreground">{t('flowPanel.inspector.params')}</div>
          {def.params.map((p) => {
            const isInput = doc.inputs.some((i) => i.nodeId === node.id && i.param === p.name);
            const inputCheckboxId = `${idPrefix}-in-${p.name}`;
            return (
              <div key={p.name} className="mt-1">
                <div className="flex items-center justify-between">
                  <span title={p.doc}>{p.name}</span>
                  <label htmlFor={inputCheckboxId} className="inline-flex items-center gap-1 text-2xs text-muted-foreground" title={t('flowPanel.inspector.isInput')}>
                    <Checkbox id={inputCheckboxId} aria-label={`${t('flowPanel.inspector.isInput')}: ${p.name}`} checked={isInput} onCheckedChange={() => {
                      const next = toggleInput(doc, node.id, p.name, `${node.label ?? def.title}: ${p.name}`);
                      if (p.name === 'files' && !isInput && ['session.loadModels', 'validation.runChecks', 'comparison.runChecks', 'report.importComparisons'].includes(node.type)) {
                        onDocChange({ ...next, inputs: next.inputs.map((value) => value.nodeId === node.id && value.param === p.name
                          ? { ...value, kind: 'files' as const, fileSlots: [{ id: node.type === 'session.loadModels' ? 'models' : 'resources',
                            label: node.type === 'session.loadModels' ? 'IFC models' : 'Check resources',
                            accept: node.type === 'session.loadModels' ? '.ifc' : '.json,.ids', multiple: true, required: true }] } : value) });
                      } else onDocChange(next);
                    }} className="accent-status-warn" />▸
                  </label>
                </div>
                <ParamField def={p} value={node.params?.[p.name]} onChange={(v) => onDocChange(setParam(doc, node.id, p.name, v))} invalidLabel={t('flowPanel.inspector.jsonInvalid')} node={def} />
              </div>
            );
          })}
        </div>
      )}

      <FlowFileSlotsEditor doc={doc} nodeId={node.id} onChange={onDocChange} defaultAccept={node.type === 'session.loadModels' ? '.ifc' : undefined} />

      {hasItemPort && (
        <label className="block">
          <span className="text-muted-foreground">{t('flowPanel.inspector.lacing')}</span>
          <select className={input} value={node.lacing ?? 'shortest'} onChange={(e) => onDocChange(setLacing(doc, node.id, e.target.value as Lacing))}>
            {LACINGS.map((l) => <option key={l} value={l}>{t(`flowPanel.inspector.lacing.${l}` as const)}</option>)}
          </select>
        </label>
      )}

      {def?.tracked && (
        <div>
          <label className="block">
            <span className="text-muted-foreground">{t('flowPanel.inspector.tracking')}</span>
            <select className={input} value={node.tracking ?? 'update'} onChange={(e) => onDocChange(setTracking(doc, node.id, e.target.value as TrackingMode, node.trackingKey))}>
              {TRACKINGS.map((m) => <option key={m} value={m}>{t(`flowPanel.inspector.tracking.${m}` as const)}</option>)}
            </select>
          </label>
          <label className="mt-1 block" title={t('flowPanel.inspector.trackingKeyHint')}>
            <span className="text-muted-foreground">{t('flowPanel.inspector.trackingKey')}</span>
            <Input className={`${input} font-mono`} placeholder={`${doc.name}/${node.label ?? node.id}`} value={node.trackingKey ?? ''} onChange={(e) => onDocChange(setTracking(doc, node.id, node.tracking ?? 'update', e.target.value))} />
          </label>
        </div>
      )}

      {def && def.outputs.length > 0 && (
        <div>
          <div className="text-muted-foreground">{t('flowPanel.inspector.outputs')}</div>
          {def.outputs.map((p) => {
            const isOutput = doc.outputs.some((o) => o.nodeId === node.id && o.port === p.name);
            const data = outputs?.get(p.name);
            const outputCheckboxId = `${idPrefix}-out-${p.name}`;
            return (
              <div key={p.name} className="mt-1 rounded border border-border/60 p-1">
                <div className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: KIND_COLOR[p.type.kind] }} />
                  <span>{p.name}</span>
                  <span className="text-2xs text-muted-foreground">{p.type.kind}/{p.type.access}</span>
                  <span className="ml-auto text-2xs text-muted-foreground">{describeData(data, t)}</span>
                  <label htmlFor={outputCheckboxId} className="inline-flex items-center gap-1 text-2xs text-muted-foreground" title={t('flowPanel.inspector.isOutput')}>
                    <Checkbox id={outputCheckboxId} aria-label={`${t('flowPanel.inspector.isOutput')}: ${p.name}`} checked={isOutput} onCheckedChange={() => onDocChange(toggleOutput(doc, node.id, p.name, `${node.label ?? def.title}: ${p.name}`))} className="accent-status-ok" />▪
                  </label>
                </div>
                {data && <div className="mt-1 max-h-40 overflow-auto"><FlowValuePreview data={data} /></div>}
              </div>
            );
          })}
        </div>
      )}

      {report && (
        <div className="text-2xs text-muted-foreground">
          <div>{t('flowPanel.inspector.lastRun')}: {t(`flowPanel.status.${report.status}` as const)} · {t('flowPanel.inspector.lanes', { count: report.lanes })}{report.laneErrors > 0 ? ` · ${t('flowPanel.inspector.laneErrors', { count: report.laneErrors })}` : ''}</div>
          {report.tracking && <div>{t('flowPanel.inspector.tracked', report.tracking)}</div>}
          {failure && <div className="text-danger">{shownRefusal(failure, t)}</div>}
        </div>
      )}

      <Button variant="ghost" type="button" className="mt-auto h-auto w-full justify-start rounded border border-border px-2 py-0.5 text-left text-xs font-normal whitespace-normal hover:bg-muted" onClick={() => { onDocChange(removeNode(doc, node.id)); onSelect(null); }}>
        {t('flowPanel.inspector.remove')}
      </Button>
    </div>
  );
}
