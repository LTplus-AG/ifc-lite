/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF server connection dialog: sign in to a BCF API (OpenCDE) server (a
 * known public one or a custom URL, via password grant, pasted access
 * token, or client credentials — see BCFServerConnectForm), pick a
 * project, and load its topics. Only a live pull can bind the panel to a
 * write target. A file import with the same project id remains local.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudDownload, LogOut, XCircle } from 'lucide-react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useViewerStore } from '@/store';
import { posthog } from '@/lib/analytics';
import { useTranslation } from '@/i18n';
import type { BcfProjectDto, BcfSyncProgress } from '@ifc-lite/bcf-api';
import {
  clearBcfServerConfig,
  listBcfServerProjects,
  loadBcfServerConfig,
  pullBcfServerProject,
  subscribeBcfServer,
  type BcfServerConfig,
} from '@/services/bcf-server';
import { isBimcollabServerUrl } from '@ifc-lite/source-bimcollab/lite';
import { isSameBcfAccount } from '@/services/bcf-server-config';
import { readPublications } from '@/lib/bcf-publication/outbox-store';
import { keepClearedCreates } from '@/lib/bcf-publication/panel-topic';
import { BCFServerConnectForm } from './BCFServerConnectForm';

interface BCFServerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BCFServerDialog({ open, onOpenChange }: BCFServerDialogProps) {
  const { t } = useTranslation();
  const setBcfProject = useViewerStore((s) => s.setBcfProject);
  const setBcfAuthor = useViewerStore((s) => s.setBcfAuthor);
  const setBcfError = useViewerStore((s) => s.setBcfError);

  const [config, setConfig] = useState<BcfServerConfig | null>(null);
  const [initialServerUrl, setInitialServerUrl] = useState('');
  const [initialUsername, setInitialUsername] = useState('');
  const [projects, setProjects] = useState<BcfProjectDto[] | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  // One pull owns this dialog; reset aborts it on close or account change.
  const { busy, reset, start: runPull } = useAsyncRun();
  const [progress, setProgress] = useState<BcfSyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Number of local topics the next pull would replace; non-null means the
  // user must confirm before we overwrite them (they may be unexported).
  const [replaceCount, setReplaceCount] = useState<number | null>(null);

  // A project-list request can outlive the connection it was
  // issued for (disconnect, or another tab signing in mid-flight). Results
  // carrying a stale generation are dropped so they can never pair the new
  // connection with the old account's data.
  const sessionGenerationRef = useRef(0);
  const loadProjects = useCallback(() => {
    const generation = ++sessionGenerationRef.current;
    return listBcfServerProjects().then(list => {
      if (generation !== sessionGenerationRef.current) return;
      setProjects(list);
      setSelectedProjectId((current) => {
        if (current && list.some((p) => p.project_id === current)) return current;
        return list[0]?.project_id ?? '';
      });
    }, err => {
      if (generation !== sessionGenerationRef.current) return;
      setProjects([]);
      setError(err instanceof Error ? err.message : String(err));
    });
  }, []);

  const configRef = useRef(config);
  configRef.current = config;

  const applySavedConnection = useCallback((saved: BcfServerConfig | null) => {
    const previous = configRef.current;
    const identityChanged =
      !saved ||
      !previous ||
      previous.serverUrl !== saved.serverUrl ||
      previous.userId !== saved.userId ||
      previous.clientId !== saved.clientId;
    setConfig(saved);
    if (!identityChanged) return;
    sessionGenerationRef.current += 1;
    setProjects(null);
    setSelectedProjectId(saved?.projectId ?? '');
    setError(null);
    setProgress(null);
    setReplaceCount(null);
    reset();
    if (saved) void loadProjects();
  }, [loadProjects, reset]);

  // Re-seed from the saved connection only on the closed -> open transition,
  // so parent re-renders never wipe in-progress typing.
  const [seededOpen, setSeededOpen] = useState(false);
  if (open !== seededOpen) {
    setSeededOpen(open);
    if (open) {
      const saved = loadBcfServerConfig();
      setConfig(saved);
      setInitialServerUrl(saved?.serverUrl ?? '');
      setInitialUsername(saved?.userId ?? '');
      setProjects(null);
      setSelectedProjectId(saved?.projectId ?? '');
      setError(null);
      setProgress(null);
      setReplaceCount(null);
    }
  }
  useEffect(() => {
    if (open && loadBcfServerConfig()) void loadProjects();
    return () => { sessionGenerationRef.current += 1; };
  }, [open, loadProjects]);

  useEffect(() => {
    if (!open) return;
    return subscribeBcfServer(() => {
      applySavedConnection(loadBcfServerConfig());
    });
  }, [open, applySavedConnection]);

  const handleSignedIn = useCallback(
    (next: BcfServerConfig) => {
      setConfig(next);
      setError(null);
      // Adopt the server identity as the BCF author only when it is
      // email-shaped — some servers return an opaque id here, and topics
      // authored under a GUID read as nobody in every other BCF tool.
      if (next.userId.includes('@')) setBcfAuthor(next.userId);
      void loadProjects();
    },
    [setBcfAuthor, loadProjects],
  );

  const handleDisconnect = useCallback(() => {
    sessionGenerationRef.current += 1;
    clearBcfServerConfig();
    setConfig(null);
    setProjects(null);
    setSelectedProjectId('');
    setError(null);
    // No pull to release here. clearBcfServerConfig() dispatches the change
    // event in this same tab, so the subscription below already ran
    // applySavedConnection(null), which releases one; and Disconnect is
    // disabled while a pull runs anyway.
  }, []);

  const handlePull = useCallback(async () => {
    const project = projects?.find((p) => p.project_id === selectedProjectId);
    const account = loadBcfServerConfig();
    if (!project || !account || !config || !isSameBcfAccount(config, account)) return;
    // Loading replaces the project except for cleared panel creates. Local topics may be
    // unexported work, so overwriting them needs an explicit second click.
    const localTopics = useViewerStore.getState().bcfProject?.topics.size ?? 0;
    if (localTopics > 0 && replaceCount === null) {
      setReplaceCount(localTopics);
      return;
    }
    await runPull(async ({ signal, isCurrent }) => {
      setReplaceCount(null);
      setError(null);
      setBcfError(null);
      try {
        const result = await pullBcfServerProject(
          project.project_id,
          project.name ?? 'BCF project',
          (progress) => {
            if (!isCurrent()) return;
            setProgress(progress);
          },
          signal,
        );
        if (!isCurrent()) return;
        const recover = isBimcollabServerUrl(account.serverUrl) && account.userId
          && useViewerStore.getState().bcfProject?.projectId === project.project_id;
        const records = recover ? await readPublications() : [];
        if (!isCurrent()) return;
        const current = loadBcfServerConfig();
        if (!current || !isSameBcfAccount(account, current)) return;
        const { userId, serverUrl, clientId } = account;
        const source = isBimcollabServerUrl(serverUrl) && userId ? {
          id: crypto.randomUUID(), clientId, topics: result.project.topics,
          target: { userId, serverUrl, projectId: project.project_id, projectName: project.name || project.project_id },
        } : undefined;
        const local = useViewerStore.getState().bcfProject;
        setBcfProject(source ? keepClearedCreates(result.project, local, source, records) : result.project, source);
        posthog.capture('bcf_server_synced', {
          topic_count: result.project.topics.size,
          warning_count: result.warnings.length,
        });
        if (result.warnings.length > 0) {
          console.warn('[bcf-server] sync warnings:', result.warnings);
          toast.info(
            t('bcf.serverDialog.syncWarnings', {
              count: result.project.topics.size,
              itemsSkipped: t('bcf.serverDialog.itemsSkipped', { count: result.warnings.length }),
            }),
          );
        } else {
          toast.success(t('bcf.serverDialog.syncSuccess', { count: result.project.topics.size }));
        }
        onOpenChange(false);
      } catch (err) {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (isCurrent()) setProgress(null);
      }
    });
  }, [runPull, config, projects, selectedProjectId, replaceCount, setBcfProject, setBcfError, onOpenChange, t]);

  useEffect(() => () => {
    sessionGenerationRef.current += 1;
    reset();
  }, [open, reset]);
  const connected = config !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('bcf.serverDialog.title')}</DialogTitle>
        </DialogHeader>

        {/* DialogContent is a grid; without min-w-0 this grid item sizes to
            the banner's nowrap min-content width and overflows the dialog
            instead of letting the span truncate. */}
        <div className="flex min-w-0 flex-col gap-4 py-2">
          {!connected ? (
            <BCFServerConnectForm
              initialServerUrl={initialServerUrl}
              initialUsername={initialUsername}
              onSignedIn={handleSignedIn}
            />
          ) : (
            <>
              <div className="flex min-w-0 items-center gap-2 rounded-md bg-ok-surface px-3 py-2 text-sm text-ok">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span
                  className="min-w-0 truncate"
                  title={t('bcf.serverDialog.signedInAs', { user: config.userId, server: config.serverUrl })}
                >
                  {t('bcf.serverDialog.signedInAs', { user: config.userId, server: config.serverUrl })}
                </span>
              </div>
              {isBimcollabServerUrl(config.serverUrl) && (
                <p className="text-xs text-muted-foreground">{t('bcf.topicPublish.hint')}</p>
              )}
              <div className="flex flex-col gap-1.5">
                <Label id="bcf-server-project-label">{t('bcf.serverDialog.projectLabel')}</Label>
                {projects === null ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Spinner size="md" />
                    {t('bcf.serverDialog.loadingProjects')}
                  </div>
                ) : projects.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('bcf.serverDialog.noProjects')}</p>
                ) : (
                  <Select
                    value={selectedProjectId === '' ? undefined : selectedProjectId}
                    onValueChange={(value) => {
                      setSelectedProjectId(value);
                      setReplaceCount(null);
                    }}
                  >
                    <SelectTrigger aria-labelledby="bcf-server-project-label">
                      <SelectValue placeholder={t('bcf.serverDialog.selectProjectPlaceholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((project) => (
                        <SelectItem key={project.project_id} value={project.project_id}>
                          {project.name ?? project.project_id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              {progress && (
                <output className="block text-xs text-muted-foreground">
                  {progress.phase === 'topics'
                    ? t('bcf.serverDialog.fetchingTopics', { loaded: progress.loaded })
                    : progress.total
                      ? t('bcf.serverDialog.loadingTopicDetailsWithTotal', {
                          loaded: progress.loaded,
                          total: progress.total,
                        })
                      : t('bcf.serverDialog.loadingTopicDetails', { loaded: progress.loaded })}
                </output>
              )}
              {replaceCount !== null && (
                <div className="rounded-md bg-warn-surface px-3 py-2 text-sm text-warn">
                  {t('bcf.serverDialog.replaceWarning', { count: replaceCount })}
                </div>
              )}
              {error && (
                <div className="flex items-center gap-2 rounded-md bg-danger-surface px-3 py-2 text-sm text-danger">
                  <XCircle className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        {connected && (
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="ghost"
              className="mr-auto text-destructive hover:text-destructive"
              onClick={handleDisconnect}
              disabled={busy}
            >
              <LogOut className="mr-2 h-4 w-4" />
              {t('bcf.serverDialog.disconnect')}
            </Button>
            <Button
              onClick={() => void handlePull()}
              disabled={busy || projects === null || !selectedProjectId}
            >
              {busy ? (
                <Spinner size="md" className="mr-2" />
              ) : (
                <CloudDownload className="mr-2 h-4 w-4" />
              )}
              {replaceCount !== null ? t('bcf.serverDialog.replaceAndLoad') : t('bcf.serverDialog.loadTopics')}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
