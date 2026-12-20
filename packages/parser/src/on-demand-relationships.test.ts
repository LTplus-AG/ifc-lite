/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, beforeAll } from 'vitest';
import { StepTokenizer } from './tokenizer.js';
import { ColumnarParser, type IfcDataStore } from './columnar-parser.js';
// Reached only through entry points main already has, so CI's revert oracle
// can still load this file with the move reverted.
import { extractRelationshipsOnDemand, extractGroupMembersOnDemand } from './on-demand-extractors.js';
import * as pkg from './index.js';

// Neutral synthetic fixture: wall #10 is voided by opening #20, which door #30
// fills; wall #10 joins wall #11 by a path connection; both walls are in group #40.
const IFC = `#1=IFCOWNERHISTORY($,$,$,$,$,$,$,0);
#2=IFCPROJECT('proj-1',#1,'Project',$,$,$,$,$,$);
#10=IFCWALL('wall-a',#1,'Wall A',$,$,$,$,$,$);
#11=IFCWALL('wall-b',#1,'Wall B',$,$,$,$,$,$);
#20=IFCOPENINGELEMENT('open-1',#1,'Opening 1',$,$,$,$,$,$);
#30=IFCDOOR('door-1',#1,'Door 1',$,$,$,$,$,$,$,$,$,$);
#40=IFCGROUP('group-1',#1,'Group 1',$,$);
#50=IFCRELVOIDSELEMENT('rel-v',#1,$,$,#10,#20);
#51=IFCRELFILLSELEMENT('rel-f',#1,$,$,#20,#30);
#52=IFCRELCONNECTSPATHELEMENTS('rel-c',#1,$,$,$,#10,#11,(),(),.ATEND.,.ATSTART.);
#53=IFCRELASSIGNSTOGROUP('rel-g',#1,$,$,(#10,#11),$,#40);`;

async function parse() {
  const source = new TextEncoder().encode(IFC);
  const entityRefs = Array.from(new StepTokenizer(source).scanEntitiesFast()).map((ref) => ({
    expressId: ref.expressId,
    type: ref.type,
    byteOffset: ref.offset,
    byteLength: ref.length,
    lineNumber: ref.line,
  }));
  return new ColumnarParser().parseLite(source.buffer.slice(0), entityRefs, {});
}

describe('on-demand-relationships', () => {
  let store: IfcDataStore;
  beforeAll(async () => {
    store = await parse();
  });

  it('reads voids, groups and path connections for a wall', () => {
    const rel = extractRelationshipsOnDemand(store, 10);
    expect(rel.voids.map((r) => r.id)).toEqual([20]);
    expect(rel.groups).toEqual([{ id: 40, name: 'Group 1', type: 'IfcGroup' }]);
    expect(rel.connections.map((r) => r.id)).toEqual([11]);
    expect(rel.fills).toEqual([]);
  });

  it('reads the opening a door fills', () => {
    const rel = extractRelationshipsOnDemand(store, 30);
    expect(rel.fills.map((r) => r.id)).toEqual([20]);
  });

  it('enumerates a group\'s members', () => {
    const members = extractGroupMembersOnDemand(store, 40);
    expect(members.map((m) => m.id).sort((a, b) => a - b)).toEqual([10, 11]);
    expect(members.every((m) => m.type === 'IfcWall')).toBe(true);
  });

  it('is the implementation the package entry point exports', () => {
    expect(pkg.extractRelationshipsOnDemand).toBe(extractRelationshipsOnDemand);
    expect(pkg.extractGroupMembersOnDemand).toBe(extractGroupMembersOnDemand);
  });
});
