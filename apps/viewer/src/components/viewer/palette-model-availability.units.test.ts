/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Command-palette availability for copy, paste and array names the unit refusal
 * when a model's declared length unit cannot be read or a shared model's units
 * are unknown, in all five viewer languages (#14777).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { declareProjectUnits, type ResolvedUnit } from '@ifc-lite/parser';
import { registerLocale, resolve, resolveEnglish, setLocale } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { clearCopyClipboard, writeCopyClipboard } from '@/lib/commands/modeling/copy-clipboard-store';
import { paletteAvailability } from './palette-availability.js';
import { paletteModelBlock } from './palette-model-availability.js';
import { surfaceCommand } from './surface-command-registry.js';

const step = (lengthUnit: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('copy-units.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000000',$,'P',$,$,$,$,(#22),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=${lengthUnit};
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#13=IFCSITE('0Site00000000000000000',$,'S',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);
#14=IFCRELAGGREGATES('0AggSite00000000000000',$,$,$,#1,(#13));
#15=IFCLOCALPLACEMENT(#12,#11);
#16=IFCBUILDING('0Building0000000000000',$,'B',$,$,#15,$,$,.ELEMENT.,$,$,$);
#17=IFCRELAGGREGATES('0AggBldg00000000000000',$,$,$,#13,(#16));
#18=IFCLOCALPLACEMENT(#15,#11);
#19=IFCBUILDINGSTOREY('0Storey000000000000000',$,'L1',$,$,#18,$,$,.ELEMENT.,0.);
#20=IFCRELAGGREGATES('0AggStry00000000000000',$,$,$,#16,(#19));
#22=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#25=IFCLOCALPLACEMENT(#18,#11);
#30=IFCWALL('0Wall10000000000000000',$,'W1',$,$,#25,$,$,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCont00000000000000',$,$,$,(#30),#19);
#40=IFCSPACE('0Space1000000000000000',$,'R1',$,$,#25,$,$,.ELEMENT.,.INTERNAL.,$);
#41=IFCRELAGGREGATES('0AggSpc000000000000000',$,$,$,#19,(#40));
ENDSEC;
END-ISO-10303-21;`;

const METRE_UNIT = 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)';
const UNREADABLE_UNIT = "IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'span')";
const WALL_ID = 30;
const SPACE_ID = 40;
const COPY_COMMANDS = ['model:copy', 'tool:array', 'model:paste', 'model:paste-in-place'] as const;
const LOCALES = ['de', 'fr', 'it', 'ru'] as const;

const initial = useViewerStore.getState();

before(async () => {
  for (const tag of LOCALES) registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
});

afterEach(() => {
  clearCopyClipboard();
  setLocale('en');
  useViewerStore.setState(initial, true);
});

async function openModelWorkspace(lengthUnit: string, selectedId = WALL_ID, stated?: Parameters<typeof declareProjectUnits>[1]) {
  const store = await parseStep(step(lengthUnit));
  if (stated !== undefined) declareProjectUnits(store.entityIndex, stated);
  seedModel('m1', 0, store, selectedId);
  assert.equal(useViewerStore.getState().enterModelWorkspace({ modelId: 'm1' }), true, 'Model workspace should open');
  writeCopyClipboard({ modelId: 'm1', ids: [selectedId], base: [0, 0, 0] });
  return useViewerStore.getState();
}

it('#14777 command palette names an unreadable length unit for copy, array and paste', async () => {
  const state = await openModelWorkspace(UNREADABLE_UNIT);
  for (const id of COPY_COMMANDS) {
    assert.equal(paletteModelBlock(id, state), 'commandPalette.availability.copyUnreadableLengthUnit', id);
    assert.deepEqual(
      paletteAvailability(surfaceCommand(id, 'palette'), { surface: 'palette' }, state),
      { status: 'disabled', reasonKey: 'commandPalette.availability.copyUnreadableLengthUnit' },
      `paletteAvailability(${id})`,
    );
  }
});

it('#14777 command palette names unknown shared-model units for copy, array and paste', async () => {
  const state = await openModelWorkspace(METRE_UNIT, WALL_ID, new Map());
  for (const id of COPY_COMMANDS) {
    assert.equal(paletteModelBlock(id, state), 'commandPalette.availability.copyUnknownSharedUnits', id);
    assert.deepEqual(
      paletteAvailability(surfaceCommand(id, 'palette'), { surface: 'palette' }, state),
      { status: 'disabled', reasonKey: 'commandPalette.availability.copyUnknownSharedUnits' },
      `paletteAvailability(${id})`,
    );
  }
});

it('#14777 shared model with known area unit but unreadable length unit reports the unreadable length unit', async () => {
  const state = await openModelWorkspace(
    METRE_UNIT,
    WALL_ID,
    new Map<string, ResolvedUnit | null>([['AREAUNIT', { symbol: 'm²', siScale: 1 }], ['LENGTHUNIT', null]]),
  );
  assert.equal(paletteModelBlock('model:copy', state), 'commandPalette.availability.copyUnreadableLengthUnit');
  assert.equal(paletteModelBlock('tool:array', state), 'commandPalette.availability.copyUnreadableLengthUnit');
});

it('#14777 models with a readable length unit keep normal availability, copyTarget and stale paste refusals', async () => {
  const wallState = await openModelWorkspace(METRE_UNIT, WALL_ID);
  assert.equal(paletteModelBlock('model:copy', wallState), null);
  assert.equal(paletteModelBlock('tool:array', wallState), null);
  assert.equal(paletteModelBlock('model:paste', wallState), null);

  writeCopyClipboard({ modelId: 'm1', ids: [999_999], base: [0, 0, 0] });
  assert.equal(paletteModelBlock('model:paste', wallState), 'copyArray.paste.stale');

  const spaceState = await openModelWorkspace(METRE_UNIT, SPACE_ID);
  assert.equal(paletteModelBlock('model:copy', spaceState), 'commandPalette.availability.copyTarget');
  assert.equal(paletteModelBlock('tool:array', spaceState), 'commandPalette.availability.copyTarget');
});

it('#14777 both palette unit refusal keys resolve in all five viewer languages', () => {
  const expected = {
    'commandPalette.availability.copyUnreadableLengthUnit': {
      en: "This model's length unit cannot be read, so elements cannot be copied.",
      de: 'Die Längeneinheit dieses Modells kann nicht gelesen werden, daher können keine Bauteile kopiert werden.',
      fr: 'L’unité de longueur de ce modèle ne peut pas être lue ; les éléments ne peuvent donc pas être copiés.',
      it: 'L’unità di lunghezza di questo modello non può essere letta, quindi gli elementi non possono essere copiati.',
      ru: 'Не удаётся прочитать единицу длины этой модели, поэтому элементы нельзя скопировать.',
    },
    'commandPalette.availability.copyUnknownSharedUnits': {
      en: "This shared model's units are not known, so elements cannot be copied.",
      de: 'Die Einheiten dieses geteilten Modells sind nicht bekannt, daher können keine Bauteile kopiert werden.',
      fr: 'Les unités de ce modèle partagé ne sont pas connues ; les éléments ne peuvent donc pas être copiés.',
      it: 'Le unità di questo modello condiviso non sono note, quindi gli elementi non possono essere copiati.',
      ru: 'Единицы измерения этой общей модели неизвестны, поэтому элементы нельзя скопировать.',
    },
  } as const;

  for (const [key, byLocale] of Object.entries(expected) as Array<[keyof typeof expected, Record<'en' | (typeof LOCALES)[number], string>]>) {
    assert.equal(resolveEnglish(key), byLocale.en);
    setLocale('en');
    assert.equal(resolve(key), byLocale.en);
    for (const tag of LOCALES) {
      setLocale(tag);
      const text = resolve(key);
      assert.equal(text, byLocale[tag], `${key} in ${tag}`);
      assert.notEqual(text, byLocale.en, `${key} in ${tag} must not stay English`);
    }
  }
});
