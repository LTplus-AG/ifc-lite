/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Flow graphs: the saved graphs, the one being edited, and the last run.
 *
 * Saved graphs are workspace preferences (localStorage) and survive every
 * teardown, like scripts and dashboards. The run result, the running flag
 * and the panel flag describe the outgoing model and are cleared on a
 * session reset (`flowSlice.teardown.ts`).
 */

import type { StateCreator } from 'zustand';
import type { FlowDocument, RunResult } from '@ifc-lite/flow';
import { isContributedFlowId } from '../../services/extensions/contributed-flow-id.js';
import { BrowserTrackingStore, canCreateFlow, isFlowWithinSizeLimit, loadSavedFlows, newFlowDocument, saveFlows, storageMayHoldFlow, type SavedFlow } from '../../lib/flow/persistence.js';
import type { WorkflowArtifact } from '../../lib/flow/artifact.js';
import { cancelFlowRun } from '../../lib/flow/run-session.js';
import { clearPlayerValues } from '../../lib/flow/player-values.js';

/** A finished run's time window and the graph document that ran in it. */
export interface FlowRunWindow {
  readonly start: number;
  readonly end: number;
  /**
   * The document AS RUN. Publish derives its provenance (graph id, writing
   * nodes, tracking keys) from this, not from the working copy: an edit made
   * after the run must not be credited with the run's writes (#5380 review).
   */
  readonly doc: FlowDocument;
  /**
   * Ids of the pending mutations this run created through the SDK backend,
   * still pending when it finished. Publish selects by these ids, not by
   * time: an inclusive millisecond window also took in a manual edit made in
   * the same millisecond the run ended (#5380 review), and "pending after, not
   * before" took in a manual edit made while the run was in flight (#5634).
   */
  readonly mutationIds: ReadonlySet<string>;
  /** Earlier writing nodes and exact checkpoint ownership across reviewed segments. */
  readonly writingNodes?: readonly { nodeId: string; trackingKey: string }[];
  readonly checkpointId?: string;
}

export interface FlowSlice {
  flowPanelVisible: boolean;
  flowView: 'editor' | 'player';
  flowProgress: string | null;
  flowRunWarnings: string[];
  flowArtifacts: WorkflowArtifact[];
  flowStorageError: string | null;
  setFlowView: (view: 'editor' | 'player') => void;
  setFlowProgress: (progress: string | null) => void;
  setFlowRunWarnings: (warnings: string[]) => void;
  setFlowArtifacts: (artifacts: WorkflowArtifact[]) => void;
  savedFlows: SavedFlow[];
  /** Id of the saved graph the editor holds, or `null` for none. */
  activeFlowId: string | null;
  /** The working copy the editor mutates; saved back explicitly. */
  flowDoc: FlowDocument | null;
  flowDirty: boolean;
  flowSelectedNodeId: string | null;
  flowRunning: boolean;
  flowLastRun: RunResult | null;
  flowLastError: string | null;
  /**
   * When the last run started and finished, and the graph version it ran.
   * Publish scopes "this run's" mutations to this CLOSED window: an
   * open-ended "since the run started" would also sweep in edits the user
   * made by hand afterwards and publish them under the graph's provenance.
   */
  flowLastRunWindow: FlowRunWindow | null;

  setFlowPanelVisible: (visible: boolean) => void;
  /** Create, save and open a new graph. Returns `null` when the graph limit is reached. */
  createFlow: (name: string) => string | null;
  openFlow: (id: string) => void;
  /** Persist the working copy; a no-op when nothing is open. */
  saveFlow: () => void;
  deleteFlow: (id: string) => boolean;
  /** Import a validated document as a new saved graph (a fresh id when one collides). */
  importFlow: (doc: FlowDocument) => string | null;
  /**
   * Open an extension-contributed graph read-only. It is NOT a saved graph:
   * `activeFlowId` is cleared so Save can never write it over the saved graph
   * that was open before (#5431 review).
   */
  openContributedFlow: (doc: FlowDocument) => void;
  /** Close whatever graph is open, saved or contributed. */
  closeFlow: () => void;
  /** Replace the working copy (an editor edit); marks it dirty. */
  setFlowDoc: (doc: FlowDocument) => void;
  setFlowSelectedNodeId: (id: string | null) => void;
  setFlowRunning: (running: boolean) => void;
  setFlowLastRun: (run: RunResult | null, error?: string | null, window?: FlowRunWindow | null) => void;
}

export const createFlowSlice: StateCreator<FlowSlice, [], [], FlowSlice> = (set, get) => ({
  flowPanelVisible: false,
  flowView: 'editor', flowProgress: null, flowRunWarnings: [], flowArtifacts: [], flowStorageError: null,
  setFlowView: (flowView) => set({ flowView }),
  setFlowProgress: (flowProgress) => set({ flowProgress }),
  setFlowRunWarnings: (flowRunWarnings) => set({ flowRunWarnings }),
  setFlowArtifacts: (flowArtifacts) => set({ flowArtifacts }),
  savedFlows: loadSavedFlows(),
  activeFlowId: null,
  flowDoc: null,
  flowDirty: false,
  flowSelectedNodeId: null,
  flowRunning: false,
  flowLastRun: null,
  flowLastError: null,
  flowLastRunWindow: null,

  setFlowPanelVisible: (visible) => set({ flowPanelVisible: visible }),

  createFlow: (name) => {
    const { savedFlows } = get();
    if (!canCreateFlow(savedFlows.length)) return null;
    const doc = newFlowDocument(name.trim() || 'Untitled flow');
    const next = [...savedFlows, { doc, updatedAt: Date.now() }];
    const persisted = saveFlows(next);
    set({ flowStorageError: persisted ? null : 'Workflow is available in memory, but browser storage refused the save.' });
    set({ savedFlows: next, activeFlowId: doc.id, flowDoc: doc, flowDirty: !persisted, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] });
    return doc.id;
  },

  openFlow: (id) => {
    const saved = get().savedFlows.find((f) => f.doc.id === id);
    if (!saved) return;
    set({ activeFlowId: id, flowDoc: saved.doc, flowDirty: false, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] });
  },

  saveFlow: () => {
    const { activeFlowId, flowDoc, savedFlows } = get();
    if (!activeFlowId || !flowDoc) return;
    if (!isFlowWithinSizeLimit(flowDoc)) { set({ flowStorageError: 'Workflow exceeds the 500 KB save limit. Use external file slots for large definitions.' }); return; }
    const entry: SavedFlow = { doc: flowDoc, updatedAt: Date.now() };
    const next = savedFlows.some((f) => f.doc.id === activeFlowId)
      ? savedFlows.map((f) => (f.doc.id === activeFlowId ? entry : f))
      : [...savedFlows, entry];
    const persisted = saveFlows(next);
    set({ flowStorageError: persisted ? null : 'Workflow is available in memory, but browser storage refused the save.' });
    set({ savedFlows: next, flowDirty: !persisted });
  },

  deleteFlow: (id) => {
    const next = get().savedFlows.filter((f) => f.doc.id !== id);
    const persisted = saveFlows(next);
    // A memory-only delete of a stored graph would undo itself on reload, so it is
    // refused, as is one storage cannot rule out; a graph storage provably never
    // held (its save was refused too) is still removable.
    if (!persisted && storageMayHoldFlow(id)) {
      set({ flowStorageError: 'Browser storage could not record the deletion, so the workflow is kept.' });
      return false;
    }
    // The sidecar is the graph's; a graph deleted here and re-imported later
    // under the same id must not inherit tracked elements it never made. The
    // Player's last-used inputs are the graph's too, for the same reason.
    BrowserTrackingStore.clear(id);
    clearPlayerValues(id);
    const closing = get().activeFlowId === id;
    set({ savedFlows: next, ...(persisted ? { flowStorageError: null } : {}), ...(closing ? { activeFlowId: null, flowDoc: null, flowDirty: false, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] } : {}) });
    return true;
  },

  importFlow: (doc) => {
    const { savedFlows } = get();
    if (!isFlowWithinSizeLimit(doc)) { set({ flowStorageError: 'Workflow exceeds the 500 KB import limit. Use external file slots for large definitions.' }); return null; }
    if (!canCreateFlow(savedFlows.length)) return null;
    // `ext:` ids are reserved for extension-contributed graphs: a saved graph
    // carrying one would be taken for a contribution and closed or made
    // read-only (#5431 review), so it gets a fresh id like a collision does.
    const reserved = isContributedFlowId(doc.id);
    const id = reserved || savedFlows.some((f) => f.doc.id === doc.id) ? crypto.randomUUID() : doc.id;
    const imported: FlowDocument = { ...doc, id };
    const next = [...savedFlows, { doc: imported, updatedAt: Date.now() }];
    const persisted = saveFlows(next);
    set({ flowStorageError: persisted ? null : 'Workflow is available in memory, but browser storage refused the save.' });
    set({ savedFlows: next, activeFlowId: id, flowDoc: imported, flowDirty: !persisted, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] });
    return id;
  },

  openContributedFlow: (doc) => set({ activeFlowId: null, flowDoc: doc, flowDirty: false, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] }),
  closeFlow: () => set({ activeFlowId: null, flowDoc: null, flowDirty: false, flowSelectedNodeId: null, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] }),

  setFlowDoc: (doc) => { cancelFlowRun(); set({ flowDoc: doc, flowDirty: true, flowLastRun: null, flowLastError: null, flowLastRunWindow: null, flowArtifacts: [], flowProgress: null, flowRunWarnings: [] }); },
  setFlowSelectedNodeId: (id) => set({ flowSelectedNodeId: id }),
  setFlowRunning: (running) => set({ flowRunning: running }),
  setFlowLastRun: (run, error = null, window = null) => set({ flowLastRun: run, flowLastError: error, flowLastRunWindow: window, flowRunning: false }),
});
