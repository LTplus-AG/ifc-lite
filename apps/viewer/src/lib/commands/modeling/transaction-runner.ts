/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { refused } from '@/lib/refusal';
import type { CommandContext, ModelingCommand } from './types.js';
import type { TransactionOutcome, TransactionStore } from './transaction.js';

export type TransactionRunner = (
  store: TransactionStore,
  cmd: ModelingCommand,
  g: unknown,
  ctx: CommandContext,
) => TransactionOutcome;

let registeredRunner: TransactionRunner | null = null;

export function registerTransactionRunner(runner: TransactionRunner): void {
  registeredRunner = runner;
}

export function invokeTransactionRunner(
  store: TransactionStore,
  cmd: ModelingCommand,
  g: unknown,
  ctx: CommandContext,
): TransactionOutcome {
  if (!registeredRunner) {
    return refused({ reason: 'Authoring transaction runtime is not loaded yet.', message: { labelKey: 'notices.edit.toolsLoading' } });
  }
  return registeredRunner(store, cmd, g, ctx);
}
