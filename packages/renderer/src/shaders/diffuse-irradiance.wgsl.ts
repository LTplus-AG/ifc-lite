/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const diffuseIrradianceWgsl = `
        fn diffuseIrradiance(n: vec3f, hemisphere: vec3f) -> vec3f {
          if (!rasterSceneLinear || env.iblEnabled == 0.0) { return hemisphere; }
          let sh = env.ibl;
          let e = sh[0].xyz + sh[1].xyz * n.x + sh[2].xyz * n.y + sh[3].xyz * n.z
              + sh[4].xyz * (n.x * n.y) + sh[5].xyz * (n.y * n.z)
              + sh[6].xyz * (3.0 * n.y * n.y - 1.0) + sh[7].xyz * (n.x * n.z)
              + sh[8].xyz * (n.x * n.x - n.z * n.z);
          return max(e, vec3f(0.0));
        }
`;
