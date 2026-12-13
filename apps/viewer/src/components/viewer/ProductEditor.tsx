// SPDX-License-Identifier: MPL-2.0
import { useCallback, useMemo, useRef, useState } from 'react';
import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition.js';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId.js';
import { coordinationComposition } from '@/services/coordination-loader.js';
import { paths, type Side } from '@/lib/product/pair.js';
import { useProductCopies, retainProductCopy, discardProductCopy } from '@/lib/product/recovery.js';
import { installProductLayers, productRecovery } from '@/lib/product/install.js';
import { files, PreviewClient, readProduct, sameStack, type Preview } from '@/lib/product/session.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { toast } from '../ui/toast.js';
import { buildExportFilename, downloadBlob } from '@/lib/export/download.js';

function active() {
  const state = useViewerStore.getState();
  if (state.models.size > 1 || state.ifcDataStore?.schemaVersion !== 'IFC5') return;
  return state.ifcDataStore as IfcxDataStore;
}
function globalId(store: IfcxDataStore, side: Side) {
  const models = useViewerStore.getState().models;
  const local = store.productPaths?.get(paths[side]);
  if (local !== undefined) return toGlobalIdFromModels(models, models.keys().next().value ?? 'legacy', local);
}
function download(text: string, stem = 'silencers-edited') {
  downloadBlob(new Blob([text], { type: 'application/json' }), buildExportFilename(stem, 'ifcx'));
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
type History = { owner: IfcxDataStore; before: string[]; after: string[]; side: Side };
const undoFor = new WeakMap<IfcxDataStore, History>();
let transaction: symbol | undefined;
export function ProductEditor() {
  const { t } = useTranslation();
  const store = useViewerStore((s) =>
    s.models.size <= 1 && s.ifcDataStore?.schemaVersion === 'IFC5'
      ? (s.ifcDataStore as IfcxDataStore)
      : undefined,
  );
  const selected = useViewerStore((s) => s.selectedEntityId);
  const loading = useViewerStore((s) => s.loading);
  const layers = useMemo(() => store && readProduct(store), [store]);
  const side = store && layers && (['A', 'B'] as const).find((k) => globalId(store, k) === selected);
  const client = useMemo(() => new PreviewClient(), []);
  const [base, setBase] = useState<Preview>();
  const [draft, setDraft] = useState<Preview>();
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  // The loader may check the guard twice and toggle loading before it commits.
  // Keep the current visit while its own replacement is pending. A different
  // store or selection still needs fresh validation.
  const [installing, setInstalling] = useState<IfcxDataStore>();
  const waiting = loading && installing !== store;
  const history = store && undoFor.get(store);
  const copies = useProductCopies();
  const [retry, setRetry] = useState(0);
  const [retryDraft, setRetryDraft] = useState(false);
  const generation = useRef(0);
  // Each visit needs its own validation, even if we return to A while B is pending.
  const visit = useMemo(() => ({ store, side, waiting, retry }), [store, side, waiting, retry]);
  const [validated, setValidated] = useState<typeof visit>();
  const attachEditor = useCallback((element: HTMLElement | null) => {
    const id = ++generation.current;
    if (!element || !layers || !store || !side || waiting) return;
    let disposed = false;
    client.request(layers, side).then(
      (result) => {
        if (disposed || id !== generation.current) return;
        setDraft(undefined);
        setProblem('');
        setRetryDraft(false);
        setValidated(visit);
        setBase(result);
        setValue(String(result.count ?? 4));
      },
      (e) => {
        if (!disposed && id === generation.current) {
          setValidated(undefined);
          setBase(undefined);
          setProblem(message(e));
        }
      },
    );
    return () => {
      disposed = true;
      client.stop();
    };
  }, [client, layers, store, side, waiting, visit]);
  const recovery = copies.length ? (
    <div className="p-3 text-xs" role="alert">
      {t('productEditor.interrupted')}
      {copies.map((copy, i) => (
        <div key={i}>
          <Button size="sm" variant="outline" onClick={() => download(copy, `silencers-recovery-${i + 1}`)}>
            {t('productEditor.download', { index: i + 1 })}
          </Button>
          <Button size="sm" variant="outline" onClick={() => discardProductCopy(copy)}>
            {t('productEditor.discard', { index: i + 1 })}
          </Button>
        </div>
      ))}
    </div>
  ) : null;
  if (!store || !layers || !side || waiting) return recovery;
  const authorized = validated === visit;
  const current = () =>
    active() === store &&
    useViewerStore.getState().selectedEntityId === selected &&
    sameStack(readProduct(store), layers);
  const undo = history?.owner === store && sameStack(layers, history.after) ? history : undefined;
  function change(text: string, cancel = false) {
    if (!side || !layers || !base || !authorized) return;
    const id = ++generation.current;
    setRetryDraft(false);
    setValue(text);
    setDraft(undefined);
    setProblem('');
    if (!/^([1-9]|1[0-9]|20)$/.test(text)) {
      setProblem(t('productEditor.range'));
      return;
    }
    if (cancel || Number(text) === base.count) return;
    client.request(layers, side, Number(text)).then(
      (result) => {
        if (generation.current === id && current()) setDraft(result);
      },
      (e) => {
        if (generation.current !== id || !current()) return;
        const blocked = message(e).includes('gapOpen');
        setRetryDraft(!blocked);
        setProblem(blocked ? t('productEditor.blocked') : message(e));
      },
    );
  }
  async function install(revert: boolean) {
    if (!store || !side || !layers || !authorized || !base || transaction || !current()) return;
    const target = revert ? undo?.before : draft?.delta && [...layers, draft.delta];
    if (!target) return;
    const token = Symbol();
    let reset = false;
    const guard = () => {
      if (transaction !== token || !current()) throw new Error('Selection or model changed');
    };
    const view = useViewerStore.getState().cameraCallbacks.getViewpoint?.();
    const restoreView = (owner: IfcxDataStore, focus: Side) => {
      const state = useViewerStore.getState();
      try {
        state.showWorkspacePanel('properties');
        state.setSelectedEntityId(globalId(owner, focus) ?? null);
        if (view) state.cameraCallbacks.applyViewpoint?.(view, false);
      } catch (error) {
        toast.error(t('productEditor.viewError', { error: message(error) }));
      }
    };
    transaction = token;
    setInstalling(store);
    try {
      const outcome = await installProductLayers(coordinationComposition(), target, revert, guard, () => { reset = true; });
      const owner = active();
      if (transaction !== token || outcome !== 'loaded' || !owner || !sameStack(readProduct(owner), target))
        throw new Error('Installation failed');
      if (!revert) undoFor.set(owner, { owner, before: layers, after: target, side });
      restoreView(owner, revert && undo ? undo.side : side);
    } catch (error) {
      const action = productRecovery(
        reset && transaction === token,
        active() === store && sameStack(readProduct(store), layers),
      );
      const retain = () => retainProductCopy(base.committed);
      if (action === 'restore') {
        try {
          const outcome = await coordinationComposition().loadFederatedIfcx(
            files(layers),
            () => {
              const now = useViewerStore.getState();
              if (transaction !== token || now.ifcDataStore || now.models.size) throw new Error('Another model is open');
            },
            undefined,
            false,
            { requireIdle: true },
          );
          const owner = active();
          if (transaction !== token || outcome !== 'loaded' || !owner || !sameStack(readProduct(owner), layers))
            throw new Error('Restore failed');
          if (undo) undoFor.set(owner, { ...undo, owner });
          restoreView(owner, side);
        } catch (restoreError) {
          console.warn('Product restore failed', restoreError);
          retain();
        }
      } else if (action === 'retain') retain();
      toast.error(t('productEditor.refused', { error: message(error) }));
      setProblem(message(error));
    } finally {
      if (transaction === token) transaction = undefined;
      setInstalling(undefined);
    }
  }
  const shown = draft ?? (value === String(base?.count ?? 4) ? base : undefined);
  const d = shown?.presentation.derived;
  return (
    <section ref={attachEditor} hidden={!!installing} className="border-b p-3 text-xs space-y-2" aria-label={t('productEditor.editor')}>
      {recovery}
      <div className="flex justify-between">
        <b>{t('productEditor.silencer', { side })}</b>
        <span>{t('productEditor.local')}</span>
      </div>
      {base && authorized && (
        <>
          <div>{t('productEditor.type')}</div>
          {layers.length > 1 && <p>{t('productEditor.keep')}</p>}
          <label>
            {t('productEditor.splitters')}{' '}
            <Input
              className="border rounded w-16 bg-background p-1"
              type="number"
              min="1"
              max="20"
              value={value}
              onChange={(e) => change(e.target.value)}
            />{' '}
            {base.count === undefined ? t('common.default') : t('productEditor.own')}
          </label>
          {shown && d && (
            <>
              <svg role="img" aria-label={t('productEditor.preview')} viewBox="-425 -325 850 650" className="h-24 w-full">
                <rect
                  x="-412.5"
                  y="-312.5"
                  width="825"
                  height="625"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="25"
                />
                {shown.presentation.records.representations.Body.flatMap((r) =>
                  r.block
                    ? [
                        <rect
                          key={r.block.y[0]}
                          x={1000 * r.block.y[0]}
                          y="-300"
                          width={1000 * (r.block.y[1] - r.block.y[0])}
                          height="600"
                          className="fill-primary"
                        />,
                      ]
                    : [],
                )}
              </svg>
              <div>
                {d.articleNumber}
                <br />
                {t('productEditor.metrics', { gap: (d.gap * 1000).toFixed(1), mass: d.mass.toFixed(2) })}
              </div>
              {shown.presentation.checks.gapInRange === 'fail' && (
                <output>{t('productEditor.warning')}</output>
              )}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!draft} onClick={() => void install(false)}>
              {t('common.apply')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => change(String(base.count ?? 4), true)}>{t('common.cancel')}</Button>
            <Button size="sm" variant="outline" disabled={!undo} onClick={() => void install(true)}>
              {t('productEditor.undo')}
            </Button>
            <Button size="sm" variant="outline"
              onClick={() => {
                if (current()) download(base.committed);
              }}
            >
              {t('productEditor.save')}
            </Button>
          </div>
        </>
      )}
      {problem && <p role="alert">{problem}</p>}
      {problem && authorized && retryDraft && (
        <Button size="sm" onClick={() => change(value)}>{t('productEditor.retry')}</Button>
      )}
      {problem && !authorized && (
        <Button size="sm" onClick={() => setRetry((n) => n + 1)}>{t('productEditor.retry')}</Button>
      )}
    </section>
  );
}
