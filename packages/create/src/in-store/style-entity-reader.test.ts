/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { fixture } from './material-color.oracle.js';
import { createStyleEntityReader } from './style-entity-reader.js';

it('#13360 Y4 decodes IFC5 named edits with the IFC4X3 reader schema', async () => {
  const { editor, store } = await fixture('IFC4X3', "#40=IFCROAD('0road00000000000000000',$,'Road',$,$,$,$,$,$,.NOTDEFINED.);");
  editor.setAttribute(40, 'PredefinedType', 'userdefined');
  const read = createStyleEntityReader({ ...store, schemaVersion: 'IFC5' }, editor);
  expect(read(40)?.attributes).toContain('.USERDEFINED.');
});
