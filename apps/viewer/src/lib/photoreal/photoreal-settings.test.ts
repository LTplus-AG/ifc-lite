/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PhotorealEnvironment } from './photoreal-environment.js';
import { decodePhotorealHdri } from './photoreal-rgbe.js';
import {
  DEFAULT_PHOTOREAL_SETTINGS, manualSunDirection, normalizePhotorealSettings, photorealDisplaySettings,
  photorealLens, photorealRenderSettings, photorealSettingsCost,
} from './photoreal-settings';
import {
  __resetPhotorealSettingsStoreForTests, getPhotorealHdri, getPhotorealSettings, isRadianceHeader, loadPhotorealHdri,
  PHOTOREAL_MAX_HDRI_BYTES, resetPhotorealSettings, setPhotorealHdri, setPhotorealProject, subscribePhotorealSettings, updatePhotorealSettings,
} from './photoreal-settings-store';

const d = DEFAULT_PHOTOREAL_SETTINGS;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

function radianceBytes(width: number, packets: number[], height = 1): ArrayBuffer {
  const header = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`);
  const bytes = new Uint8Array(header.length + packets.length);
  bytes.set(header);
  bytes.set(packets, header.length);
  return bytes.buffer;
}

describe('Render settings (#12386)', () => {
  it('decodes complete Radiance scanlines and refuses zero-count, truncated, or oversized input', () => {
    const scanline = [2, 2, 0, 8, 136, 16, 136, 32, 136, 48, 136, 128];
    assert.ok(decodePhotorealHdri(radianceBytes(8, scanline)));
    assert.equal(decodePhotorealHdri(radianceBytes(8, [2, 2, 0, 8, 0])), undefined);
    assert.equal(decodePhotorealHdri(radianceBytes(8, scanline.slice(0, -1))), undefined);
    assert.equal(decodePhotorealHdri(radianceBytes(8192, [], 8192)), undefined);
  });

  it('decodes flat Radiance rows beginning with a red channel of 2 (#12439)', () => {
    const pixels = Array.from({ length: 8 }, () => [2, 3, 4, 128]).flat();
    const texture = decodePhotorealHdri(radianceBytes(8, pixels));
    assert.ok(texture);
    const image = texture.image;
    assert.ok('data' in image && image.data instanceof Float32Array);
    assert.equal(image.width, 8);
    assert.deepEqual(image.data.slice(0, 4), new Float32Array([2 / 256, 3 / 256, 4 / 256, 1]));
  });

  it('replaces the lighting when a same-name HDRI of the same length has different pixels', () => {
    const environment = new PhotorealEnvironment();
    const scene = { meshes: [], lights: [environment.light] };
    const settings = { ...d, environment: 'hdri' } satisfies typeof d;
    const first = { name: 'studio.hdr', bytes: radianceBytes(1, [64, 2, 3, 128]) };
    const second = { name: first.name, bytes: radianceBytes(1, [224, 2, 3, 128]) };
    assert.equal(environment.apply(scene, settings, undefined, first), true);
    const oldMap = environment.light.map;
    assert.equal(environment.apply(scene, settings, undefined, first), false);
    assert.equal(environment.apply(scene, settings, undefined, second), true);
    assert.notEqual(environment.light.map, oldMap);
  });

  it('turns persisted, partial or hostile input into complete, in-range settings', () => {
    const s = normalizePhotorealSettings({ quality: 'ultra', exposureEv: 99, fStop: Number.NaN, bloom: 'yes', background: 'transparent' });
    assert.equal(s.quality, d.quality, 'unknown preset falls back');
    assert.equal(s.exposureEv, 3, 'clamped to the slider range');
    assert.equal(s.fStop, d.fStop, 'non-finite falls back');
    assert.equal(s.bloom, d.bloom, 'non-boolean falls back');
    assert.equal(s.background, 'transparent');
    assert.deepEqual(normalizePhotorealSettings(null), { ...d });
  });

  it('prices each edit by what it really costs', () => {
    assert.equal(photorealSettingsCost(d, { ...d }), 'none');
    assert.equal(photorealSettingsCost(d, { ...d, exposureEv: 1, contrast: 1.2 }), 'display', 'grading re-composes, keeps samples');
    assert.equal(photorealSettingsCost(d, { ...d, background: 'transparent' }), 'none', 'viewer colour vs checkerboard is CSS');
    assert.equal(photorealSettingsCost(d, { ...d, background: 'sky' }), 'trace', 'missed rays now return the sky');
    assert.equal(photorealSettingsCost(d, { ...d, quality: 'high', exposureEv: 1 }), 'trace');
    assert.equal(photorealSettingsCost(d, { ...d, ground: false }), 'trace');
  });

  it('maps settings to MuTracer display, quality and lens values', () => {
    assert.equal(photorealDisplaySettings({ ...d, exposureEv: 1 }).toneMappingExposure, 2, 'EV is a power of two');
    assert.equal(photorealDisplaySettings({ ...d, bloom: false }).bloomIntensity, 0);
    assert.deepEqual(photorealRenderSettings({ ...d, quality: 'final' }), { maxSamples: 1024, bounces: 8 });
    assert.equal(photorealLens(d, 12).fStop, 0, 'depth of field off: pinhole');
    assert.equal(photorealLens({ ...d, depthOfField: true }, 12).focusDistance, 12, 'focuses on the orbit target');
    assert.equal(photorealLens({ ...d, depthOfField: true, focus: 'manual', focusDistance: 3 }, 12).focusDistance, 3);
  });

  it('points a manual sun the way the viewer frame expects (east +X, north -Z)', () => {
    const east = manualSunDirection(0, 90);
    assert.ok(near(east[0], 1) && near(east[1], 0) && near(east[2], 0));
    const north = manualSunDirection(0, 0);
    assert.ok(near(north[2], -1));
    assert.ok(near(manualSunDirection(90, 0)[1], 1));
  });
});

describe('Render settings store (#12386)', () => {
  it('persists edits, notifies once per real change and resets to defaults', () => {
    __resetPhotorealSettingsStoreForTests();
    resetPhotorealSettings();
    let calls = 0;
    const unsubscribe = subscribePhotorealSettings(() => { calls++; });
    const before = getPhotorealSettings();
    updatePhotorealSettings({ quality: 'high' });
    assert.equal(getPhotorealSettings().quality, 'high');
    assert.equal(getPhotorealSettings() !== before, true, 'a new snapshot for useSyncExternalStore');
    const snapshot = getPhotorealSettings();
    updatePhotorealSettings({ quality: 'high' });
    assert.equal(getPhotorealSettings() === snapshot, true, 'a no-op keeps the snapshot');
    assert.equal(calls, 1);
    resetPhotorealSettings();
    assert.equal(getPhotorealSettings().quality, d.quality);
    unsubscribe();
  });

  it('restores settings and HDRI for the same model set regardless of load order', async () => {
    __resetPhotorealSettingsStoreForTests();
    const architecture = { sourceFingerprint: 'render-test-architecture' };
    const structure = { sourceFingerprint: 'render-test-structure' };
    const light = new TextEncoder().encode('#?RADIANCE\n').buffer;
    setPhotorealProject([architecture, structure]);
    updatePhotorealSettings({ exposureEv: 2 });
    assert.equal(await setPhotorealHdri('studio.hdr', light), null);

    setPhotorealProject([architecture]);
    assert.equal(getPhotorealSettings().exposureEv, d.exposureEv);
    assert.equal(await loadPhotorealHdri(), null);

    __resetPhotorealSettingsStoreForTests();
    setPhotorealProject([structure, architecture]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    assert.deepEqual(await loadPhotorealHdri(), { name: 'studio.hdr', bytes: light });
  });

  it('restores hosted Render settings and HDRI by processed content hash (#12439)', async () => {
    __resetPhotorealSettingsStoreForTests();
    const model = { id: 'host-slot', processedModel: { sha256: 'a'.repeat(64) } };
    const light = new TextEncoder().encode('#?RADIANCE\n').buffer;
    setPhotorealProject([model]);
    updatePhotorealSettings({ exposureEv: 2 });
    assert.equal(await setPhotorealHdri('hosted.hdr', light), null);

    __resetPhotorealSettingsStoreForTests();
    setPhotorealProject([{ ...model, processedModel: { sha256: 'b'.repeat(64) } }]);
    assert.equal(getPhotorealSettings().exposureEv, d.exposureEv);
    assert.equal(await loadPhotorealHdri(), null);

    setPhotorealProject([{ ...model, id: 'different-host-slot' }]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    assert.deepEqual(await loadPhotorealHdri(), { name: 'hosted.hdr', bytes: light });
  });

  it('discards an HDRI read that finishes after a project switch', async () => {
    __resetPhotorealSettingsStoreForTests();
    const project = { sourceFingerprint: 'render-test-upload-origin' };
    setPhotorealProject([project]);
    let finish!: (buffer: ArrayBuffer) => void;
    const read = new Promise<ArrayBuffer>((resolve) => { finish = resolve; });
    const pending = new Blob(['#?RADIANCE\n']);
    pending.arrayBuffer = () => read;
    const upload = setPhotorealHdri('late.hdr', pending);
    setPhotorealProject([{ sourceFingerprint: 'render-test-upload-destination' }]);
    finish(new TextEncoder().encode('#?RADIANCE\n').buffer);
    assert.equal(await upload, 'superseded');
    assert.equal(await loadPhotorealHdri(), null);
    setPhotorealProject([project]);
    assert.equal(await loadPhotorealHdri(), null);
  });

  it('preserves transient settings and HDRI as fingerprints arrive for a subset of models (#12439)', async () => {
    __resetPhotorealSettingsStoreForTests();
    const architecture = { id: 'architecture' };
    const structure = { id: 'structure' };
    const light = new TextEncoder().encode('#?RADIANCE\n').buffer;
    setPhotorealProject([architecture, structure]);
    updatePhotorealSettings({ exposureEv: 2 });
    assert.equal(await setPhotorealHdri('studio.hdr', light), null);

    setPhotorealProject([structure, { ...architecture, sourceFingerprint: 'render-test-late-fingerprint' }]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    assert.equal(getPhotorealSettings().environment, 'hdri');
    assert.deepEqual(await loadPhotorealHdri(), { name: 'studio.hdr', bytes: light });
  });

  it('merges late-identified model edits with saved settings and persists its HDRI (#12439)', async () => {
    __resetPhotorealSettingsStoreForTests();
    const model = { id: 'late-id' };
    const identified = { ...model, sourceFingerprint: 'render-test-identified-in-place' };
    const light = new TextEncoder().encode('#?RADIANCE\n').buffer;
    setPhotorealProject([identified]);
    updatePhotorealSettings({ contrast: 1.2 });
    __resetPhotorealSettingsStoreForTests();

    setPhotorealProject([model]);
    updatePhotorealSettings({ exposureEv: 2 });
    assert.equal(await setPhotorealHdri('late.hdr', light), null);
    setPhotorealProject([identified]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    assert.equal(getPhotorealSettings().contrast, 1.2);
    assert.equal(getPhotorealSettings().environment, 'hdri');
    assert.deepEqual(getPhotorealHdri(), { name: 'late.hdr', bytes: light });

    __resetPhotorealSettingsStoreForTests();
    setPhotorealProject([identified]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    assert.equal(getPhotorealSettings().contrast, 1.2);
    assert.deepEqual(await loadPhotorealHdri(), { name: 'late.hdr', bytes: light });
  });

  it('clears transient settings when a known source changes in the same slot (#12439)', async () => {
    __resetPhotorealSettingsStoreForTests();
    const unidentified = { id: 'unidentified-neighbor' };
    const model = { id: 'hosted-slot', processedModel: { sha256: 'c'.repeat(64) } };
    const light = new TextEncoder().encode('#?RADIANCE\n').buffer;
    setPhotorealProject([model, unidentified]);
    updatePhotorealSettings({ exposureEv: 2 });
    assert.equal(await setPhotorealHdri('old.hdr', light), null);

    setPhotorealProject([unidentified, { ...model, processedModel: { sha256: 'd'.repeat(64) } }]);
    assert.equal(getPhotorealSettings().exposureEv, d.exposureEv);
    assert.equal(getPhotorealSettings().environment, 'sky');
    assert.equal(await loadPhotorealHdri(), null);
  });

  it('clears transient settings when an unidentified model is replaced', () => {
    __resetPhotorealSettingsStoreForTests();
    setPhotorealProject([{ id: 'unidentified-a' }]);
    updatePhotorealSettings({ exposureEv: 2 });
    setPhotorealProject([{ id: 'unidentified-a' }]);
    assert.equal(getPhotorealSettings().exposureEv, 2);
    setPhotorealProject([{ id: 'unidentified-b' }]);
    assert.equal(getPhotorealSettings().exposureEv, d.exposureEv);
  });

  it('keeps Sky selected when the user switches away while an HDRI is loading (#12439)', async () => {
    __resetPhotorealSettingsStoreForTests();
    updatePhotorealSettings({ environment: 'hdri' });
    const pending = new Blob(['#?RADIANCE\n']);
    const upload = setPhotorealHdri('late.hdr', pending);
    updatePhotorealSettings({ environment: 'sky' });
    assert.equal(await upload, 'superseded');
    assert.equal(getPhotorealSettings().environment, 'sky');
    assert.equal(getPhotorealHdri(), null);
  });

  it('accepts a Radiance HDR and refuses anything else, or anything too big', async () => {
    __resetPhotorealSettingsStoreForTests();
    const header = new TextEncoder().encode('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n');
    assert.equal(isRadianceHeader(header.buffer), true);
    assert.equal(await setPhotorealHdri('photo.jpg', new TextEncoder().encode('\xff\xd8\xff').buffer), 'not-radiance');
    assert.equal(await setPhotorealHdri('huge.hdr', new ArrayBuffer(PHOTOREAL_MAX_HDRI_BYTES + 1)), 'too-large');
    assert.equal(getPhotorealHdri(), null);
    assert.equal(await setPhotorealHdri('studio.hdr', header.buffer), null);
    assert.equal(getPhotorealHdri()?.name, 'studio.hdr');
    assert.equal(getPhotorealSettings().environment, 'hdri', 'choosing an HDRI switches the light to it');
    resetPhotorealSettings();
  });
});
