/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, Raycaster, TorusKnotGeometry, Vector3 } from 'three';
import { nearest } from './picking.js';

function* rays(): Generator<Raycaster> {
  for (let i = 0; i < 400; i += 1) {
    const [u, v] = [i * 2.399963, 1 - (2 * (i + 0.5)) / 400];
    const from = new Vector3(Math.cos(u) * Math.sqrt(1 - v * v), v, Math.sin(u) * Math.sqrt(1 - v * v)).multiplyScalar(9);
    const to = new Vector3(Math.sin(i * 1.7), Math.sin(i * 2.3), Math.sin(i * 3.1));
    yield new Raycaster(from, to.sub(from).normalize());
  }
}

for (const [name, geometry] of [['with an index', new TorusKnotGeometry(2, 0.6, 300, 24)], ['without one', new TorusKnotGeometry(2, 0.6, 300, 24).toNonIndexed()]] as const) {
  for (const side of [0, DoubleSide] as const) {
    test(`it finds the same triangle as testing them all, ${name}, side ${side}`, () => {
      const group = new Group();
      const knot = new Mesh(geometry, new MeshBasicMaterial({ side }));
      const crate = new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial({ side }));
      knot.position.set(0.3, -0.2, 0.1);
      knot.rotation.set(0.4, 1.1, 0);
      knot.scale.set(1, 1.2, 0.9);
      crate.position.set(1.5, 0, 0);
      group.add(knot);
      knot.add(crate);
      group.updateMatrixWorld(true);
      let hits = 0;
      for (const ray of rays()) {
        const [slow] = ray.intersectObject(group, true);
        const quick = nearest([group], ray);
        assert.equal(quick?.object, slow?.object);
        assert.ok(Math.abs((quick?.distance ?? 0) - (slow?.distance ?? 0)) < 1e-5);
        if (slow) hits += 1;
      }
      assert.ok(hits > 100, `only ${hits} rays hit anything`);
    });
  }
}

test('new positions in the same geometry are noticed', () => {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
  const ray = new Raycaster(new Vector3(5, 0, 9), new Vector3(0, 0, -1));
  assert.equal(nearest([mesh], ray), null);
  mesh.geometry.translate(5, 0, 0);
  assert.equal(nearest([mesh], ray)?.object, mesh);
});
