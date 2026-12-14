/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ScriptPanel — Code editor + output console + optional AI chat side panel.
 *
 * Uses CodeMirror 6 for the code editor with bim.* autocomplete.
 * Connects to the QuickJS sandbox via useSandbox() and displays results
 * in a log console. AI chat is integrated as a collapsible side panel.
 */

import { isAiChatAvailable } from './surface-command-features';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@/i18n';
import { ScriptFileControls } from './ScriptFileControls';
import { ChatResizeHandle } from './ChatResizeHandle';
import {
  Trash2,
  X,
  ChevronDown,
  FileCode2,
  Bot,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { tourAnchor, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { useViewerStore } from '@/store';
import { posthog } from '@/lib/analytics';
import { isFeatureEnabled } from '@/lib/features';
import { useSandbox } from '@/hooks/useSandbox';
import { CodeEditor } from './CodeEditor';
import { ChatPanel } from './ChatPanel';
import { PromoteToolDialog } from '@/components/extensions/PromoteToolDialog';
import { useOptionalExtensionHost } from '@/sdk/ExtensionHostProvider';
import { useScriptState } from './scriptPanelState';
import { useHostShowsPanelTitle } from '@/components/ui/panel-host-header';
import { ScriptPanelToolbar } from './ScriptPanelToolbar';
import { ScriptOutputConsole } from './ScriptOutputConsole';

export function ScriptPanel() {
  const { t } = useTranslation();
  const hostShowsTitle = useHostShowsPanelTitle();
  const {
    editorContent,
    setEditorContent,
    executionState,
    lastResult,
    lastError,
    savedScripts,
    activeScriptId,
    editorDirty,
    createScript,
    saveActiveScript,
    deleteScript,
    setActiveScriptId,
    deleteConfirmId,
    setDeleteConfirmId,
    setScriptCursorContext,
    registerScriptEditorApplyAdapter,
    scriptCanUndo,
    scriptCanRedo,
    setScriptHistoryState,
    undoScriptEditor,
    redoScriptEditor,
    queueChatRepairRequest,
    chatToolReady,
    setChatToolReady,
  } = useScriptState();

  const { execute, reset } = useSandbox();
  const extensionHost = useOptionalExtensionHost();
  const [outputCollapsed, setOutputCollapsed] = useState(false);
  const chatPanelVisible = useViewerStore((s) => s.chatPanelVisible);
  // The chat pane and "Fix with LLM" are AI; a host can switch it off (`lib/features`).
  const ai = isAiChatAvailable();
  const setChatPanelVisible = useViewerStore((s) => s.setChatPanelVisible);

  // Chat panel width (px) — resizable via drag handle
  const [chatWidth, setChatWidth] = useState(380);
  const chatDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const cleanupChatDragRef = useRef<(() => void) | null>(null);

  // Open chat by default when script panel mounts
  useEffect(() => {
    try {
      if (localStorage.getItem('ifc-lite-chat-panel-visible') === null) {
        setChatPanelVisible(true);
      }
    } catch {
      setChatPanelVisible(true);
    }
    return () => { cleanupChatDragRef.current?.(); };
  }, [setChatPanelVisible]);

  const handleChatResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    chatDragRef.current = { startX: e.clientX, startWidth: chatWidth };

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!chatDragRef.current) return;
      const delta = chatDragRef.current.startX - moveEvent.clientX;
      const newWidth = Math.min(700, Math.max(240, chatDragRef.current.startWidth + delta));
      setChatWidth(newWidth);
    };

    const cleanup = () => {
      chatDragRef.current = null;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      cleanupChatDragRef.current = null;
    };

    const onMouseUp = () => { cleanup(); };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    cleanupChatDragRef.current = cleanup;
  }, [chatWidth]);

  const activeScript = useMemo(
    () => savedScripts.find((s) => s.id === activeScriptId),
    [savedScripts, activeScriptId],
  );

  const deleteConfirmScript = useMemo(
    () => (deleteConfirmId ? savedScripts.find((s) => s.id === deleteConfirmId) : null),
    [savedScripts, deleteConfirmId],
  );

  const handleRun = useCallback(async () => {
    if (executionState === 'running') return;
    const startedAt = performance.now();
    await execute(editorContent);
    const durationMs = Math.round(performance.now() - startedAt);
    extensionHost?.emitAction('script.execute', {
      templateId: activeScriptId ?? undefined,
      durationMs,
    });
    posthog.capture('script_run', {
      from_template: activeScriptId != null,
      template_id: activeScriptId ?? undefined,
      duration_ms: durationMs,
      success: useViewerStore.getState().scriptLastError == null,
    });
  }, [execute, editorContent, executionState, extensionHost, activeScriptId]);

  const handleSave = useCallback(() => {
    if (activeScriptId) {
      saveActiveScript();
    } else {
      createScript('Untitled Script');
    }
  }, [activeScriptId, saveActiveScript, createScript]);

  const handleNew = useCallback((name: string, code?: string) => {
    createScript(name, code);
  }, [createScript]);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const canPromote = isFeatureEnabled('automate.extensions') && !!extensionHost && editorContent.trim().length > 0;

  const handleDeleteConfirm = useCallback(() => {
    if (deleteConfirmId) {
      deleteScript(deleteConfirmId);
    }
  }, [deleteConfirmId, deleteScript]);

  const handleFixWithLlm = useCallback(() => {
    if (!lastError) return;
    setChatPanelVisible(true);
    const state = useViewerStore.getState();
    queueChatRepairRequest({
      error: lastError,
      diagnostics: state.scriptLastDiagnostics,
      reason: lastError.startsWith('Preflight validation failed:') ? 'preflight' : 'runtime',
    });
  }, [lastError, queueChatRepairRequest, setChatPanelVisible]);

  const toggleChat = useCallback(() => {
    setChatPanelVisible(!chatPanelVisible);
  }, [chatPanelVisible, setChatPanelVisible]);

  return (
    <div className="h-full flex bg-background">
      {/* Left side: Script editor + output */}
      <div className={cn('flex flex-col min-w-0', chatPanelVisible ? 'flex-1' : 'w-full')}>
        {/* Header */}
        <div className="flex items-center gap-1 px-2 py-1.5 border-b shrink-0">
          <FileCode2 className="h-4 w-4 text-muted-foreground shrink-0" />
          <span className="text-sm font-medium truncate">
            {/* The script's own name is content and stays; the generic panel
                title only where no host (the dock's tab) shows it already. */}
            {activeScript ? activeScript.name : hostShowsTitle ? null : t('scriptPanel.header.defaultTitle')}
            {editorDirty && <span className="text-muted-foreground ml-1">*</span>}
          </span>
          <div className="flex-1" />

          {/* Script selector dropdown */}
          {savedScripts.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  label={t('scriptPanel.header.selectScriptAriaLabel')}
                  size="icon-xs"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {savedScripts.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    onClick={() => setActiveScriptId(s.id)}
                    className={cn(s.id === activeScriptId && 'bg-accent')}
                  >
                    <FileCode2 className="h-3.5 w-3.5 mr-2" />
                    {s.name}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                {activeScriptId && (
                  <DropdownMenuItem
                    onClick={() => setDeleteConfirmId(activeScriptId)}
                    className="text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-2" />
                    {t('common.delete')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* AI Chat toggle */}
          {ai && <IconButton
            label={chatPanelVisible ? t('scriptPanel.header.hideAiChat') : t('scriptPanel.header.showAiChat')}
            variant="toggle"
            size="icon-xs"
            aria-pressed={chatPanelVisible}
            onClick={toggleChat}
            {...tourAnchor(TOUR_ANCHORS.scriptChatToggle)}
          >
            <Bot className="h-3.5 w-3.5" />
          </IconButton>}
        </div>

        <ScriptFileControls />
        {/* Post-authoring install banner keeps the Promote action beside authored code. */}
        {canPromote && chatToolReady?.kind === 'script' && (
          <div className="shrink-0 border-b bg-primary/15 px-3 py-2.5 ring-1 ring-inset ring-primary/40">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Wrench className="h-4 w-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold">{t('scriptPanel.toolReady.title')}</div>
                <div className="text-2xs text-muted-foreground">
                  {t('scriptPanel.toolReady.description')}
                </div>
              </div>
              <Button
                size="sm"
                onClick={() => {
                  setPromoteOpen(true);
                  setChatToolReady(null);
                }}
                className="shrink-0"
              >
                <Wrench className="mr-1 h-3.5 w-3.5" />
                {t('scriptPanel.toolReady.installButton')}
              </Button>
              <IconButton
                label={t('scriptPanel.toolReady.dismissAriaLabel')}
                size="icon-xs"
                onClick={() => setChatToolReady(null)}
                className="shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </IconButton>
            </div>
          </div>
        )}

        <ScriptPanelToolbar
          executionState={executionState}
          lastResult={lastResult}
          canPromote={canPromote}
          scriptCanUndo={scriptCanUndo}
          scriptCanRedo={scriptCanRedo}
          onRun={handleRun}
          onSave={handleSave}
          onPromote={() => setPromoteOpen(true)}
          onUndo={undoScriptEditor}
          onRedo={redoScriptEditor}
          onNew={handleNew}
          onReset={reset}
        />

        {/* Code Editor */}
        <div className="flex-1 min-h-0 overflow-hidden" {...tourAnchor(TOUR_ANCHORS.scriptEditor)}>
          <CodeEditor
            value={editorContent}
            onChange={setEditorContent}
            onSelectionChange={setScriptCursorContext}
            onHistoryChange={setScriptHistoryState}
            registerApplyAdapter={registerScriptEditorApplyAdapter}
            onRun={handleRun}
            onSave={handleSave}
            className="h-full"
          />
        </div>

        <ScriptOutputConsole
          collapsed={outputCollapsed}
          onToggleCollapsed={() => setOutputCollapsed(!outputCollapsed)}
          lastError={lastError}
          lastResult={lastResult}
          aiAvailable={ai}
          onFixWithLlm={handleFixWithLlm}
        />
      </div>

      {/* Right side: AI Chat panel (collapsible, resizable) */}
      {chatPanelVisible && (
        <>
          <ChatResizeHandle width={chatWidth} onWidthChange={setChatWidth} onMouseDown={handleChatResizeStart} />
          <div style={{ width: chatWidth }} className="shrink-0 h-full min-w-0">
            <ChatPanel onClose={() => setChatPanelVisible(false)} />
          </div>
        </>
      )}

      {/* Delete confirmation dialog */}
      <Dialog open={deleteConfirmId !== null} onOpenChange={(open) => { if (!open) setDeleteConfirmId(null); }}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{t('scriptPanel.deleteDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('scriptPanel.deleteDialog.confirmPrefix')}
              {deleteConfirmScript?.name ?? t('scriptPanel.deleteDialog.fallbackScriptName')}
              {t('scriptPanel.deleteDialog.confirmSuffix')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteConfirmId(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" onClick={handleDeleteConfirm}>
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {promoteOpen && canPromote && (
        <PromoteToolDialog
          open={promoteOpen}
          source={editorContent}
          initialName={savedScripts.find((s) => s.id === activeScriptId)?.name}
          onClose={() => setPromoteOpen(false)}
        />
      )}
    </div>
  );
}
