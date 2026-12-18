/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { StepTextScan } from './step-lexing.js';

// Keep these values aligned with `ifc_lite_core::limits`: the direct
// TypeScript decoder and the Rust/native/WASM decoder enforce the same record
// boundary even though they cannot import one another at runtime.
export const MAX_STEP_RECORD_BYTES = 32 * 1024 * 1024;
export const MAX_STEP_TOP_LEVEL_TOKENS = 256;
export const MAX_STEP_LIST_ITEMS = 262_144;
export const MAX_STEP_RECORD_TOKENS = 1_048_576;
export const MAX_STEP_RETAINED_BYTES = 64 * 1024 * 1024;

const ARRAY_BASE_BYTES = 32;
const ARRAY_ITEM_BYTES = 16;

export class StepRecordLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StepRecordLimitError';
  }
}

/** Shared token and retained-output accounting for one decoded record. */
export class StepRecordBudget {
  private tokens = 0;
  private retainedBytes = 0;

  consumeToken(): void {
    this.tokens++;
    if (this.tokens > MAX_STEP_RECORD_TOKENS) {
      throw new StepRecordLimitError('STEP record exceeds the token budget');
    }
  }

  retainArray(items = 0): void {
    this.retain(ARRAY_BASE_BYTES + items * ARRAY_ITEM_BYTES);
  }

  retainArrayItem(): void {
    this.retain(ARRAY_ITEM_BYTES);
  }

  retainString(value: string): void {
    // JavaScript strings may retain two bytes per UTF-16 code unit.
    this.retain(value.length * 2);
  }

  private retain(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      throw new StepRecordLimitError('STEP retained allocation size overflowed');
    }
    this.retainedBytes += bytes;
    if (this.retainedBytes > MAX_STEP_RETAINED_BYTES) {
      throw new StepRecordLimitError('STEP record exceeds the retained allocation budget');
    }
  }
}

/**
 * Visit top-level STEP items without retaining a sibling token array. The
 * width check happens before the next token substring is materialized.
 */
export function walkTopLevelItems(
  text: string,
  maxItems: number,
  visit: (item: string, index: number, isFinal: boolean) => void,
  lastIndex = Infinity,
): void {
  const scan = new StepTextScan(text);
  let depth = 0;
  let count = 0;
  let segmentStart = 0;
  let rebuilt: string | undefined;

  const emit = (end: number, isFinal: boolean): boolean => {
    if (count >= maxItems) {
      throw new StepRecordLimitError('STEP list exceeds the item-width budget');
    }
    const item = `${rebuilt ?? ''}${text.slice(segmentStart, end)}`.trim();
    visit(item, count, isFinal);
    const shouldStop = count >= lastIndex;
    count++;
    rebuilt = undefined;
    return shouldStop;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'") {
      const close = stepStringLiteralEnd(text, i);
      i = (close < 0 ? text.length : close) - 1;
      continue;
    }
    const comment = char === '/' ? scan.skipLexicalAt(i) : -1;
    if (comment > i) {
      rebuilt = `${rebuilt ?? ''}${text.slice(segmentStart, i)} `;
      segmentStart = comment;
      i = comment - 1;
    } else if (char === ',' && depth === 0) {
      if (emit(i, false)) return;
      segmentStart = i + 1;
    } else {
      if (char === '(') depth++;
      else if (char === ')') depth--;
    }
  }
  emit(text.length, true);
}
