/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import type { ExportWarning } from '../export/shown-warning';
import type { ArtifactSource, OciHandoff } from './handoff-contract';
import type { HandoffPublication } from './handoff-client';
import type { ResourceSession } from './handoff-auth';
interface HandoffWorkspace {
  handoff?: OciHandoff;
  sourceSession?: ResourceSession;
  saved?: { modelId: string; artifact: ArtifactSource };
  repositorySession?: ResourceSession;
  /** `warnings` are those of the uploaded file's export, shown once the upload is confirmed. */
  unconfirmed: ReadonlyMap<string, { modelId: string; publication: HandoffPublication; warnings: readonly ExportWarning[] }>;
}
/** Tokens and opened content remain in this tab's memory. */
export const useHandoffWorkspace = create<HandoffWorkspace>(() => ({ unconfirmed: new Map() }));

export function clearFileStoreSessions(registry: string, keepIdentity?: string) {
  const stale = (session?: ResourceSession) => session?.registry === registry && session.connectionIdentity !== keepIdentity;
  useHandoffWorkspace.setState(state => {
    const sourceSession = stale(state.sourceSession) ? undefined : state.sourceSession;
    const repositorySession = stale(state.repositorySession) ? undefined : state.repositorySession;
    return sourceSession === state.sourceSession && repositorySession === state.repositorySession
      ? state
      : { sourceSession, repositorySession };
  });
}
