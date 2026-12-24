/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { registerEnglish, useTranslation } from '@/i18n';
import { registryEn } from '@/i18n/catalogues/registry.en';
import { useViewerStore } from '@/store';
import { exportRegistryModel, registryExportModelId } from '@/lib/registry/export-model';
import { authorizeRepository, resourceAllows, type ResourceSession } from '@/lib/registry/handoff-auth';
import type { browseRepositoryVersions } from '@/lib/registry/handoff-client';
import {
  connectionFor, handoffLink, registryConnectionIdentity, registryConnections, type RegistryConnection,
} from '@/lib/registry/handoff-contract';
import { clearFileStoreSessions, useHandoffWorkspace } from '@/lib/registry/handoff-workspace';
import { toastExportWarnings } from '@/components/viewer/export-step-result';
import { FileStoreConnectionForm } from './FileStoreConnectionForm';

registerEnglish(registryEn);

/** Browse and publish versions in a known OCI repository. */
export function OciPushTo({ disabled = false, onBusyChange }: {
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [connections, setConnections] = useState(registryConnections);
  const [form, setForm] = useState<'add' | 'edit'>();
  const { handoff, saved: savedResult, unconfirmed } = useHandoffWorkspace();
  const model = useViewerStore(state => {
    const id = registryExportModelId(state);
    return id ? state.models.get(id) : undefined;
  });
  const latestPending = [...unconfirmed.values()].reverse().find(entry => entry.modelId === model?.id)?.publication;
  const target = latestPending ?? handoff?.destination ?? handoff?.source;
  const [registry, setRegistry] = useState(target?.registry ?? connections[0]?.registry ?? '');
  const selectedConnection = connections.find(connection => connection.registry === registry);
  const [repository, setRepository] = useState(target?.repository ?? '');
  const [tag, setTag] = useState(latestPending?.tag ?? 'revision-2');
  const [page, setPage] = useState<Awaited<ReturnType<typeof browseRepositoryVersions>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const targetKey = JSON.stringify([registry, repository, tag]);
  const pendingPublication = unconfirmed.get(targetKey);
  const awaitingConfirmation = pendingPublication?.modelId === model?.id ? pendingPublication : undefined;
  const saved = savedResult?.modelId === model?.id ? savedResult?.artifact : undefined;

  useEffect(() => () => { pending.current?.abort(); }, []);
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  function clearSaved() {
    useHandoffWorkspace.setState(state => state.saved?.modelId === model?.id ? { saved: undefined } : state);
  }

  function clearRepositoryResults() {
    setPage(undefined);
    setError('');
    clearSaved();
  }

  function storeSaved(result: { connection: RegistryConnection; connections: RegistryConnection[] }) {
    const origin = result.connection.registry;
    if (form === 'edit') clearFileStoreSessions(origin);
    if (origin !== registry) setRepository('');
    setRegistry(origin);
    setConnections(result.connections);
    setForm(undefined);
    clearRepositoryResults();
  }

  async function run(action: 'pull' | 'push', operation: (session: ResourceSession, signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const storedConnections = registryConnections();
      const connection = connectionFor(registry, storedConnections);
      const identity = registryConnectionIdentity(connection);
      const selectedIdentity = selectedConnection && registryConnectionIdentity(selectedConnection);
      // Cached grants outlive the panel, so also check them against the saved connection.
      clearFileStoreSessions(registry, identity === selectedIdentity ? identity : undefined);
      const { repositorySession, sourceSession } = useHandoffWorkspace.getState();
      setConnections(storedConnections);
      const previous = [repositorySession, sourceSession].find(session =>
        session?.registry === registry && resourceAllows(session, repository, 'pull') &&
        (action === 'pull' || resourceAllows(session, repository, 'push')));
      const session = previous ?? await authorizeRepository(connection, repository, action, controller.signal, storedConnections);
      controller.signal.throwIfAborted();
      // Another tab can replace the saved settings while the sign-in popup is open.
      const latestConnections = registryConnections();
      const latestConnection = latestConnections.find(candidate => candidate.registry === connection.registry);
      const latestIdentity = latestConnection && registryConnectionIdentity(latestConnection);
      if (latestIdentity !== identity) {
        clearFileStoreSessions(connection.registry, latestIdentity);
        setConnections(latestConnections);
        throw new Error(t('registry.push.storeChanged'));
      }
      if (!previous) useHandoffWorkspace.setState({ repositorySession: session });
      await operation(session, controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : t('registry.failed'));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function browse(more = false) {
    return run('pull', async (session, signal) => {
      const { browseRepositoryVersions } = await import('@/lib/registry/handoff-client');
      signal.throwIfAborted();
      const result = await browseRepositoryVersions(registry, repository, session, signal, more ? page?.remaining : undefined);
      signal.throwIfAborted();
      setPage(more && page ? { ...result, versions: [...page.versions, ...result.versions] } : result);
    });
  }

  function publish() {
    if (!model) return;
    return run('push', async (session, signal) => {
      clearSaved();
      const { HandoffAcknowledgementError, pushHandoff } = await import('@/lib/registry/handoff-client');
      signal.throwIfAborted();
      if (registryExportModelId(useViewerStore.getState()) !== model.id) throw new Error(t('registry.push.modelChanged'));
      const source = await exportRegistryModel();
      signal.throwIfAborted();
      try {
        const artifact = await pushHandoff(registry, repository, tag, source.bytes, source.filename, session, signal);
        signal.throwIfAborted();
        toastExportWarnings(source.warnings, t);
        useHandoffWorkspace.setState({ saved: { modelId: model.id, artifact } });
        setPage(undefined);
      } catch (failure) {
        if (!(failure instanceof HandoffAcknowledgementError)) throw failure;
        signal.throwIfAborted();
        const publication = failure.publication;
        useHandoffWorkspace.setState(state => ({
          unconfirmed: new Map(state.unconfirmed).set(targetKey, { modelId: model.id, publication, warnings: source.warnings }),
        }));
      }
    });
  }

  function retryConfirmation() {
    if (!awaitingConfirmation) return;
    return run('pull', async (session, signal) => {
      const { confirmHandoff } = await import('@/lib/registry/handoff-client');
      signal.throwIfAborted();
      const artifact = await confirmHandoff(awaitingConfirmation.publication, session, signal);
      signal.throwIfAborted();
      if (!artifact) throw new Error(t('registry.push.confirmMismatch'));
      toastExportWarnings(awaitingConfirmation.warnings, t);
      useHandoffWorkspace.setState(state => {
        if (state.unconfirmed.get(targetKey) !== awaitingConfirmation) return state;
        const unconfirmed = new Map(state.unconfirmed);
        unconfirmed.delete(targetKey);
        return { saved: { modelId: awaitingConfirmation.modelId, artifact }, unconfirmed };
      });
      setPage(undefined);
    });
  }

  if (form) return <FileStoreConnectionForm connection={form === 'edit' ? selectedConnection : undefined}
    onSaved={storeSaved} onCancel={() => setForm(undefined)} />;
  const addStore = <Button variant="outline" disabled={busy || disabled} onClick={() => setForm('add')}>
    {t('registry.connections.add')}
  </Button>;
  if (!connections.length) return addStore;
  const repositoryDisabled = busy || disabled || !selectedConnection || !repository;
  return <div className="grid gap-3">
    <p className="text-sm">{t('registry.push.explain')}</p>
    <div className="flex flex-wrap gap-2">
      {addStore}
      {selectedConnection && <Button variant="outline" disabled={busy || disabled} onClick={() => setForm('edit')}>
        {t('registry.connections.edit')}
      </Button>}
    </div>
    <Label htmlFor={`${id}-store`}>{t('registry.push.store')}</Label>
    <Select value={registry} disabled={busy || disabled} onValueChange={value => {
      setRegistry(value);
      clearRepositoryResults();
    }}>
      <SelectTrigger id={`${id}-store`}><SelectValue /></SelectTrigger>
      <SelectContent>
        {connections.map(c => <SelectItem key={c.registry} value={c.registry}>{c.name ?? new URL(c.registry).host}</SelectItem>)}
      </SelectContent>
    </Select>
    <Label htmlFor={`${id}-folder`}>{t('registry.push.folder')}</Label>
    <Input id={`${id}-folder`} value={repository} disabled={busy || disabled} autoComplete="off" placeholder={t('registry.push.folderExample')}
      onChange={e => { setRepository(e.target.value); clearRepositoryResults(); }} />
    <Button variant="outline" disabled={repositoryDisabled} onClick={() => void browse()}>
      {t(page ? 'registry.refresh' : 'registry.browseVersions')}
    </Button>
    {page && <>
      {page.versions.length > 0 && <ul className="grid gap-1">
        {page.versions.map(({ tag, title, digest }) => <li key={tag}>
          <a className="break-all text-sm underline" href={handoffLink({ registry, repository, digest }, 'view')} target="_blank" rel="noopener noreferrer">
            {title === tag ? tag : `${title} · ${tag}`}
          </a>
        </li>)}
      </ul>}
      {page.remaining.length > 0
        ? <Button variant="outline" disabled={repositoryDisabled} onClick={() => void browse(true)}>
          {t('registry.moreVersions')}
        </Button>
        : page.versions.length === 0 && <p className="text-sm">{t('registry.noReleases')}</p>}
    </>}
    <p className="text-xs text-muted-foreground">{model ? t('registry.activeModel', { name: model.name }) : t('registry.noModel')}</p>
    <Label htmlFor={`${id}-version`}>{t('registry.newVersion')}</Label>
    <Input id={`${id}-version`} value={tag} disabled={busy || disabled} autoComplete="off"
      onChange={e => { setTag(e.target.value); setError(''); clearSaved(); }} />
    <Button disabled={repositoryDisabled || !model || !tag || Boolean(awaitingConfirmation)} onClick={() => void publish()}>
      {t('registry.push.action')}
    </Button>
    {awaitingConfirmation && <>
      <output className="block text-sm">{t('registry.push.unconfirmed')}</output>
      <Button variant="outline" disabled={repositoryDisabled} onClick={() => void retryConfirmation()}>
        {t('registry.push.retryConfirmation')}
      </Button>
    </>}
    {busy && <output className="text-sm">{t('registry.working')}</output>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saved && <>
      <output className="text-sm">{t('registry.push.saved')}</output>
      <a className="text-sm underline" href={handoffLink(saved, 'edit')} target="_blank" rel="noopener noreferrer">{t('registry.reopen')}</a>
      <details>
        <summary className="cursor-pointer text-xs">{t('registry.details')}</summary>
        <p className="break-all text-xs">{saved.registry}/{saved.repository}@{saved.digest}</p>
      </details>
    </>}
  </div>;
}
