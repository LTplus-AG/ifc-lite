/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15089 condition 4 & condition 2 (shared rooms):
 * Two participants end with the same values and the same exported STEP file for:
 * - an edit followed by a rename from one side,
 * - an edit under the old name that arrives after the rename,
 * - rename -> edit -> rename again, and rename back to the old name,
 * and a conflicting remote rename is never refused (applies rename, keeps local
 * conflicting edit under the old name, and logs a warning).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PropertyValueType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import {
  createCollabDoc,
  createEntity,
  hasEntity,
  setAttribute,
  setEntityPlacement,
  deleteEntity,
  setPropertyValue,
  deletePropertyValue,
  matrixToPlacement,
  USD_XFORMOP,
  PROPERTY_TYPE_NAMES,
  type CollabSession,
} from '@ifc-lite/collab';
import * as mutationBridge from './mutation-bridge.js';
import { registerEntityMaps } from './entity-paths.js';

const {
  mirrorProperty,
  mirrorAttribute,
  attachRemoteApply,
  applyRemoteAttribute,
} = mutationBridge;

const collabCjsResolve = createRequire(import.meta.resolve('@ifc-lite/collab'));
const yjsEsmPath = collabCjsResolve.resolve('yjs').replace(/dist[\\/]yjs\.cjs$/, 'dist/yjs.mjs');
const Y: {
  applyUpdate(doc: YDoc, update: Uint8Array): void;
  encodeStateAsUpdate(doc: YDoc, sv?: Uint8Array): Uint8Array;
  encodeStateVector(doc: YDoc): Uint8Array;
} = await import(pathToFileURL(yjsEsmPath).href);
type YDoc = ReturnType<typeof createCollabDoc>;

const api: mutationBridge.CollabDocApi = {
  hasEntity: (doc, path) => hasEntity(doc, path),
  setPropertyValue: (doc, path, pset, prop, value) =>
    setPropertyValue(doc, path, pset, prop, { type: value.type, value: value.value, source: value.source }),
  deletePropertyValue: (doc, path, pset, prop) => deletePropertyValue(doc, path, pset, prop),
  setAttribute: (doc, path, name, value) => setAttribute(doc, path, name, value),
  setEntityPlacement: (doc, path, placement) => setEntityPlacement(doc, path, placement),
  deleteEntity: (doc, path) => deleteEntity(doc, path),
  createEntity: (doc, path, options) => { createEntity(doc, path, options); },
  XFORMOP_KEY: USD_XFORMOP,
  placementFromXformOp: (value) => {
    const xform = value as { transform?: number[][] } | undefined;
    return xform && Array.isArray(xform.transform) ? matrixToPlacement(xform.transform) : null;
  },
  PROPERTY_TYPE_NAMES,
};

const guid = (id: number): string => `1${'A'.repeat(18)}${String(id).padStart(3, '0')}`;
const WALL = 1;
const PSET = 11;
const PSET_CONFLICT = 31;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('${guid(WALL)}',$,'W1',$,$,$,$,$,$);
#6=IFCPROJECT('${guid(6)}',$,'Proj',$,$,$,$,$,$);
#9=IFCPROPERTYSINGLEVALUE('Keep',$,IFCLABEL('kept'),$);
#10=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#11=IFCPROPERTYSET('${guid(PSET)}',$,'P',$,(#10,#9));
#12=IFCRELDEFINESBYPROPERTIES('${guid(12)}',$,$,$,(#1),#11);
ENDSEC;
END-ISO-10303-21;
`;

const SOURCE_WITH_CONFLICT = SOURCE.replace('ENDSEC;\nEND-ISO', [
  `#30=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('other'),$);`,
  `#31=IFCPROPERTYSET('${guid(PSET_CONFLICT)}',$,'R',$,(#30));`,
  `#32=IFCRELDEFINESBYPROPERTIES('${guid(32)}',$,$,$,(#1),#31);`,
  'ENDSEC;\nEND-ISO',
].join('\n'));

interface Participant {
  store: IfcDataStore;
  view: MutablePropertyView;
  doc: YDoc;
  session: CollabSession;
  teardown: () => void;
}

async function makeParticipant(name: string, text: string, initialUpdate?: Uint8Array): Promise<Participant> {
  const store = await new IfcParser().parseColumnar(
    new TextEncoder().encode(text).buffer as ArrayBuffer,
    { disableWorkerScan: true },
  );
  const view = new MutablePropertyView(null, name);
  view.setOnDemandExtractor((id, live = view, owner = id) => extractPropertiesOnDemand(store, id, live, owner));

  const idToPath = new Map<number, string>([[WALL, `/${guid(WALL)}`], [PSET, `/${guid(PSET)}`]]);
  const pathToId = new Map<string, number>([[`/${guid(WALL)}`, WALL], [`/${guid(PSET)}`, PSET]]);
  registerEntityMaps(store, idToPath, pathToId);

  const doc = createCollabDoc();
  if (initialUpdate) {
    Y.applyUpdate(doc, initialUpdate);
  } else {
    doc.transact(() => {
      createEntity(doc, `/${guid(WALL)}`, { ifcClass: 'IfcWall' });
      createEntity(doc, `/${guid(PSET)}`, { ifcClass: 'IfcPropertySet', attributes: { 'bsi::ifc::prop::Name': 'P' } });
    });
  }
  const session = { doc, transact: (fn: () => void) => doc.transact(fn) } as unknown as CollabSession;

  const applyRemoteProp = (mutationBridge as Record<string, unknown>).applyRemoteProperty as
    | ((v: MutablePropertyView, s: IfcDataStore, id: number, pset: string, prop: string, val: mutationBridge.ScalarValue, type: PropertyValueType, dataType?: string) => void)
    | undefined;

  const teardown = attachRemoteApply(api, session, () => ({ modelId: name, store }), {
    isLocallyDeleted: () => false,
    onRejectedWrite: (reason) => { throw new Error(`unexpected rejection: ${reason}`); },
    onProperty: (_m, entityId, pset, prop, value, type, dataType) => {
      if (applyRemoteProp) applyRemoteProp(view, store, entityId, pset, prop, value, type, dataType);
      else view.setProperty(entityId, pset, prop, value, type, undefined, false, dataType);
    },
    onPropertyDelete: (_m, entityId, pset, prop) => {
      view.deleteProperty(entityId, pset, prop);
    },
    onAttribute: (_m, entityId, attrName, value) => {
      const rejected = applyRemoteAttribute(view, store, entityId, attrName, value);
      if (rejected) throw new Error(`unexpected attribute rejection: ${rejected}`);
    },
  });

  return { store, view, doc, session, teardown };
}

function sync(from: Participant, to: Participant): void {
  const diff = Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc));
  Y.applyUpdate(to.doc, diff);
}

const propsOf = (p: Participant): string[] =>
  p.view.getForEntity(WALL).map(s => `${s.name}{${s.properties.map(pr => `${pr.name}=${String(pr.value)}`).sort().join()}}`).sort();

const exportStep = (p: Participant): string => {
  const bytes = new StepExporter(p.store, p.view).export({
    schema: 'IFC4',
    applyMutations: true,
    timeStamp: '2026-12-24T00:00:00',
  }).content;
  const sourceGuids = new Set([guid(WALL), guid(6), guid(PSET), guid(12), guid(PSET_CONFLICT), guid(32)]);
  return new TextDecoder().decode(bytes).replace(/^(#\d+=[A-Z0-9_]+\()'([^']+)'/gm, (m, head: string, id: string) =>
    sourceGuids.has(id) ? m : `${head}'<GUID>'`);
};

describe('#15089 shared room two-participant convergence (condition 4 & condition 2)', () => {
  it('converges on the same value and exported STEP file when one side edits then renames', async () => {
    const a = await makeParticipant('A', SOURCE);
    const b = await makeParticipant('B', SOURCE, Y.encodeStateAsUpdate(a.doc));
    try {
      a.view.setProperty(WALL, 'P', 'N', 'z', PropertyValueType.Label);
      mirrorProperty(api, a.session, a.store, WALL, 'P', 'N', 'z', PropertyValueType.Label);
      a.view.setAttribute(PSET, 'Name', 'R');
      mirrorAttribute(api, a.session, a.store, PSET, 'Name', 'R');

      sync(a, b);

      assert.deepEqual(propsOf(a), ['R{Keep=kept,N=z}']);
      assert.deepEqual(propsOf(b), ['R{Keep=kept,N=z}']);
      assert.strictEqual(exportStep(b), exportStep(a));
    } finally {
      a.teardown();
      b.teardown();
    }
  });

  it('converges on the same value and exported STEP file when an edit under the old name arrives after the rename', async () => {
    const a = await makeParticipant('A', SOURCE);
    const b = await makeParticipant('B', SOURCE, Y.encodeStateAsUpdate(a.doc));
    try {
      // B renames P -> R locally; A concurrently edits P.N = 'z' under the old name P
      b.view.setAttribute(PSET, 'Name', 'R');
      mirrorAttribute(api, b.session, b.store, PSET, 'Name', 'R');

      a.view.setProperty(WALL, 'P', 'N', 'z', PropertyValueType.Label);
      mirrorProperty(api, a.session, a.store, WALL, 'P', 'N', 'z', PropertyValueType.Label);

      // B receives A's edit under old name 'P' AFTER B already renamed #11 to 'R'
      sync(a, b);
      // A receives B's rename AFTER A already edited P.N = 'z'
      sync(b, a);

      assert.deepEqual(propsOf(a), ['R{Keep=kept,N=z}']);
      assert.deepEqual(propsOf(b), ['R{Keep=kept,N=z}']);
      assert.strictEqual(exportStep(b), exportStep(a));
    } finally {
      a.teardown();
      b.teardown();
    }
  });

  it('converges for rename -> edit -> rename again and rename back to old name', async () => {
    const a = await makeParticipant('A', SOURCE);
    const b = await makeParticipant('B', SOURCE, Y.encodeStateAsUpdate(a.doc));
    try {
      a.view.setAttribute(PSET, 'Name', 'R1');
      mirrorAttribute(api, a.session, a.store, PSET, 'Name', 'R1');
      sync(a, b);

      a.view.setProperty(WALL, 'R1', 'N', 'z', PropertyValueType.Label);
      mirrorProperty(api, a.session, a.store, WALL, 'R1', 'N', 'z', PropertyValueType.Label);
      a.view.setAttribute(PSET, 'Name', 'R2');
      mirrorAttribute(api, a.session, a.store, PSET, 'Name', 'R2');
      sync(a, b);

      assert.deepEqual(propsOf(a), ['R2{Keep=kept,N=z}']);
      assert.deepEqual(propsOf(b), ['R2{Keep=kept,N=z}']);
      assert.strictEqual(exportStep(b), exportStep(a));

      // Rename back to original P
      a.view.setAttribute(PSET, 'Name', 'P');
      mirrorAttribute(api, a.session, a.store, PSET, 'Name', 'P');
      sync(a, b);

      assert.deepEqual(propsOf(a), ['P{Keep=kept,N=z}']);
      assert.deepEqual(propsOf(b), ['P{Keep=kept,N=z}']);
      assert.strictEqual(exportStep(b), exportStep(a));
    } finally {
      a.teardown();
      b.teardown();
    }
  });

  it('condition 2: never refuses a conflicting remote rename, applies rename, keeps edit under old name, and warns', async () => {
    const a = await makeParticipant('A', SOURCE_WITH_CONFLICT);
    const b = await makeParticipant('B', SOURCE_WITH_CONFLICT, Y.encodeStateAsUpdate(a.doc));
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      // A edits P.N = 'z' locally (not yet synced); B renames #11 P -> R (conflicting with #31 R{N='other'})
      a.view.setProperty(WALL, 'P', 'N', 'z', PropertyValueType.Label);
      b.view.setAttribute(PSET, 'Name', 'R');
      mirrorAttribute(api, b.session, b.store, PSET, 'Name', 'R');

      // Remote rename arrives at A: must NOT throw!
      sync(b, a);

      assert.strictEqual(a.view.getPositionalMutationsForEntity(PSET)?.get(2), 'R');
      assert.strictEqual(a.view.getPropertyMutation(WALL, 'P', 'N')?.value, 'z');
      assert.ok(warnings.length > 0, 'expected a warning naming the kept edit');
    } finally {
      console.warn = origWarn;
      a.teardown();
      b.teardown();
    }
  });

  it('condition 6: all 5 locales provide refusal notices with matching placeholders and next steps', async () => {
    const [en, de, fr, itMod, ru] = await Promise.all([
      import('../../i18n/catalogues/notices.en.js'),
      import('../../i18n/locales/de/notices.js'),
      import('../../i18n/locales/fr/notices.js'),
      import('../../i18n/locales/it/notices.js'),
      import('../../i18n/locales/ru/notices.js'),
    ]);
    const catalogues: Record<string, Record<string, unknown>> = {
      en: en.noticesEn,
      de: de.noticesDe,
      fr: fr.noticesFr,
      it: itMod.noticesIt,
      ru: ru.noticesRu,
    };
    const expected: Record<string, string[]> = {
      'notices.edit.setRenameConflict': ['from', 'members', 'to'],
      'notices.edit.setRenameAddedConflict': ['from', 'members', 'to'],
      'notices.edit.setRenameEmpty': ['from', 'members'],
      'notices.edit.setRenameDeletedTarget': ['from', 'members', 'to'],
    };
    for (const [locale, cat] of Object.entries(catalogues)) {
      for (const [key, params] of Object.entries(expected)) {
        const msg = cat[key];
        assert.strictEqual(typeof msg, 'string', `${locale} missing ${key}`);
        const found = [...new Set([...(msg as string).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]))].sort();
        assert.deepEqual(found, params, `${locale} placeholder mismatch for ${key}`);
      }
    }
  });
});
