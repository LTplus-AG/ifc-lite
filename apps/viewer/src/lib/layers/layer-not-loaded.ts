/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { CompositionBusy } from '@/hooks/ingest/federatedIfcxActions';
import { WorkflowBusy } from '@/lib/flow/run-session';
import { DEFAULT_LOCAL_REF } from './browser-store';

/** A published layer was written, but loading it was refused. Nothing was closed, and its edits are still pending (#14706). So is a peer's edit made since, which the layer does not hold. */
export class LayerNotLoaded extends Error {
  constructor() {
    super(`The layer was published onto the local ref "${DEFAULT_LOCAL_REF}" but not loaded, because another model was being opened or a workflow was started meanwhile. The published edits stay pending and are already in that layer; publishing them again adds a second layer. Undo in this session does not remove edits from the stored layer.`);
  }
}

/**
 * A layer is written before it is loaded, so a refusal of that load has to say so: the user or agent
 * would publish it again. Anything else went wrong and stays what it is.
 */
export function asLayerNotLoaded(error: unknown): unknown {
  return error instanceof CompositionBusy || error instanceof WorkflowBusy ? new LayerNotLoaded() : error;
}
