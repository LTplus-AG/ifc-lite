/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as Cesium from 'cesium';
import { watchOsmFailures } from '../../components/viewer/cesium/addDataSourceLayer.js';
import { CesiumSolarStudy } from '../../components/viewer/cesium/cesium-solar-study.js';
import { solarDayArc, SunPathDome } from './cesium-sun.js';

it('splits a date-line UTC day into separate daylight arcs', () => {
  const start = Date.parse('2026-03-20');
  const arcs = solarDayArc(0, 179.9, [start, start + 86_400_000]);
  assert.equal(arcs.length, 2);
  assert.ok(arcs.every((arc) => arc.length > 2 && arc.every(({ u }) => u >= 0)));
  assert.ok(arcs[0].at(-1)!.u < 0.001 && arcs[1][0].u < 0.001);
});

it('moves the live sun marker while keeping the dome polylines in place', async () => {
  const dataSources = new Cesium.DataSourceCollection();
  const viewer = { dataSources, scene: { requestRender() {} } };
  const start = Date.parse('2026-03-20');
  const dome = new SunPathDome(Cesium, viewer, {
    origin: { latitude: 0, longitude: 0, height: 0 },
    radius: 80,
    date: new Date('2026-03-20T10:00:00Z'),
    dayBounds: [start, start + 86_400_000],
    year: 2026,
    showAnalemmas: false,
  });

  try {
    await Promise.resolve();
    const source = dataSources.get(0);
    const marker = source.entities.values.find((entity) => entity.point);
    assert.ok(marker?.position);
    const julian = Cesium.JulianDate.fromDate(new Date(start));
    const before = marker.position.getValue(julian);
    assert.ok(before);
    // #13847: identify only the live beam by its endpoints. Snapshot values
    // so ConstantProperty.setValue and in-place coordinate edits are visible.
    const origin = Cesium.Cartesian3.fromDegrees(0, 0, 0);
    const lines = () => source.entities.values.flatMap((entity) => {
      if (!entity.polyline) return [];
      const points: Cesium.Cartesian3[] = entity.polyline.positions?.getValue(julian);
      assert.ok(points?.length >= 2);
      return [{ id: entity.id, points: points.map(point => point.clone()) }];
    });
    const initial = lines();
    const beam = initial.find(({ points }) => points.length === 2 &&
      points[0].equals(origin) && points[1].equals(before));
    assert.ok(beam);
    const fixed = initial.filter(line => line.id !== beam.id);
    assert.ok(fixed.length > 1);

    dome.update(new Date('2026-03-20T14:00:00Z'));
    const after = marker.position.getValue(julian);
    assert.ok(after && !after.equals(before));
    const updated = lines();
    assert.deepEqual(updated.find(line => line.id === beam.id)?.points, [origin, after]);
    assert.deepEqual(updated.filter(line => line.id !== beam.id), fixed);
  } finally {
    dome.destroy();
    dataSources.destroy();
  }
});

it('updates late model and OSM shadows, disables them at night, and restores the scene', () => {
  const time = Cesium.JulianDate.fromIso8601('2026-01-01T12:00:00Z');
  const light = new Cesium.DirectionalLight({ direction: new Cesium.Cartesian3(0, 0, -1) });
  const clock = new Cesium.Clock({ currentTime: time, shouldAnimate: true });
  const scene = { light, globe: { enableLighting: false }, sun: { show: false }, requestRender() {} };
  const shadowMap = { enabled: false, softShadows: false, darkness: 0.5 };
  const viewer = { clock, scene, shadowMap, shadows: false };
  const study = new CesiumSolarStudy(viewer);
  const date = new Date('2026-03-20T12:00:00Z');

  study.update(Cesium, { date, shadows: true, sunAltitude: 45 }, []);
  const model = { shadows: Cesium.ShadowMode.DISABLED };
  const osm = { shadows: Cesium.ShadowMode.RECEIVE_ONLY };
  study.update(Cesium, { date, shadows: true, sunAltitude: 45 }, [model, osm]);
  assert.equal(model.shadows, Cesium.ShadowMode.ENABLED);
  assert.equal(osm.shadows, Cesium.ShadowMode.ENABLED);
  assert.equal(viewer.shadows, true);

  const night = new Date('2026-03-20T00:00:00Z');
  study.update(Cesium, { date: night, shadows: true, sunAltitude: -45 }, [model, osm]);
  assert.equal(model.shadows, Cesium.ShadowMode.DISABLED);
  assert.equal(osm.shadows, Cesium.ShadowMode.DISABLED);
  assert.equal(viewer.shadows, false);
  assert.equal(shadowMap.enabled, false);
  assert.equal(scene.light.intensity, 0);
  assert.equal(Cesium.JulianDate.toDate(clock.currentTime).getTime(), night.getTime());

  study.restore(true);
  assert.equal(model.shadows, Cesium.ShadowMode.DISABLED);
  assert.equal(osm.shadows, Cesium.ShadowMode.RECEIVE_ONLY);
  assert.equal(scene.light, light);
  assert.equal(scene.globe.enableLighting, false);
  assert.equal(scene.sun.show, true);
  assert.equal(clock.shouldAnimate, true);
  assert.ok(Cesium.JulianDate.equals(clock.currentTime, time));
  assert.deepEqual(shadowMap, { enabled: false, softShadows: false, darkness: 0.5 });
});

it('finds a complete daylight arc between ten-minute samples (#13847)', () => {
  const start = Date.parse('2026-12-21T12:00Z');
  const arcs = solarDayArc(66.562, -1.75, [start, start + 600_000]);
  assert.equal(arcs.length, 1);
  const [arc] = arcs;
  assert.ok(arc.length >= 3);
  assert.ok(arc.every(point => point.u >= 0));
  assert.ok(arc[0].u < 1e-6 && arc.at(-1)!.u < 1e-6);
  assert.ok(arc.some(point => point.u > 1e-5));
});

it('reports late OSM tile failures only while the owning viewer is live (#13847)', () => {
  const tileFailed = new Cesium.Event();
  let retire: () => void = () => assert.fail('missing cleanup');
  let warnings = 0;
  watchOsmFailures({ tileFailed }, {
    onRetire(listener) { retire = listener; return () => {}; },
  }, () => { warnings++; });
  assert.equal(warnings, 0);
  tileFailed.raiseEvent({ message: 'HTTP 403' });
  assert.equal(warnings, 1);
  retire();
  assert.equal(tileFailed.numberOfListeners, 0);
  tileFailed.raiseEvent({ message: 'HTTP 503' });
  assert.equal(warnings, 1);
});
