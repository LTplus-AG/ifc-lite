/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComposedNode } from '../types.js';
import { carrier } from './carrier.js';
import type { EmbeddedDefinition, EmbeddedDefinitionReader } from './embedded-definitions.js';
import type { ExportElement } from './export-scene-types.js';
import { CarrierError, hashInputs, PARAM_DERIVED, PARAM_REF, paramRecord, storedInputsHash } from './inputs-hash.js';
import { JcsError } from './jcs.js';

/** The definition a node pins, when the file embeds it under the pinned digest, id and version. */
export function pinnedDefinition(node: ComposedNode, getDefinition: EmbeddedDefinitionReader): EmbeddedDefinition | undefined {
  const pin = paramRecord(node.attributes.get(PARAM_REF));
  if (typeof pin?.digest !== 'string') return undefined;
  const document = getDefinition(pin.digest)?.document;
  if (!document || document instanceof Error || `${document.id}@${document.version}` !== pin.definition) return undefined;
  return document;
}

/**
 * The inputs of an instance. A node that is missing somewhere above it could have added one, but not when the inputs
 * that are there have the hash of the record.
 */
function readableCarrier(node: ComposedNode, composed: ReadonlyMap<string, ComposedNode>, inputsHash: unknown): Pick<ReturnType<typeof carrier>, 'attributes' | 'typedOwn'> {
  try {
    return carrier(node, composed);
  } catch (error) {
    if (!(error instanceof CarrierError) || error.code !== 'unverified' || storedInputsHash(node.attributes) !== inputsHash) throw error;
    return { attributes: node.attributes };
  }
}

/**
 * Why an instance may not be exported: its stored geometry and its current values can disagree. This reads stamps
 * and inputs only. That the geometry follows from the inputs takes an evaluator.
 */
export function instanceFault(
  node: ComposedNode,
  composed: ReadonlyMap<string, ComposedNode>,
  definition: EmbeddedDefinition | undefined,
): ExportElement['fault'] {
  const fault = (message: string): ExportElement['fault'] => ({ code: 'instanceStatus', message });
  const stale = node.attributes.get('ifcxparam::stale');
  const marker = paramRecord(stale)?.status ?? stale;
  if (marker === 'stale' || marker === 'failed') return fault(`The file marks this instance as ${marker}`);
  const pinned = node.attributes.has(PARAM_REF);
  const record = paramRecord(node.attributes.get(PARAM_DERIVED));
  if (!record) return pinned ? fault('The instance has no derived record, so it was never evaluated') : undefined;
  // The pin is one of the inputs, so a record with a hash is compared even where the pin is gone.
  if (!pinned && record.inputsHash === undefined) return undefined;
  try {
    const { attributes, typedOwn } = readableCarrier(node, composed, record.inputsHash);
    if (definition) hashInputs(attributes, definition, typedOwn);
    if (storedInputsHash(attributes) !== record.inputsHash) return fault('The inputs have changed since the geometry was stored');
  } catch (error) {
    if (error instanceof CarrierError || error instanceof JcsError) return fault(`The inputs cannot be checked: ${error.message}`);
    if (error instanceof Error && error.message.startsWith('Undeclared parametric input key')) return fault(error.message);
    throw error;
  }
  return undefined;
}

/** Whether nothing can tell that the stored geometry is current: no pin, and no record with a hash of the inputs. */
export function inputsUnknown(node: ComposedNode): boolean {
  return !node.attributes.has(PARAM_REF) && paramRecord(node.attributes.get(PARAM_DERIVED))?.inputsHash === undefined;
}
