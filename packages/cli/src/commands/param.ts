/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite param`: catalogues for parametric definitions (LTplus-AG/ifcx-param#94).
 *
 * Exit codes: 0 every row was accepted, 1 at least one was refused, 2 nothing could be read.
 */

import { forTerminal } from '../param/finding.js';
import { InputError } from '../param/json-input.js';
import { BATCH_HELP, batchCommand } from './param-batch.js';

export async function paramCommand(args: string[]): Promise<void> {
  const [action, ...rest] = args;
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(BATCH_HELP);
    return;
  }
  try {
    if (action === 'batch') process.exitCode = await batchCommand(rest);
    else throw new InputError(`${action === undefined ? 'name an action' : `unknown action ${action}`}: batch`);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    process.stderr.write(forTerminal(`Error [param]: ${error.message}\n`));
    process.exitCode = 2;
  }
}
