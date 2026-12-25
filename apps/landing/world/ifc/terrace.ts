/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Assembles the whole building. Pure: the same revision always gives the same bytes. */
import { ANCHORS, ROOF, ROOF_ELEVATION } from './grid.ts';
import { Model } from './model.ts';
import { balustrades } from './balustrade.ts';
import { facade } from './facade.ts';
import { interior } from './interior.ts';
import { georeference } from './site.ts';
import { node } from './node.ts';
import { outside } from './outside.ts';
import { roofscape } from './roof.ts';
import { services } from './services.ts';
import { spaces } from './spaces.ts';
import { structure } from './structure.ts';

export interface Revision { number: string; fileName: string; date: string; ogTwoFireRating: boolean }

export function terrace(revision: Revision): { model: Model; content: string } {
  const model = new Model({
    name: 'Terrace', description: `Terraced building, revision ${revision.number}`, fileName: revision.fileName,
    timestamp: Date.parse(revision.date),
    storeys: [...ANCHORS.building.storeys, { name: ROOF, elevation: ROOF_ELEVATION }],
  });
  georeference(model);
  structure(model, { storey: 'OG2', withoutFireRating: !revision.ogTwoFireRating });
  spaces(model);
  facade(model);
  balustrades(model);
  roofscape(model);
  interior(model);
  node(model);
  services(model);
  outside(model);
  return { model, content: model.finish() };
}
