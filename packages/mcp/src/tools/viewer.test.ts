/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { viewerTools } from './viewer.js';
import {
  DEFAULT_CONFIG,
  InMemoryModelRegistry,
  NOOP_PROGRESS,
  SILENT_LOGGER,
  type LoadedModel,
  type ToolContext,
} from '../context.js';
import { FULL_ACCESS } from '../auth/scope.js';
import { loadIfcModel, loadIfcModelFromBytes } from '../loader.js';
import { ViewerManager, type SelectionEvent, type SelectionListener, type ViewerState } from '../viewer-manager.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0$aXM2u710w8JJXA1sQ$4',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCBUILDINGSTOREY('0$aXM2u710w8JJXA1sQ$1',$,'L01',$,$,#40,$,$,.ELEMENT.,0.);
#42= IFCBUILDING('0$aXM2u710w8JJXA1sQ$2',$,'B',$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCRELAGGREGATES('0$aXM2u710w8JJXA1sQ$3',$,$,$,#1,(#42));
#44= IFCRELAGGREGATES('0$aXM2u710w8JJXA1sQ$6',$,$,$,#42,(#41));
#45= IFCRELCONTAINEDINSPATIALSTRUCTURE('0$aXM2u710w8JJXA1sQ$7',$,$,$,(#72,#73),#41);
#72= IFCWALL('0$aXM2u710w8JJXA1sQ$5',$,'Wall A','Exterior wall','BasicWall',#40,$,'tagA',$);
#73= IFCWALL('0$aXM2u710w8JJXA1sQ$8',$,'Wall B',$,$,#40,$,'tagB',$);
#81= IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI90'),$);
#80= IFCPROPERTYSET('0$aXM2u710w8JJXA1sQ$9',$,'Pset_WallCommon',$,(#81));
#82= IFCRELDEFINESBYPROPERTIES('0$aXM2u710w8JJXA1sQ$A',$,$,$,(#72),#80);
ENDSEC;
END-ISO-10303-21;
`;

class StubViewerManager extends ViewerManager {
  openFlag = true;
  currentModelId: string | null = 'm';
  selection: SelectionEvent[] = [];
  commands: Array<{ action: string; payload: Record<string, unknown> }> = [];
  private selectionListeners = new Set<SelectionListener>();

  override isOpen(): boolean {
    return this.openFlag;
  }

  override state(): ViewerState | null {
    if (!this.openFlag) return null;
    return {
      port: 4123,
      url: 'http://127.0.0.1:4123/',
      modelId: this.currentModelId,
      startedAt: 1,
      clientCount: 1,
      selection: [...this.selection],
    };
  }

  override onSelection(listener: SelectionListener): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  emitSelection(next: SelectionEvent[], model: LoadedModel | null): void {
    this.selection = next;
    for (const listener of this.selectionListeners) listener(next, model);
  }

  override sendCommand(action: string, payload: Record<string, unknown> = {}): Promise<void> {
    this.commands.push({ action, payload });
    return Promise.resolve();
  }
}

function getTool(name: string) {
  const found = viewerTools.find((t) => t.name === name);
  if (!found) throw new Error(`Missing tool: ${name}`);
  return found;
}

describe('viewerTools', () => {
  let model: LoadedModel;

  beforeAll(async () => {
    model = await loadIfcModelFromBytes(new TextEncoder().encode(MODEL), 'model.ifc', 'm');
  });

  function makeCtx(viewer?: ViewerManager): { ctx: ToolContext; registry: InMemoryModelRegistry } {
    const registry = new InMemoryModelRegistry();
    registry.add(model);
    return {
      registry,
      ctx: {
        registry,
        scope: FULL_ACCESS,
        progress: NOOP_PROGRESS,
        log: SILENT_LOGGER,
        signal: new AbortController().signal,
        config: DEFAULT_CONFIG,
        viewer,
      },
    };
  }

  it('registers all 17 viewer tools in stable order', () => {
    expect(viewerTools.map((t) => t.name)).toEqual([
      'viewer_open', 'viewer_close', 'viewer_status', 'viewer_colorize',
      'viewer_isolate', 'viewer_hide', 'viewer_show', 'viewer_reset',
      'viewer_fly_to', 'viewer_set_section', 'viewer_clear_section',
      'viewer_color_by_storey', 'viewer_color_by_property',
      'viewer_get_selection', 'viewer_describe_selection',
      'viewer_wait_for_selection', 'viewer_ask',
    ]);
  });

  it('returns empty and enriched EXPRESS selection payloads from selection tools', async () => {
    const viewer = new StubViewerManager((id) => (id === model.id ? model : null));
    const { ctx } = makeCtx(viewer);

    const empty = await getTool('viewer_get_selection').handler({}, ctx);
    expect(empty.content[0]).toEqual({ type: 'text', text: 'No selection in viewer.' });
    expect(empty.structuredContent).toEqual({
      selection: [],
      modelId: 'm',
      includes: ['attributes', 'classifications', 'materials'],
    });

    viewer.selection = [{ expressId: 72, ifcType: 'IfcWall', globalId: '0$aXM2u710w8JJXA1sQ$5' }];
    const minimal = await getTool('viewer_get_selection').handler({ include: [] }, ctx);
    const minimalSelection = minimal.structuredContent?.selection as Array<Record<string, unknown>> | undefined;
    const minimalPick = minimalSelection?.[0];
    expect(minimalPick?.entity).toEqual({
      IfcType: 'IfcWall',
      GlobalId: '0$aXM2u710w8JJXA1sQ$5',
      Name: 'Wall A',
      Description: 'Exterior wall',
      ObjectType: 'BasicWall',
    });
    expect(minimalPick?.attributes).toBeUndefined();
    expect((minimal.content[0] as { text: string }).text).toContain("• IfcWall #72 'Wall A' GlobalId=0$aXM2u710w8JJXA1sQ$5");

    const full = await getTool('viewer_describe_selection').handler({}, ctx);
    const fullSelection = full.structuredContent?.selection as Array<{ properties?: Array<{ name: string }> }> | undefined;
    expect(fullSelection?.[0]?.properties?.some((p) => p.name === 'Pset_WallCommon')).toBe(true);

    viewer.selection = [];
    const waitedPromise = getTool('viewer_wait_for_selection').handler({ timeout_ms: 1000, include: ['properties'] }, ctx);
    viewer.emitSelection([{ expressId: 72, ifcType: 'IfcWall', globalId: '0$aXM2u710w8JJXA1sQ$5' }], model);
    const waited = await waitedPromise;
    const waitedSelection = waited.structuredContent?.selection as Array<{ entity: { Name?: string } }> | undefined;
    expect(waitedSelection?.[0]?.entity.Name).toBe('Wall A');
  });

  it('parses colors in viewer_colorize and sends section and property coloring commands', async () => {
    const viewer = new StubViewerManager((id) => (id === model.id ? model : null));
    const { ctx } = makeCtx(viewer);
    const colorSpy = vi.spyOn(model.bim.viewer, 'colorizeRgba');
    const resetSpy = vi.spyOn(model.bim.viewer, 'resetColors');

    const hexRes = await getTool('viewer_colorize').handler({ express_id: 72, color: '#336699', reset_others: true }, ctx);
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(hexRes.structuredContent).toEqual({
      count: 1,
      color: [0x33 / 255, 0x66 / 255, 0x99 / 255, 1],
    });
    expect(colorSpy).toHaveBeenLastCalledWith(
      [{ modelId: 'm', expressId: 72 }],
      [0x33 / 255, 0x66 / 255, 0x99 / 255, 1],
    );

    const shortHex = await getTool('viewer_colorize').handler({ express_id: 72, color: '#f80' }, ctx);
    expect(shortHex.structuredContent?.color).toEqual([1, 0x88 / 255, 0, 1]);

    const namedRes = await getTool('viewer_colorize').handler({ express_id: 72, color: 'red' }, ctx);
    expect(namedRes.structuredContent?.color).toEqual([1, 0.2, 0.2, 1]);

    const rgbaRes = await getTool('viewer_colorize').handler({ express_id: 72, color: [0.1, 0.2, 0.3, 0.5] }, ctx);
    expect(rgbaRes.structuredContent?.color).toEqual([0.1, 0.2, 0.3, 0.5]);

    expect(() => getTool('viewer_colorize').handler({ express_id: 72, color: 'not-a-color' }, ctx)).toThrow(
      'color must be',
    );

    const sec = await getTool('viewer_set_section').handler({ axis: 'z', position: 3.5 }, ctx);
    expect(sec.content[0]).toEqual({ type: 'text', text: 'Section z = 3.50.' });
    await getTool('viewer_clear_section').handler({}, ctx);
    await getTool('viewer_color_by_storey').handler({}, ctx);
    expect(viewer.commands).toEqual([
      { action: 'section', payload: { section: { axis: 'z', position: 3.5, flipped: false, enabled: true } } },
      { action: 'clearSection', payload: {} },
      { action: 'colorByStorey', payload: {} },
    ]);

    const byProp = await getTool('viewer_color_by_property').handler({
      type: 'IfcWall',
      pset: 'Pset_WallCommon',
      property: 'FireRating',
      missing_color: '#112233',
    }, ctx);
    expect(byProp.structuredContent).toEqual({
      legend: [
        { value: 'REI90', count: 1, color: [0.2, 0.4, 1, 1] },
        { value: '__missing__', count: 1, color: [0x11 / 255, 0x22 / 255, 0x33 / 255, 1] },
      ],
    });
  });

  it('surfaces omitted surface texture warnings in viewer_open and viewer_status for textured models only', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-viewer-textures-'));
    const texturedIfc = MODEL.replace(
      'ENDSEC;\nEND-ISO-10303-21;',
      [
        "#25= IFCPIXELTEXTURE(.T.,.T.,'MODULATE',$,$,1,1,3,(\"0FF0000\"));",
        '#26= IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));',
        '#27= IFCINDEXEDTRIANGLETEXTUREMAP((#25),#24,#26,((1,2,3)));',
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    );
    const registry = new InMemoryModelRegistry();
    const viewer = new ViewerManager((id) => (id ? registry.get(id) : null));
    const ctx: ToolContext = {
      registry,
      scope: FULL_ACCESS,
      progress: NOOP_PROGRESS,
      log: SILENT_LOGGER,
      signal: new AbortController().signal,
      config: DEFAULT_CONFIG,
      viewer,
    };

    try {
      const texturedPath = join(dir, 'textured.ifc');
      const plainPath = join(dir, 'plain.ifc');
      await writeFile(texturedPath, texturedIfc);
      await writeFile(plainPath, MODEL);

      registry.add(await loadIfcModel(texturedPath, { modelId: 'textured' }));
      registry.add(await loadIfcModel(plainPath, { modelId: 'plain' }));

      const openedTextured = await getTool('viewer_open').handler({ model_id: 'textured' }, ctx);
      const openText = (openedTextured.content[0] as { text: string }).text;
      expect(openText).toMatch(/Warning:.*omits surface textures/i);
      const omitted = openedTextured.structuredContent?.omittedSurfaceTextures as
        | { surfaceTextures: number; textureMaps: number; warning: string }
        | undefined;
      expect(omitted).toEqual({
        surfaceTextures: 1,
        textureMaps: 1,
        warning: expect.stringMatching(/omits surface textures/i),
      });
      expect(openedTextured.structuredContent?.warnings).toEqual([omitted?.warning]);

      const texturedStatus = await getTool('viewer_status').handler({}, ctx);
      expect((texturedStatus.content[0] as { text: string }).text).toMatch(/Warning:.*omits surface textures/i);
      expect(texturedStatus.structuredContent?.omittedSurfaceTextures).toEqual(omitted);
      expect(texturedStatus.structuredContent?.warnings).toEqual([omitted?.warning]);

      await getTool('viewer_close').handler({}, ctx);

      const openedPlain = await getTool('viewer_open').handler({ model_id: 'plain' }, ctx);
      const plainText = (openedPlain.content[0] as { text: string }).text;
      expect(plainText).not.toMatch(/Warning:|surface texture/i);
      expect(openedPlain.structuredContent?.omittedSurfaceTextures).toBeUndefined();
      expect(openedPlain.structuredContent?.warnings).toBeUndefined();

      const plainStatus = await getTool('viewer_status').handler({}, ctx);
      expect((plainStatus.content[0] as { text: string }).text).not.toMatch(/Warning:|surface texture/i);
      expect(plainStatus.structuredContent?.omittedSurfaceTextures).toBeUndefined();
      expect(plainStatus.structuredContent?.warnings).toBeUndefined();
    } finally {
      viewer.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
