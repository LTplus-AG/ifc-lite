/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14903: a joiner who draws a wall on the top storey (or a lower storey) with
 * the default top attachment and opens its properties sees the same rendered
 * PropertySetCard as the owner, without throwing on IFC5 schema checks.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ProjectUnits } from '@ifc-lite/parser';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { PropertySetCard } from '@/components/viewer/properties/PropertySetCard.js';
import { recordWallTop, resolveWallTop } from '@/lib/commands/modeling/wall-top.js';
import { useViewerStore } from '@/store';
import { joinRoom, leaveRoom, stepFile } from '@/test/room-viewer-harness.js';
import { installScriptedMesher, settleRemesh } from '@/test/scripted-mesher.js';

const GROUND = '0ground000000000000000';
const UPPER = '1upper0000000000000000';

const TWO_STOREY_FILE = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));',
  '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#9=IFCUNITASSIGNMENT((#8));',
  "#70=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#7,$,.MODEL_VIEW.,$);",
  "#71=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#7,$,.GRAPH_VIEW.,$);",
  '#10=IFCCARTESIANPOINT((0.,0.,0.));', '#11=IFCAXIS2PLACEMENT3D(#10,$,$);', '#12=IFCLOCALPLACEMENT($,#11);',
  '#13=IFCCARTESIANPOINT((0.,0.,0.));', '#14=IFCDIRECTION((0.,0.,1.));', '#15=IFCDIRECTION((1.,0.,0.));',
  '#16=IFCAXIS2PLACEMENT3D(#13,#14,#15);', '#17=IFCLOCALPLACEMENT(#12,#16);',
  '#23=IFCCARTESIANPOINT((0.,0.,3.000000));', '#26=IFCAXIS2PLACEMENT3D(#23,#14,#15);', '#27=IFCLOCALPLACEMENT(#12,#26);',
  "#40=IFCBUILDING('0bldg00000000000000000',$,'House',$,$,#12,$,$,.ELEMENT.,$,$,$);",
  `#41=IFCBUILDINGSTOREY('${GROUND}',$,'Ground',$,$,#17,$,$,.ELEMENT.,0.000000);`,
  `#42=IFCBUILDINGSTOREY('${UPPER}',$,'Upper',$,$,#27,$,$,.ELEMENT.,3.000000);`,
  "#50=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#40));",
  "#51=IFCRELAGGREGATES('1relagg000000000000000',$,$,$,#40,(#41,#42));",
], 'IFC4');

let root: Root | null = null;
let host: HTMLElement | null = null;
let mesher: ReturnType<typeof installScriptedMesher>;

function renderAttachmentCard(modelId: string, entityId: number): string {
  const view = useViewerStore.getState().mutationViews.get(modelId)!;
  const pset = view.getForEntity(entityId).find((s) => s.name === 'IfcLite_StoreyAttachment');
  assert.ok(pset, 'wall has IfcLite_StoreyAttachment pset');
  if (root) act(() => root!.unmount());
  host?.remove();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <TooltipProvider>
        <PropertySetCard pset={pset} projectUnits={ProjectUnits.empty()} modelId={modelId} entityId={entityId} />
      </TooltipProvider>,
    );
  });
  return host.textContent ?? '';
}

beforeEach(() => {
  mesher = installScriptedMesher();
});

afterEach(async () => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  await settleRemesh();
  leaveRoom();
  mesher.restore();
});

describe('joiner wall PropertySetCard top-attachment display (#14903)', () => {
  it('renders the same top-storey and lower-storey attachment cards for a joiner as for the owner', async () => {
    const drawAndRender = async (owner: boolean, storeyGuid: string): Promise<string> => {
      leaveRoom();
      const room = await joinRoom(TWO_STOREY_FILE, { owner });
      const s = useViewerStore.getState();
      s.setAuthoringDefaults({ wallTop: 'storeyAbove' });
      const storeyId = room.id(storeyGuid);
      const top = resolveWallTop(useViewerStore.getState(), room.modelId, storeyId, 0);
      const added = useViewerStore.getState().addWall(room.modelId, storeyId, {
        Name: 'PanelWall', Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: top.Height,
      });
      assert.ok('expressId' in added, 'error' in added ? String(added.error) : '');
      if (top.attachTo) recordWallTop(useViewerStore.getState(), room.modelId, added.expressId, top.attachTo);
      await settleRemesh();
      return renderAttachmentCard(room.modelId, added.expressId);
    };

    // Top storey (default NextStoreyAbove): joiner renders the exact same card text as owner without throwing.
    const ownerTopText = await drawAndRender(true, UPPER);
    const joinerTopText = await drawAndRender(false, UPPER);
    assert.match(ownerTopText, /Next storey above \(none yet\).*3\.00 m fixed/);
    assert.equal(joinerTopText, ownerTopText, 'joiner top-storey PropertySetCard matches owner');

    // Lower storey (attached to Upper): joiner renders the exact same card text as owner.
    const ownerLowerText = await drawAndRender(true, GROUND);
    const joinerLowerText = await drawAndRender(false, GROUND);
    assert.match(ownerLowerText, /Upper \(\+3\.00 m\)/);
    assert.equal(joinerLowerText, ownerLowerText, 'joiner lower-storey PropertySetCard matches owner');
  });
});
