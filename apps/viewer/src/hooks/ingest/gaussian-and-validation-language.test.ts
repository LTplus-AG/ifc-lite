/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for Part of #14777:
 * - glTF Gaussian splat (`KHR_gaussian_splatting`) refusals and row validation errors
 * - Gaussian decode/session/stream/rebase/ingest/placement failures crossing worker boundaries
 * - IDS BCF viewpoint capture errors and edited-model information check errors
 *
 * Uses only entry points already present on `main` so revert-oracle runs load cleanly.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerLocale, setLocale } from '@/i18n/registry';
import { shownPhase, type LoadProgress } from '@/lib/file-opening-text';
import { refusalFrom, shownRefusal } from '@/lib/refusal';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { inspectGaussianAdmission } from './gaussianAdmission';
import { gaussianCaptureFrame } from './gaussianCaptureFrame';
import { gaussianDecodedChannels, validateGaussianDecoded } from './gaussianDecoded';
import { createGaussianDecodeSession } from './gaussianDecodeSession';
import { mergeGaussianSummaries } from './gaussianDecodeStream';
import { gaussianFailureReply, gaussianReplyError } from './gaussianFailure';
import { KHR_GAUSSIAN_SPLATTING, probeGltfSplat, readGltfSplatRows, type GltfSplatLayout } from './gaussianGltf';
import { uploadGaussianCapture } from './gaussianIngest';
import { loadGaussianCapture } from './gaussianLoad';
import { accumulateGaussianBounds, gaussianPositionLayout } from './gaussianPositionRebase';
import { captureFailureText, captureLoadFailure } from './gaussianRefusals';
import { completeIdsBcfViewpoints } from '../ids/idsBcfViewpoints';
import { rerunReceiptValidation } from '@/lib/actions/validation-rerun';
import type { ModelChangeReceipt } from '@/lib/actions/model-change-commit';
import { runInformationCheck } from '@/lib/validation/run-information-check';
import type { Renderer } from '@ifc-lite/renderer';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store';
import type { BCFProject, IDSReportInput } from '@ifc-lite/bcf';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { EvaluatorModel, RuleSetFile } from '@ifc-lite/rules';
import type { MutablePropertyView } from '@ifc-lite/mutations';

async function withLocale<T>(locale: 'de' | 'fr' | 'it' | 'ru', run: () => Promise<T> | T): Promise<T> {
  const loaders = {
    de: () => import('@/i18n/locales/de'),
    fr: () => import('@/i18n/locales/fr'),
    it: () => import('@/i18n/locales/it'),
    ru: () => import('@/i18n/locales/ru'),
  };
  const catalogue = (await loaders[locale]()).default;
  registerLocale(locale, catalogue);
  setLocale(locale);
  try { return await run(); }
  finally { setLocale('en'); }
}

/** Build a minimal binary glTF (GLB) carrying a `KHR_gaussian_splatting` primitive. */
function makeGltfSplatBlob(jsonObj: Record<string, unknown>, binBytes = new Uint8Array(0), overrideDeclaredLength?: number): File {
  const rawJson = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunkLen = rawJson.length + jsonPad;
  const binPad = binBytes.length ? (4 - (binBytes.length % 4)) % 4 : 0;
  const binChunkLen = binBytes.length + binPad;
  const total = 12 + 8 + jsonChunkLen + (binChunkLen ? 8 + binChunkLen : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, overrideDeclaredLength ?? total, true);
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(rawJson, 20);
  out.fill(0x20, 20 + rawJson.length, 20 + jsonChunkLen);
  if (binChunkLen) {
    const at = 20 + jsonChunkLen;
    view.setUint32(at, binChunkLen, true);
    view.setUint32(at + 4, 0x004e4942, true); // BIN
    out.set(binBytes, at + 8);
  }
  return new File([out], 'capture.glb', { type: 'model/gltf-binary' });
}

describe('#14777 Gaussian glTF splat refusals and row errors in non-English locales', () => {
  it('translates glTF admission refusals (including node and non-string value types) while keeping English reason verbatim', async () => {
    const spzFile = makeGltfSplatBlob({
      asset: { version: '2.0' },
      extensionsRequired: [KHR_GAUSSIAN_SPLATTING, 'KHR_gaussian_splatting_compression_spz_2'],
      meshes: [{ primitives: [{ mode: 0, extensions: { [KHR_GAUSSIAN_SPLATTING]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } } }] }],
    });
    const probe = await probeGltfSplat(spzFile);
    assert.equal(probe.kind, 'invalid');
    assert.equal(probe.reason, 'glTF Gaussian splats: SPZ compression (KHR_gaussian_splatting_compression_spz_2) is not supported.');

    const admission = await inspectGaussianAdmission(spzFile, await spzFile.slice(0, 4096).arrayBuffer());
    assert.equal(admission.kind, 'invalid');
    const gltfAdmission = admission as typeof admission & { gltfCode?: string; params?: Readonly<Record<string, string | number>> };

    await withLocale('de', () => {
      const shown = captureFailureText(gltfAdmission.reason, gltfAdmission.code, gltfAdmission.gltfCode as never, gltfAdmission.params);
      assert.match(shown, /glTF-Gaussian-Splats: SPZ-Kompression \(KHR_gaussian_splatting_compression_spz_2\) wird nicht unterstützt\./);
      assert.doesNotMatch(shown, /is not supported/);
    });

    // Non-string extension entry exercises `gltf.valueOfType` translation in French.
    const badExtFile = makeGltfSplatBlob({
      asset: { version: '2.0' },
      extensionsRequired: [{}],
      meshes: [{ primitives: [{ mode: 0, extensions: { [KHR_GAUSSIAN_SPLATTING]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } } }] }],
    });
    const badExtAdmission = await inspectGaussianAdmission(badExtFile, await badExtFile.slice(0, 4096).arrayBuffer());
    assert.equal(badExtAdmission.kind, 'invalid');
    assert.match(badExtAdmission.reason, /a value of type object/);
    const typedBadExt = badExtAdmission as typeof badExtAdmission & { gltfCode?: string; params?: Readonly<Record<string, string | number>> };
    await withLocale('fr', () => {
      const shown = captureFailureText(typedBadExt.reason, typedBadExt.code, typedBadExt.gltfCode as never, typedBadExt.params);
      assert.match(shown, /une valeur de type object/);
      assert.doesNotMatch(shown, /a value of type/);
    });

    // Scene/node list refusal from gaussianGltfNodes.ts in Italian (5-digit byte count grouped).
    const headerBadFile = makeGltfSplatBlob({
      asset: { version: '2.0' },
      meshes: [{ primitives: [{ mode: 0, extensions: { [KHR_GAUSSIAN_SPLATTING]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } } }] }],
    }, new Uint8Array(0), 10_000);
    const hdrAdmission = await inspectGaussianAdmission(headerBadFile, await headerBadFile.slice(0, 4096).arrayBuffer());
    assert.equal(hdrAdmission.kind, 'invalid');
    assert.match(hdrAdmission.reason, /the GLB header declares 10000 bytes/);
    const typedHdr = hdrAdmission as typeof hdrAdmission & { gltfCode?: string; params?: Readonly<Record<string, string | number>> };
    await withLocale('it', () => {
      const shown = captureFailureText(typedHdr.reason, typedHdr.code, typedHdr.gltfCode as never, typedHdr.params);
      assert.match(shown, /Splat gaussiani glTF: l’intestazione GLB dichiara 10\.000 byte/);
      assert.doesNotMatch(shown, /declares 10000 bytes/);
    });
    await withLocale('fr', () => {
      const shown = captureFailureText(typedHdr.reason, typedHdr.code, typedHdr.gltfCode as never, typedHdr.params);
      assert.match(shown, /10\u202f000 octets/);
    });
    await withLocale('de', () => {
      const shown = captureFailureText(typedHdr.reason, typedHdr.code, typedHdr.gltfCode as never, typedHdr.params);
      assert.match(shown, /10\.000 Byte/);
    });
  });

  it('uses locale-grouped numbers and exact plural forms (including French/Italian many and Russian one/few/many)', async () => {
    const asGltf = (code: string, params: Readonly<Record<string, string | number>>) =>
      captureFailureText('fallback', undefined, code as never, params);

    await withLocale('fr', () => {
      assert.match(asGltf('multiplePrimitives', { count: 1_000_000 }), /1\u202f000\u202f000 de primitives de splats/);
      assert.match(asGltf('instanceCount', { count: 1_000_000 }), /1\u202f000\u202f000 de nœuds de la scène/);
      assert.match(asGltf('instanceCount', { count: 0 }), /0 nœud de la scène/);
      assert.match(asGltf('attributeCountMismatch', { semantic: 'COLOR', count: 1_000_000, expected: 12_345 }), /1\u202f000\u202f000 d’éléments, POSITION en contient 12\u202f345/);
      assert.match(asGltf('headerTooLarge', { declared: 1_000_000, size: 12_345 }), /1\u202f000\u202f000 d’octets.*12\u202f345/);
      assert.match(asGltf('headerBeforeJson', { declared: 1_000_000 }), /1\u202f000\u202f000 d’octets/);
    });

    await withLocale('it', () => {
      assert.match(asGltf('multiplePrimitives', { count: 1_000_000 }), /1\.000\.000 di primitive di splat/);
      assert.match(asGltf('instanceCount', { count: 1_000_000 }), /1\.000\.000 di nodi della scena/);
      assert.match(asGltf('attributeCountMismatch', { semantic: 'COLOR', count: 1_000_000, expected: 12_345 }), /1\.000\.000 di elementi, POSITION ne ha 12\.345/);
      assert.match(asGltf('headerTooLarge', { declared: 1_000_000, size: 12_345 }), /1\.000\.000 di byte.*12\.345/);
      assert.match(asGltf('headerBeforeJson', { declared: 1_000_000 }), /1\.000\.000 di byte/);
    });

    await withLocale('ru', () => {
      assert.match(asGltf('multiplePrimitives', { count: 2 }), /2 примитива сплатов/);
      assert.match(asGltf('multiplePrimitives', { count: 5 }), /5 примитивов сплатов/);
      assert.match(asGltf('multiplePrimitives', { count: 21 }), /21 примитив сплатов/);
      assert.match(asGltf('instanceCount', { count: 21 }), /21 узлом сцены/);
      assert.match(asGltf('instanceCount', { count: 2 }), /2 узлами сцены/);
      assert.match(asGltf('headerBeforeJson', { declared: 22 }), /22 байта/);
      assert.match(asGltf('headerTooLarge', { declared: 10_000, size: 256 }), /10\u00a0000 байт/);
    });

    await withLocale('de', () => {
      assert.match(asGltf('attributeCountMismatch', { semantic: 'ROTATION', count: 1, expected: 10_000 }), /1 Eintrag, POSITION enthält 10\.000/);
      assert.match(asGltf('invalidScale', { value: '-0.00001', row: 12_500 }), /Skalierung -0\.00001 in Zeile 12\.500/);
      // glTF enum constants (componentType 5125) are identifiers, never locale-grouped quantities.
      assert.match(asGltf('unsupportedComponentType', { semantic: 'POSITION', value: 5125 }), /Komponententyp 5125\./);
    });

    // Unknown/corrupted worker failure codes fall back to the original reason without throwing or leaking a key.
    assert.equal(captureFailureText('raw decoder reason', 'unknown_code' as never), 'raw decoder reason');
    assert.equal(captureFailureText('raw gltf reason', undefined, 'unknown_gltf' as never), 'raw gltf reason');
    assert.equal(gaussianReplyError({ ok: false, reason: 'raw worker reason', code: 'unknown_code' as never }).message, 'raw worker reason');
    assert.equal(gaussianReplyError({ ok: false, reason: 'raw gltf reply', gltfCode: 'unknown_gltf' as never }).message, 'raw gltf reply');
  });

  it('translates Gaussian capture decode and upload progress phases while keeping English phase for scripts', async () => {
    const seen: LoadProgress[] = [];
    const unsubscribe = useViewerStore.subscribe((next, prev) => {
      if (next.progress && next.progress !== prev.progress) seen.push(next.progress);
    });
    const decodedOne = () => validateGaussianDecoded(1, 0, [
      { name: 'x', data: [0] }, { name: 'y', data: [0] }, { name: 'z', data: [0] },
      { name: 'rot_0', data: [1] }, { name: 'rot_1', data: [0] }, { name: 'rot_2', data: [0] }, { name: 'rot_3', data: [0] },
      { name: 'scale_0', data: [0] }, { name: 'scale_1', data: [0] }, { name: 'scale_2', data: [0] },
      { name: 'opacity', data: [0] },
      { name: 'f_dc_0', data: [0] }, { name: 'f_dc_1', data: [0] }, { name: 'f_dc_2', data: [0] },
    ]);
    try {
      for (const [format, englishDecoding, expectedDe, expectedFr, expectedIt, expectedRu] of [
        ['splat', 'Decoding .splat capture', '.splat-Aufnahme wird decodiert', 'Décodage de la capture .splat', 'Decodifica dell’acquisizione .splat', 'Декодирование захвата .splat'],
        ['gaussian-ply', 'Decoding Gaussian PLY capture', 'Gaussian-PLY-Aufnahme wird decodiert', 'Décodage de la capture PLY gaussienne', 'Decodifica dell’acquisizione PLY gaussiana', 'Декодирование захвата Gaussian PLY'],
        ['gltf-splat', 'Decoding glTF Gaussian capture', 'glTF-Gaussian-Aufnahme wird decodiert', 'Décodage de la capture glTF gaussienne', 'Decodifica dell’acquisizione glTF gaussiana', 'Декодирование гауссова захвата glTF'],
      ] as const) {
        seen.length = 0;
        const controller = new AbortController();
        const stubRenderer = {
          getGaussianReadiness: () => ({ state: 'blocked', generation: 0, upstream: 'ready' }),
          gaussianSplats: {
            add: async () => { controller.abort(); throw new Error('stop'); },
          },
        } as unknown as Renderer;
        setGlobalRendererRef({ current: stubRenderer });

        const errors: string[] = [];
        const outcome = await loadGaussianCapture({
          file: new File([new Uint8Array(32)], 'capture.bin'),
          admission: { kind: 'capture', format, count: 1, shDegree: 0 },
          target: { kind: 'federated' },
          modelId: `gauss-phase-${format}`,
          signal: controller.signal,
          isCurrent: () => !controller.signal.aborted,
          begin: () => {},
          showLoadError: (message) => { errors.push(message); },
          settleLoadUi: () => {},
          finalize: async () => {},
          decode: async () => decodedOne(),
        });
        assert.equal(outcome, 'cancelled', errors.join('; '));

        const decoding = seen.find(p => p.phase === englishDecoding);
        const uploading = seen.find(p => p.phase === 'Uploading Gaussian capture');
        assert.ok(decoding, `expected ${englishDecoding}, saw ${JSON.stringify(seen)}`);
        assert.ok(uploading, `expected Uploading Gaussian capture, saw ${JSON.stringify(seen)}`);

        await withLocale('de', () => {
          assert.equal(shownPhase(decoding), expectedDe);
          assert.equal(shownPhase(uploading), 'Gaussian-Aufnahme wird hochgeladen');
        });
        await withLocale('fr', () => {
          assert.equal(shownPhase(decoding), expectedFr);
          assert.equal(shownPhase(uploading), 'Envoi de la capture gaussienne');
        });
        await withLocale('it', () => {
          assert.equal(shownPhase(decoding), expectedIt);
          assert.equal(shownPhase(uploading), 'Caricamento dell’acquisizione gaussiana');
        });
        await withLocale('ru', () => {
          assert.equal(shownPhase(decoding), expectedRu);
          assert.equal(shownPhase(uploading), 'Загрузка гауссова захвата');
        });
      }
    } finally {
      unsubscribe();
      setGlobalRendererRef(null);
      useViewerStore.getState().setProgress(null);
    }
  });

  it('translates glTF row decode errors (negative scale, out-of-range opacity) across the worker reply boundary', async () => {
    const rowBytes = new Float32Array([-1, 0, 0, 1, 0, 0, 0, 0.5]);
    const blob = new Blob([rowBytes.buffer]);
    const zeroAccessor = { stride: 0, componentType: 5126, normalized: false, size: 3 };
    const negScaleLayout: GltfSplatLayout = {
      count: 1,
      shDegree: 0,
      position: zeroAccessor,
      rotation: { stride: 0, componentType: 5126, normalized: false, size: 4 },
      scale: { offset: 0, stride: 12, componentType: 5126, normalized: false, size: 3 },
      opacity: { stride: 0, componentType: 5126, normalized: false, size: 1 },
      sh: [zeroAccessor],
      sourceTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    };
    let caught: unknown;
    try {
      await readGltfSplatRows(blob, negScaleLayout, 0, 1, (_name, len) => new Float32Array(len));
    } catch (err) { caught = err; }
    assert.ok(caught instanceof Error);
    assert.match(caught.message, /scale -1 at row 0 is negative or not finite/);

    const roundTripped = gaussianReplyError(gaussianFailureReply(caught));
    await withLocale('de', () => {
      const text = captureLoadFailure(roundTripped);
      assert.match(text, /Skalierung -1 in Zeile 0 ist negativ oder nicht endlich/);
      assert.doesNotMatch(text, /negative or not finite/);
    });
  });
});

describe('#14777 Gaussian decode, session, rebase, ingest and placement failures in non-English locales', () => {
  it('translates worker-boundary decode/session/rebase/ingest/placement errors in German and Russian', async () => {
    const captureError = (fn: () => unknown): Error => {
      try { fn(); } catch (err) { return err as Error; }
      assert.fail('expected function to throw');
    };

    const dimErr = captureError(() => gaussianDecodedChannels(0, 0));
    assert.equal(dimErr.message, 'Invalid decoded Gaussian dimensions.');

    const nonFiniteErr = captureError(() => validateGaussianDecoded(1, 0, [
      { name: 'x', data: [0] }, { name: 'y', data: [0] }, { name: 'z', data: [0] },
      { name: 'rot_0', data: [1] }, { name: 'rot_1', data: [0] }, { name: 'rot_2', data: [0] }, { name: 'rot_3', data: [0] },
      { name: 'scale_0', data: [0] }, { name: 'scale_1', data: [0] }, { name: 'scale_2', data: [0] },
      { name: 'opacity', data: [Number.NaN] },
      { name: 'f_dc_0', data: [0] }, { name: 'f_dc_1', data: [0] }, { name: 'f_dc_2', data: [0] },
    ]));
    assert.equal(nonFiniteErr.message, 'Non-finite decoded Gaussian channel: opacity.');

    const hdrErr = captureError(() => gaussianPositionLayout(new TextEncoder().encode('ply\n'), 'gaussian-ply', 12));
    assert.equal(hdrErr.message, 'Missing Gaussian PLY header end.');

    const posErr = captureError(() => accumulateGaussianBounds(() => Number.NaN, 1, { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
    assert.equal(posErr.message, 'Non-finite decoded Gaussian channel: position.');

    const placementErr = captureError(() => gaussianCaptureFrame([1, 2, 3]));
    assert.equal(placementErr.message, 'A capture placement needs 16 finite matrix values.');

    const summaryErr = captureError(() => mergeGaussianSummaries([], 5, 0));
    assert.equal(summaryErr.message, 'Gaussian summary parts disagree with the capture.');

    const session = createGaussianDecodeSession(async () => { throw new Error('unused'); });
    const sessionReply = (await session({ type: 'rows', start: 0, count: 1 })).reply;
    assert.equal(sessionReply.ok, false);
    const sessionErr = gaussianReplyError(sessionReply);
    assert.equal(sessionErr.message, 'No Gaussian capture is open.');

    let reinitErr: unknown;
    try {
      await uploadGaussianCapture({
        modelId: 'm1',
        format: 'splat',
        capture: { count: 1, shDegree: 0, centerBounds: { min: [0, 0, 0], max: [0, 0, 0] }, decodeOrigin: [0, 0, 0], rows: { count: 1, sphericalHarmonicsDegree: 0, effectiveShDegree: 0, maxAbsShCoefficient: 0, read: async () => {} } },
        splats: {} as never,
        generation: 1,
        currentGeneration: () => 2,
        models: () => new Map(),
        visible: true,
        signal: new AbortController().signal,
        isCurrent: () => true,
      });
    } catch (err) { reinitErr = err; }
    assert.ok(reinitErr instanceof Error);
    assert.equal(reinitErr.message, 'The viewer renderer was reinitialised while the capture decoded.');

    await withLocale('de', () => {
      assert.match(captureLoadFailure(gaussianReplyError(gaussianFailureReply(dimErr))), /Ungültige decodierte Gaussian-Dimensionen/);
      assert.match(captureLoadFailure(gaussianReplyError(gaussianFailureReply(nonFiniteErr))), /Nicht endlicher Wert im decodierten Gaussian-Kanal: opacity/);
      assert.match(captureLoadFailure(gaussianReplyError(gaussianFailureReply(hdrErr))), /Das Ende des Gaussian-PLY-Kopfs fehlt/);
      assert.match(captureLoadFailure(gaussianReplyError(gaussianFailureReply(posErr))), /Position/);
      assert.match(captureLoadFailure(placementErr), /16 endliche Matrixwerte/);
      assert.match(captureLoadFailure(gaussianReplyError(gaussianFailureReply(summaryErr))), /stimmen nicht mit der Aufnahme überein/);
      assert.match(captureLoadFailure(sessionErr), /Es ist keine Gaussian-Aufnahme geöffnet/);
      assert.match(captureLoadFailure(reinitErr), /neu initialisiert/);
    });

    await withLocale('ru', () => {
      assert.match(captureLoadFailure(reinitErr), /переинициализирован/);
      assert.doesNotMatch(captureLoadFailure(reinitErr), /reinitialised/);
    });
  });
});

describe('#14777 IDS BCF viewpoints and edited-model information check errors in non-English locales', () => {
  it('translates completeIdsBcfViewpoints errors via refusalFrom/shownRefusal while keeping English message', async () => {
    const project = { version: '2.1', projectId: 'p', topics: new Map([['t1', { guid: 't1', title: 'Wall Check', viewpoints: [] }]]) } as unknown as BCFProject;
    const report: Pick<IDSReportInput, 'specificationResults'> = { specificationResults: [] };

    let snapErr: unknown;
    try {
      await completeIdsBcfViewpoints(project, report, undefined, null, () => undefined, undefined, { includeCamera: false, snapshots: 'required' }, () => {});
    } catch (err) { snapErr = err; }
    assert.ok(snapErr instanceof Error);
    assert.equal(snapErr.message, 'Cannot capture IDS BCF snapshots: open the model in the 3D viewer and retry.');

    let camErr: unknown;
    try {
      await completeIdsBcfViewpoints(project, report, undefined, null, () => undefined, undefined, { includeCamera: true, snapshots: 'off' }, () => {});
    } catch (err) { camErr = err; }
    assert.ok(camErr instanceof Error);
    assert.match(camErr.message, /^Cannot export IDS BCF cameras:/);

    await withLocale('de', () => {
      const snapDe = shownRefusal(refusalFrom(snapErr));
      assert.match(snapDe, /IDS-BCF-Ansichtsbilder können nicht aufgenommen werden/);
      assert.doesNotMatch(snapDe, /Cannot capture/);

      const camDe = shownRefusal(refusalFrom(camErr));
      assert.match(camDe, /IDS-BCF-Kameras können nicht exportiert werden/);
      assert.doesNotMatch(camDe, /Cannot export/);
    });
  });

  it('translates runInformationCheck edited-model export error via refusalFrom/shownRefusal', async () => {
    const unexportableStore = { schemaVersion: 'IFC4', source: new Uint8Array(0) } as unknown as IfcDataStore;
    const mutationView = { hasPendingChanges: () => true } as unknown as MutablePropertyView;
    const model = { id: 'model-42', name: 'Test', store: unexportableStore, mutationView } as unknown as EvaluatorModel;
    const ruleSet = { schemaVersion: 1, id: 'r1', name: 'Check', rules: [] } as unknown as RuleSetFile;

    let err: unknown;
    try {
      await runInformationCheck({ ruleSet, models: [model], reportModels: new Map() });
    } catch (caught) { err = caught; }
    assert.ok(err instanceof Error);
    assert.equal(err.message, 'Cannot validate edited model model-42: canonical STEP mutation export is unavailable');

    await withLocale('fr', () => {
      const text = shownRefusal(refusalFrom(err));
      assert.match(text, /Impossible de valider le modèle modifié model-42/);
      assert.doesNotMatch(text, /Cannot validate edited model/);
    });

    const fakeStore = {
      getState: () => ({
        idsValidationReport: { source: { kind: 'rules', ruleSet }, specificationResults: [], modelInfo: [] },
        validationRuleSetDraft: ruleSet,
        models: new Map([['model-42', { id: 'model-42', name: 'Test', ifcDataStore: unexportableStore }]]),
        mutationViews: new Map([['model-42', mutationView]]),
        modelTags: new Map(),
        modelTagAssignments: new Map(),
      }),
    } as unknown as StoreApi<ViewerState>;
    const receipt = {
      version: 1, id: 'r1', title: 'Fix', digest: 'd', createdAt: new Date(0).toISOString(), origin: 'test',
      batches: [{ modelId: 'model-42', batchId: 'b1' }], applied: [], skipped: [], status: 'applied',
      validation: { source: 'rules', title: 'Check', before: [], beforeFreshness: 'current' },
    } as unknown as ModelChangeReceipt;

    await withLocale('de', async () => {
      const outcome = await rerunReceiptValidation(fakeStore, receipt);
      assert.equal(outcome.ok, false);
      assert.equal(outcome.reason, 'failed');
      assert.match(outcome.detail ?? '', /Das bearbeitete Modell model-42 kann nicht geprüft werden/);
      assert.doesNotMatch(outcome.detail ?? '', /Cannot validate edited model/);
    });
  });
});
