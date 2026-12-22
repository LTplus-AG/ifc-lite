/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Strict proposal bounds (#7241); native document/wiring validation still owns param contracts. */
import type { FlowFileSlot, FlowInput } from '@ifc-lite/flow';
import { hasOnlyKeys, isBoundedText, isInputKind, isPlainRecord } from './flow-envelope-guards';

export function parseBoundedPlayerInputs(value: unknown): FlowInput[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid bounded Flow Player inputs');
  const bindings = new Set<string>();
  const parsed: FlowInput[] = [];
  for (const input of value) {
    if (!isPlainRecord(input) || !hasOnlyKeys(input, ['nodeId', 'param', 'label', 'kind', 'options', 'fileSlots'])
      || !isBoundedText(input.nodeId, 64) || !isBoundedText(input.param, 200) || !isBoundedText(input.label, 120) || !isInputKind(input.kind)) {
      throw new Error('Invalid bounded Flow Player input');
    }
    let options: string[] | undefined;
    if (input.options !== undefined) {
      if (!Array.isArray(input.options) || input.options.length > 100 || !input.options.every((option) => isBoundedText(option, 240))) {
        throw new Error('Invalid bounded Flow Player input');
      }
      options = [...input.options];
    }
    const key = JSON.stringify([input.nodeId, input.param]);
    if (bindings.has(key)) throw new Error(`Duplicate Flow Player input: ${input.nodeId}.${input.param}`);
    bindings.add(key);
    let fileSlots: FlowFileSlot[] | undefined;
    if (input.fileSlots !== undefined) {
      if (!Array.isArray(input.fileSlots) || input.fileSlots.length > 100) throw new Error('Invalid bounded Flow Player file slots');
      fileSlots = [];
      for (const slot of input.fileSlots) {
        if (!isPlainRecord(slot) || !hasOnlyKeys(slot, ['id', 'label', 'accept', 'multiple', 'required']) || !isBoundedText(slot.id, 120) || !isBoundedText(slot.label, 120)
          || typeof slot.accept !== 'string' || slot.accept.length > 500 || typeof slot.multiple !== 'boolean' || typeof slot.required !== 'boolean') {
          throw new Error('Invalid bounded Flow Player file slot');
        }
        fileSlots.push({
          id: slot.id,
          label: slot.label,
          accept: slot.accept,
          multiple: slot.multiple,
          required: slot.required,
        });
      }
    }
    parsed.push({
      nodeId: input.nodeId,
      param: input.param,
      label: input.label,
      kind: input.kind,
      ...(options !== undefined ? { options } : {}),
      ...(fileSlots !== undefined ? { fileSlots } : {}),
    });
  }
  return parsed;
}
