/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StateCreator } from 'zustand';
import type { DocumentSpec } from '@/lib/document/types';
import {
  getLoadedDocumentContent,
  loadDocumentPersistence,
  type DocumentPersistenceModule,
} from '@/lib/document/content-lazy';
import type { ContentDefinition } from '@/lib/storage/content-migration';
import type { ContentCommitReceipt } from '@/lib/storage/content-library';
import { createContentLibrary, initialContentStatus, type ContentStatus } from '@/lib/storage/content-library';
import { defineSliceTeardown, notApplicable } from '../teardown.js';

export interface DocumentSlice {
  documents: DocumentSpec[];
  documentsStorage: ContentStatus;
  initializeDocuments: () => Promise<boolean>;
  refreshDocuments: (committed?: readonly ContentCommitReceipt[]) => Promise<boolean>;
  restoreDocuments: () => Promise<boolean>;
  retryDocumentsSave: () => Promise<boolean>;
  activeDocumentId: string | null;
  documentPanelVisible: boolean;
  upsertDocument: (document: DocumentSpec) => Promise<boolean>;
  stageDocument: (document: DocumentSpec) => void;
  deleteDocument: (id: string) => Promise<boolean>;
  setActiveDocumentId: (id: string | null) => void;
  setDocumentPanelVisible: (visible: boolean) => void;
}

/** `load` fetches `lib/document/persistence.ts` on first document use; a test can inject a custom/failing loader. */
export const documentSlice = (
  load: () => Promise<Pick<DocumentPersistenceModule, 'documentContent'>> = loadDocumentPersistence,
): StateCreator<DocumentSlice, [], [], DocumentSlice> => (set, get) => {
  const useSharedRegistry = load === loadDocumentPersistence;
  let resolvedContent: ContentDefinition<DocumentSpec> | null = useSharedRegistry ? getLoadedDocumentContent() : null;
  let inFlightLoad: Promise<boolean> | null = null;
  let resetGeneration = 0;
  let editGeneration = 0;
  const itemGeneration = new Map<string, number>();

  const currentContent = (): ContentDefinition<DocumentSpec> | null =>
    resolvedContent ?? (useSharedRegistry ? getLoadedDocumentContent() : null);

  const bumpItem = (id: string): number => {
    editGeneration += 1;
    const next = (itemGeneration.get(id) ?? 0) + 1;
    itemGeneration.set(id, next);
    return next;
  };

  const ensureContent = (): Promise<boolean> => {
    if (currentContent()) return Promise.resolve(true);
    inFlightLoad ??= load()
      .then((mod) => {
        resolvedContent = mod.documentContent;
        return true;
      })
      .catch((error: unknown) => {
        console.warn('[Documents] Persistence module could not be loaded:', error);
        return false;
      })
      .finally(() => {
        inFlightLoad = null;
      });
    return inFlightLoad;
  };

  const markUnavailable = (): false => {
    set((state) => ({ documentsStorage: { ...state.documentsStorage, phase: 'unavailable' } }));
    return false;
  };

  const contentDef: ContentDefinition<DocumentSpec> = {
    kind: 'document',
    legacyKey: 'ifc-lite-documents',
    mergeCommitted: (current, staged, committed) => {
      const content = currentContent();
      if (!content) throw new Error('Document persistence not loaded');
      return content.mergeCommitted ? content.mergeCommitted(current, staged, committed) : current;
    },
    decode: (value) => {
      const content = currentContent();
      if (!content) throw new Error('Document persistence not loaded');
      return content.decode(value);
    },
  };

  const initializeDocuments = (): Promise<boolean> => {
    if (currentContent()) return library.initialize();
    return ensureContent().then((ok) => (ok ? library.initialize() : markUnavailable()));
  };

  const refreshDocuments = (committed?: readonly ContentCommitReceipt[]): Promise<boolean> => {
    if (currentContent()) return library.refresh(committed);
    return ensureContent().then((ok) => (ok ? library.refresh(committed) : false));
  };

  const restoreDocuments = (): Promise<boolean> => {
    const reset = ++resetGeneration;
    if (currentContent()) return library.restore();
    const edits = editGeneration;
    return ensureContent().then((ok) => (
      ok && reset === resetGeneration && edits === editGeneration ? library.restore() : false
    ));
  };

  const library: ReturnType<typeof createContentLibrary<DocumentSpec>> = createContentLibrary(
    contentDef,
    () => get().documents,
    (entries, status) => set({ documents: entries, documentsStorage: status }),
    {
      onActivate: initializeDocuments,
      onRefresh: () => refreshDocuments(),
      onRestore: restoreDocuments,
    },
  );

  return {
    documents: [], documentsStorage: initialContentStatus(), activeDocumentId: null, documentPanelVisible: false,
    initializeDocuments,
    refreshDocuments,
    retryDocumentsSave: () => {
      if (currentContent()) return library.retry();
      return ensureContent().then((ok) => (ok ? library.retry() : false));
    },
    restoreDocuments,
    stageDocument: (entry) => {
      const gen = bumpItem(entry.id);
      const reset = resetGeneration;
      const content = currentContent();
      if (content) {
        const document = content.decode(entry);
        if (document) library.stage(document.id, document);
        return;
      }
      void ensureContent()
        .then((ok) => {
          if (!ok || reset !== resetGeneration || itemGeneration.get(entry.id) !== gen) return;
          const loaded = currentContent();
          const document = loaded?.decode(entry);
          if (document) library.stage(document.id, document);
        })
        .catch((error: unknown) => {
          console.warn('[Documents] Cold stageDocument failed:', error);
        });
    },
    upsertDocument: (document) => {
      const gen = bumpItem(document.id);
      const reset = resetGeneration;
      if (currentContent()) return library.put(document.id, document);
      return ensureContent().then((ok) => (
        ok && reset === resetGeneration && itemGeneration.get(document.id) === gen
          ? library.put(document.id, document)
          : false
      ));
    },
    deleteDocument: (id) => {
      const gen = bumpItem(id);
      const reset = resetGeneration;
      if (get().activeDocumentId === id) set({ activeDocumentId: null });
      if (currentContent()) return library.put(id, null);
      return ensureContent().then((ok) => (
        ok && reset === resetGeneration && itemGeneration.get(id) === gen
          ? library.put(id, null)
          : false
      ));
    },
    setActiveDocumentId: activeDocumentId => set({ activeDocumentId }),
    setDocumentPanelVisible: documentPanelVisible => set({ documentPanelVisible }),
  };
};

export const createDocumentSlice: StateCreator<DocumentSlice, [], [], DocumentSlice> = documentSlice();

export const documentTeardown = defineSliceTeardown(
  'documentSlice',
  ['documentPanelVisible'],
  {
    'session-reset': () => ({ documentPanelVisible: false }),
    'model-removed': notApplicable,
    'all-models-cleared': notApplicable,
  },
);
