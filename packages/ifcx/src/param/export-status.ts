/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComposedNode } from '../types.js';
import { bakeDefinition, effectiveProfile, profileRequirements, projectProfile } from './bake-profile.js';
import { isDigest, RECORD_LANGUAGE } from './derived-record.js';
import { carrier, matchesProfile, missingReferences, ownKeys } from './carrier.js';
import type { EmbeddedDefinition, EmbeddedDefinitionReader } from './embedded-definitions.js';
import type { ExportElement } from './export-scene-types.js';
import { canReadDeclarations, CarrierError, hashInputs, PARAM_DERIVED, PARAM_REF, paramRecord, storedInputsHash } from './inputs-hash.js';
import { JcsError } from './jcs.js';

/** The definition a node pins, when the file embeds it under the pinned digest, id and version, in a release that can be read. */
export function pinnedDefinition(node: ComposedNode, getDefinition: EmbeddedDefinitionReader): EmbeddedDefinition | undefined {
  const pin = paramRecord(node.attributes.get(PARAM_REF));
  if (typeof pin?.digest !== 'string') return undefined;
  const document = getDefinition(pin.digest)?.document;
  if (!document || document instanceof Error || !canReadDeclarations(document.language) || `${document.id}@${document.version}` !== pin.definition) return undefined;
  return document;
}

/** The key that two edges of a type node supply, so that neither value counts. */
export function typeConflict(type: ComposedNode, composed: ReadonlyMap<string, ComposedNode>): string | undefined {
  try {
    carrier(type, composed);
  } catch (error) {
    if (!(error instanceof CarrierError)) throw error;
    if (error.code === 'inheritsConflict') return error.message;
  }
  return undefined;
}

/**
 * Why an instance may not be exported: its stored geometry and its current values can disagree. This reads stamps
 * and inputs only. That the geometry follows from the inputs takes an evaluator.
 *
 * @param inputs what the export reads as the inputs. They must have the hash of the record, so that no value is
 * written that the geometry was not made from.
 */
export function instanceFault(
  node: ComposedNode,
  composed: ReadonlyMap<string, ComposedNode>,
  definition: EmbeddedDefinition | undefined,
  inputs: ReadonlyMap<string, unknown>,
  type: ComposedNode | undefined,
  profile: unknown,
  outputs: ReadonlySet<string>,
): ExportElement['fault'] {
  const fault = (message: string): ExportElement['fault'] => ({ code: 'instanceStatus', message });
  const stale = node.attributes.get('ifcxparam::stale');
  const marker = paramRecord(stale)?.status ?? stale;
  if (marker === 'stale' || marker === 'failed') return fault(`The file marks this instance as ${marker}`);
  const pinned = node.attributes.has(PARAM_REF);
  const pin = paramRecord(node.attributes.get(PARAM_REF));
  const typePin = paramRecord(type?.attributes.get(PARAM_REF));
  if (typePin && ownKeys(node).has(PARAM_REF) && (pin?.definition !== typePin.definition || pin?.digest !== typePin.digest)) {
    return fault('The instance pins another definition than its type');
  }
  const record = paramRecord(node.attributes.get(PARAM_DERIVED));
  if (!record) return pinned ? fault('The instance has no derived record, so it was never evaluated') : undefined;
  // The pin is one of the inputs, so a record with a hash is compared even where the pin is gone.
  if (!pinned && record.inputsHash === undefined) return undefined;
  try {
    if (pinned && record.language === RECORD_LANGUAGE) {
      // A missing definition prevents comparison, but a 1.0 occurrence still needs its stamp.
      const [kind, representations] = projectProfile(profile);
      if (!isDigest(record.bakeProfileDigest) || kind === 'invalid') {
        return fault('The occurrence has an invalid or missing bake profile or digest.');
      }
      if (definition) {
        // The 1.0 evaluator and writer stamp representation names only. cutHeight belongs to 1.1.
        const expected = profileRequirements(bakeDefinition(definition), effectiveProfile(definition, { representations }));
        if (record.bakeProfileDigest !== expected.digest || !matchesProfile([...outputs], expected)) {
          return fault('The stored geometry has no matching bake profile. Evaluate this occurrence again before exporting.');
        }
      }
    }
    const isCurrent = storedInputsHash(inputs) === record.inputsHash;
    try {
      carrier(node, composed);
    } catch (error) {
      // A node that is missing somewhere above it could have added an input, but not when those that are there have the hash.
      if (!(error instanceof CarrierError) || !isCurrent || (error.code !== 'unverified' && error.code !== 'inheritsMissing')) throw error;
      // An unrelated missing node must never hide a missing or ambiguous type edge.
      const types = Object.entries(node.inherits ?? {}).filter(([edge]) => edge.endsWith('Type'));
      if (types.length > 1) throw new CarrierError('typeAmbiguous', node.path, types[1][0]);
      for (const [edge, path] of types) {
        const target = composed.get(path);
        if (!target || missingReferences.has(target)) throw new CarrierError('inheritsMissing', node.path, edge);
      }
    }
    if (definition) hashInputs(inputs, definition, type ? ownKeys(node) : undefined);
    if (!isCurrent) return fault('The inputs have changed since the geometry was stored');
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
