/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// The workspace installs @luma.gl/engine@10.0.6 with patches/@luma.gl__engine@10.0.6.patch:
// upstream v10.0.6 natively includes luma.gl #3619 (`depthConvention`) and #8564 (`depthInterval`),
// while the workspace patch adds only #9018 (GPU-owned columns, float16x2 SH) and #12188
// (KHR_gaussian_splatting `sortMetric: 'camera-distance'`).
// Stripping the marker-delimited workspace hunks recovers the exact upstream v10.0.6 bytes
// (`depthConventionRendererHash` and `publishedShadersHash`), and stripping `depthConvention`
// produces the pre-#3619 negative control (`publishedRendererHash`) used by validate-depth.mjs.
export const upstreamVersion = '10.0.6';
export const upstreamCommit = 'v10.0.6';
export const workspaceRendererHash = '3317e3d414f24111bb06b94dfe3c4cffbfec2b655e53f71619b5e68ca55b4a21';
export const workspaceShadersHash = '4cc62fda80f4c15d5283e43b36df52f4549a03f0f49ad2e5c2dedf4d3206f570';
export const depthConventionRendererHash = '6d99e9d83dcb5f2f1f516b82182a577de59c126aba5329ecf5a2624ed45e7c6c';
export const publishedShadersHash = '08673c1a6f0667755092a807e2272748f9bea372a3c804a30f270144428b21d6';
export const publishedRendererHash = '8d4e3a1b4b4410d4715e6188e52d8be222840ec40b0de8abdbbc53b2405aa265';

const sha256 = source => createHash('sha256').update(source).digest('hex');

/** Exact, unique replacements: any drift in the installed bytes fails the hash checks instead of passing silently. */
function revertExactly(source, hunks) {
  for (const [patched, original] of hunks) {
    if (source.split(patched).length !== 2) throw new Error('A workspace patch hunk is missing or repeated');
    source = source.replace(patched, () => original);
  }
  return source;
}

const RENDERER_9018 = [[
  `                // ifc-lite #9018 gpu-columns: GPU-only colours carry alpha one.
                const opacity = opacities[batchRowIndex] *
                    (colors ? colors[batchRowIndex * 4 + 3] * colorAlphaScale : 1) *
`,
  `                const opacity = opacities[batchRowIndex] *
                    colors[batchRowIndex * 4 + 3] *
                    colorAlphaScale *
`,
]];

const SHADERS_9018 = [
  [`// ifc-lite #9018 float16x2 >>>
fn splatHalfCoefficient(index : u32) -> f32 {
  let pair = unpack2x16float(bitcast<u32>(splatSphericalHarmonics[index >> 1u]));
  return select(pair.x, pair.y, (index & 1u) == 1u);
}
// <<< ifc-lite #9018 float16x2

`, ''],
  [`  // ifc-lite #9018 float16x2 >>>
  // Float32 storage holds exactly rows * (9 | 24 | 45 | 72) words. Anything else is float16x2: two halves per
  // word, row-major without per-row padding, so the stored count is the largest of 9 / 24 / 45 that fits.
  // Halves are always finite (the writer falls back to float32 otherwise), so no word is an f32 NaN.
  let shRows = max(arrayLength(&splatOpacities), 1u);
  let shWords = arrayLength(&splatSphericalHarmonics);
  var coefficientCount = shWords / shRows;
  let shFloat32 = shWords == shRows * coefficientCount &&
    (coefficientCount == 9u || coefficientCount == 24u || coefficientCount == 45u || coefficientCount == 72u);
  if (!shFloat32) {
    let halves = (2u * shWords) / shRows;
    coefficientCount = select(select(select(0u, 9u, halves >= 9u), 24u, halves >= 24u), 45u, halves >= 45u);
  }
  // <<< ifc-lite #9018 float16x2
`, `  let coefficientCount = arrayLength(&splatSphericalHarmonics) /
    max(arrayLength(&splatOpacities), 1u);
`],
  [`    var coefficients : vec3<f32>;
    if (shFloat32) {
      coefficients = vec3<f32>(
        splatSphericalHarmonics[coefficientOffset],
        splatSphericalHarmonics[coefficientOffset + 1u],
        splatSphericalHarmonics[coefficientOffset + 2u]
      );
    } else {
      coefficients = vec3<f32>(
        splatHalfCoefficient(coefficientOffset),
        splatHalfCoefficient(coefficientOffset + 1u),
        splatHalfCoefficient(coefficientOffset + 2u)
      );
    }
`, `    let coefficients = vec3<f32>(
      splatSphericalHarmonics[coefficientOffset],
      splatSphericalHarmonics[coefficientOffset + 1u],
      splatSphericalHarmonics[coefficientOffset + 2u]
    );
`],
];

const CAMERA_DISTANCE_SORT_KEY = [[
  `                // ifc-lite KHR cameraDistance >>>
                let depth;
                if (byCameraDistance) {
                    depth = Math.sqrt((positionX - cameraX) ** 2 + (positionY - cameraY) ** 2 + (positionZ - cameraZ) ** 2);
                }
                else {
                    const projectedDepth = clipPositionW !== 0 ? clipPositionZ / clipPositionW : clipPositionZ;
                    depth = this.props.depthConvention === 'reverse' ? -projectedDepth : projectedDepth;
                }
                // <<< ifc-lite KHR cameraDistance
`,
  `                const projectedDepth = clipPositionW !== 0 ? clipPositionZ / clipPositionW : clipPositionZ;
                const depth = this.props.depthConvention === 'reverse' ? -projectedDepth : projectedDepth;
`,
]];
const CAMERA_DISTANCE_BLOCK = /^[ \t]*\/\/ ifc-lite KHR cameraDistance >>>\n[\s\S]*?^[ \t]*\/\/ <<< ifc-lite KHR cameraDistance\n/gm;

const DEPTH_CONVENTION_HUNKS = [
  [`            depthConvention: props.depthConvention ?? 'standard',\n`, ''],
  [`        if (props.depthConvention !== undefined) {\n            this.setResolvedProp('depthConvention', props.depthConvention);\n        }\n`, ''],
  [
    `                const projectedDepth = clipPositionW !== 0 ? clipPositionZ / clipPositionW : clipPositionZ;\n                const depth = this.props.depthConvention === 'reverse' ? -projectedDepth : projectedDepth;`,
    `                const depth = clipPositionW !== 0 ? clipPositionZ / clipPositionW : clipPositionZ;`,
  ],
];

/** Exact upstream @luma.gl/engine@10.0.6 renderer (workspace #9018/#12188 hunks stripped; includes upstream depthConvention). */
export async function readDepthConventionRenderer(id) {
  const raw = await readFile(id, 'utf8');
  const source = sha256(raw) === workspaceRendererHash
    ? revertExactly(revertExactly(raw, CAMERA_DISTANCE_SORT_KEY).replace(CAMERA_DISTANCE_BLOCK, ''), RENDERER_9018)
    : raw;
  const actual = sha256(source);
  if (actual !== depthConventionRendererHash) throw new Error(`Unexpected depthConvention renderer: ${actual}`);
  return source;
}

/** Pre-#3619 negative control: upstream v10.0.6 renderer with `depthConvention` stripped. */
export async function readPublishedRenderer(id) {
  const withConvention = await readDepthConventionRenderer(id);
  const source = revertExactly(withConvention, DEPTH_CONVENTION_HUNKS);
  const actual = sha256(source);
  if (actual !== publishedRendererHash) throw new Error(`Unexpected negative-control renderer: ${actual}`);
  return source;
}

/** Exact upstream @luma.gl/engine@10.0.6 splat shaders (workspace #9018 hunks stripped). */
export async function readPublishedShaders(id) {
  const raw = await readFile(id, 'utf8');
  const source = sha256(raw) === workspaceShadersHash ? revertExactly(raw, SHADERS_9018) : raw;
  const actual = sha256(source);
  if (actual !== publishedShadersHash) throw new Error(`Unexpected upstream splat shaders: ${actual}`);
  return source;
}

/** Applies the luma.gl #3619 depthConvention change onto a pre-#3619 renderer source. */
export function patchDepthConvention(source) {
  const replace = (pattern, replacement) => {
    if ([...source.matchAll(new RegExp(pattern.source, 'gm'))].length !== 1) {
      throw new Error(`Upstream patch anchor is not unique: ${pattern}`);
    }
    source = source.replace(pattern, replacement);
  };
  replace(/^(\s*)sortMode: props.sortMode \?\? 'global',/m,
    "$&\n$1depthConvention: props.depthConvention ?? 'standard',");
  replace(/^(\s*)if \(props.sortMode !== undefined\) \{/m,
    "$1if (props.depthConvention !== undefined) {\n$1    this.setResolvedProp('depthConvention', props.depthConvention);\n$1}\n$&");
  replace(/^(\s*)const depth = clipPositionW !== 0 \? clipPositionZ \/ clipPositionW : clipPositionZ;/m,
    '$1const projectedDepth = clipPositionW !== 0 ? clipPositionZ / clipPositionW : clipPositionZ;\n$1const depth = this.props.depthConvention === \'reverse\' ? -projectedDepth : projectedDepth;');
  return source;
}

export function depthPatchPlugin(enabled) {
  const loaded = new Set();
  return {
    name: 'experimental-upstream-depth-convention', enforce: 'pre', loaded,
    async load(id) {
      const filePath = id.split('?', 1)[0];
      const path = filePath.replaceAll('\\', '/');
      if (path.endsWith('/engine/dist/splats/splat-shaders.js')) {
        loaded.add('shaders');
        return { code: await readPublishedShaders(filePath), map: null };
      }
      if (!path.endsWith('/engine/dist/splats/splat-renderer.js')) return;
      loaded.add('renderer');
      const source = enabled ? await readDepthConventionRenderer(filePath) : await readPublishedRenderer(filePath);
      return { code: source, map: null };
    },
  };
}
