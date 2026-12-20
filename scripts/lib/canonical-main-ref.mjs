/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Prints `refs/remotes/<canonical remote>/main` for the repository in the
 * current directory (`refs/remotes/origin/main` when no remote points at
 * LTplus-AG/ifc-lite), fully qualified so a tag or branch of the short name
 * cannot shadow it, for shell scripts that need the same base the node gates
 * use (#7031; perf/ab.sh):
 * `MAIN_REF="$(node scripts/lib/canonical-main-ref.mjs)"`.
 */

import { canonicalMainRefIn } from './canonical-remote.mjs';

process.stdout.write(`refs/remotes/${canonicalMainRefIn(process.cwd())}\n`);
