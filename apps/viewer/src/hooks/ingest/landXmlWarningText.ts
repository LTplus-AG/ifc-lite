/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileOpeningRefusal, fileOpeningText } from '@/lib/file-opening-text';
import type { LandXmlWarning } from './landXmlWarnings.js';

/** What the user reads for a warning of a LandXML load. */
export function landXmlWarningText(warning: LandXmlWarning): string {
  if (typeof warning === 'string') return warning;
  if (warning.kind === 'pipe') {
    const { name, id, problem } = warning;
    const reason = typeof problem === 'string'
      ? fileOpeningRefusal(`landXml.why.${problem}`) : fileOpeningRefusal('landXml.why.source', { reason: problem.source });
    return fileOpeningText('landXml.pipe', { name, id, reason });
  }
  const { kind, ...params } = warning;
  return fileOpeningText(`landXml.${kind}`, params);
}
