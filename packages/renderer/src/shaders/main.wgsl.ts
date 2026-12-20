/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main rendering shader for IFC geometry.
 * Features: linear-space lighting of sRGB-authored colours with a GGX
 * specular term (specular.wgsl.ts), section plane clipping, selection
 * highlight, glass, hue-preserving highlight roll-off. Edges come from the
 * screen-space edge pass (edge-pass.ts), not from this shader (#5746).
 */
import { diffuseIrradianceWgsl } from './diffuse-irradiance.wgsl.js';
import { colorTransferWgsl } from './color-transfer.wgsl.js';
import { mainRteWgsl, mainShadowWgsl } from './main-rte-shadow.wgsl.js';
import { meshUniformsWgsl } from './mesh-uniforms.wgsl.js';
import { relativeToEyeWgsl } from './relative-to-eye.wgsl.js';
import { specularWgsl } from './specular.wgsl.js';
import { entityColorTableWgsl } from './entity-color-table.wgsl.js';
import { depthNudgeWgsl } from './depth-nudge.wgsl.js';
import { MESH_FLAG_ENTITY_VISIBILITY } from '../entity-visibility-table.js';
import { mainVertexWgsl } from './main-vertex.wgsl.js';

/**
 * Translucent surfaces draw at this fraction of their alpha, so interiors
 * read through windows and X-Ray ghosts stay faint. A viewer choice that
 * predates #5386, not optics.
 */
const TRANSLUCENT_OPACITY_SCALE = 0.7;

/**
 * Converts the environment's light intensities to linear irradiance.
 *
 * The intensity scale predates the linear pipeline (#5381), which lights in
 * linear rather than lighting sRGB values and brightening them with a 2.2
 * gamma; one factor maps it instead of restating every preset. The default
 * rig delivers 0.6464 (luma) to a sun-facing horizontal surface and the
 * default exposure is 0.85, so this factor puts that surface at unit
 * irradiance by luma. The default sky tint leaves the channels within about
 * 2% of that, and colours brighter than the highlight roll-off's 0.76
 * threshold compress (see color-transfer.wgsl.ts), so mid-tones render
 * within about 2% of authored and pure white lands near 241/255. Every
 * preset and user exposure is scaled by the same factor, so their relative
 * brightness holds.
 * `light-rig.test.ts` re-derives it from the default rig.
 */
const IRRADIANCE_CALIBRATION = 1.82;

/**
 * Bracket every `discard` in `fs_main`. `main-opaque-fast.wgsl.ts` cuts the
 * span to derive the discard-free opaque variant, which keeps early depth
 * testing for draws that can never discard (no clipping, flat geometry).
 */
export const FRAGMENT_DISCARDS_BEGIN = '// <fragment-discards>';
export const FRAGMENT_DISCARDS_END = '// </fragment-discards>';

// VertexOutput.position is @invariant: highlight/mask redraws ('greater-equal', no bias) must match the
// depth of every derived module bit for bit (Metal broke it for the draw stream; invariant-position.test.ts).
export const mainShaderSource = `
        ${meshUniformsWgsl}
        ${depthNudgeWgsl}
        ${relativeToEyeWgsl}
        ${mainRteWgsl}
        // Shared group(1) lighting; packing matches packEnvironmentUniforms().
        struct Environment {
          sunDirection: vec3<f32>,      // unit vector TOWARD the sun
          sunIntensity: f32,
          sunColor: vec3<f32>,
          ambientIntensity: f32,
          skyColor: vec3<f32>,          // hemisphere-ambient sky tint
          exposure: f32,
          groundColor: vec3<f32>,       // hemisphere-ambient ground tint
          fillIntensity: f32,
          rimIntensity: f32,
          sunSoftness: f32,
          iblEnabled: f32, _pad2: f32,
          ibl: array<vec4f, 9>,
        }
        @binding(0) @group(1) var<uniform> env: Environment;
        ${diffuseIrradianceWgsl}
        // Selection highlight tint (#5484), set by Renderer.setOverlayTheme via
        // updateSelectionColor — written only on theme change, never per frame.
        // TRUE LINEAR-LIGHT RGB: re-lit by lightTerm below exactly like the WGSL
        // constant it replaces, then ACES-tonemapped + gamma-encoded on output.
        @binding(4) @group(1) var<uniform> selectionColor: vec4<f32>;
        const IRRADIANCE_CALIBRATION: f32 = ${IRRADIANCE_CALIBRATION};
        const TRANSLUCENT_OPACITY_SCALE: f32 = ${TRANSLUCENT_OPACITY_SCALE};
        ${colorTransferWgsl}
        ${specularWgsl}
        ${entityColorTableWgsl}

        ${mainShadowWgsl}

${mainVertexWgsl}

        fn encodeId24(id: u32) -> vec4<f32> {
          let r = f32((id >> 16u) & 255u) / 255.0;
          let g = f32((id >> 8u) & 255u) / 255.0;
          let b = f32(id & 255u) / 255.0;
          return vec4<f32>(r, g, b, 1.0);
        }

        struct FragmentOutput {
          @location(0) color: vec4<f32>,
          @location(1) objectIdEncoded: vec4<f32>,
        }

        @fragment
        fn fs_main(input: VertexOutput) -> FragmentOutput {
          // The flat/quantized/textured mesh paths submit this in one
          // camera-relative frame. Do all camera-local fragment arithmetic in
          // that frame; otherwise the RTE vertex precision is thrown away at
          // section/crop/derivative ingress. Instanced geometry is not yet
          // anchored, so its worldPos remains the authoritative input.
          let fragmentPos = clipSpacePos(input.worldPos, input.eyePos);
          ${FRAGMENT_DISCARDS_BEGIN}
          // Per-instance hide/isolate: bit 1 of the instance flags lane marks a hidden
          // occurrence. Discard it so it neither draws nor writes depth (and the pick
          // pass applies the same discard, so it isn't pickable). vs_main writes
          // instSelected=0u for flat geometry, so this never affects the flat path.
          if ((input.instSelected & 2u) != 0u) {
            discard;
          }
          // Per-instance opacity routing (instanced passes only — flags.x bit 2). The
          // opaque instanced pass draws fully-opaque (or selected) occurrences; the
          // transparent instanced sub-pass (bit 3, alpha-blended) draws the rest. Discard
          // the occurrences belonging to the OTHER pass so each is drawn exactly once.
          // Lens-ghost / x-ray / compare write a low per-instance alpha into input.color.a.
          if ((uniforms.flags.x & 4u) != 0u) {
            let occOpaque = input.color.a >= 0.99 || (input.instSelected & 1u) != 0u;
            let transparentPass = (uniforms.flags.x & 8u) != 0u;
            if (transparentPass) {
              if (occOpaque) { discard; }
            } else {
              if (!occOpaque) { discard; }
            }
          }
          // Batches drawn whole: drop hidden entities (S2), and unhighlighted ones from a highlight draw (S3, entity-*-table.ts, #10264).
          if ((uniforms.flags.x & ${MESH_FLAG_ENTITY_VISIBILITY}u) != 0u && !entityVisible(input.sectionEntityId)) { discard; }
          if (!highlightKeeps(uniforms.flags, input.sectionEntityId)) { discard; }
          // Section plane / clip box (mesh-uniforms.wgsl.ts, shared with the
          // selection mask so an outline is cut where its surface is).
          if (sectionClipped(fragmentPos, input.sectionEntityId)) { discard; }
          ${FRAGMENT_DISCARDS_END}

          // Compute normal via derivative-based flat shading.
          //
          // Industry-standard solution for BIM/CAD viewers — what
          // Three.js (material.flatShading = true), Autodesk Forge,
          // Speckle, and xeokit all do for opaque surfaces. Rationale:
          //
          //   * BIM geometry is overwhelmingly flat surfaces (walls,
          //     slabs, roofs, beams), and CSG operations (opening
          //     subtraction, layer slicing) emit those surfaces as
          //     dense strips of coplanar triangles. Per-vertex normal
          //     averaging gives a SLIGHTLY-different normal at each
          //     vertex due to f32 noise from boolean output; the
          //     boundary between strips then reads as a visible darker/
          //     brighter scar line — the horizontal striations on
          //     walls, stripes on roofs, visible triangulation reports
          //     across every CSG kernel we have tried (legacy BSP,
          //     Manifold).
          //   * cross(dpdx, dpdy) of world position evaluates to the EXACT
          //     face normal in the fragment shader. Every fragment on a flat
          //     face, across an arbitrarily fine triangulation, gets the
          //     IDENTICAL normal, so coplanar splits become invisible by
          //     construction. No CPU-side welding, smooth-grouping, or coplanar-face merging
          //     fixes the symptom as cleanly.
          //
          // Trade-off: genuinely curved surfaces (cylinder tessellations, BSpline
          // approximations) shade with visible facets. For BIM that's acceptable:
          // curved surfaces are < 5 % of typical model triangle count and the faceting
          // matches CAD-tool (Revit, ArchiCAD) on-screen behaviour at default quality.
          //
          // We still fall back to the vertex normal when derivatives are unavailable
          // (dpdx / dpdy collapse to zero: practically never on real geometry).
          let faceN = cross(dpdx(fragmentPos), dpdy(fragmentPos));
          let fLen2 = dot(faceN, faceN);
          let lod1Face = input.leadNormal.w > 1.5;
          let vN = select(input.normal, input.leadNormal.xyz, input.leadNormal.w > 0.5 && !lod1Face); // the vertex normal
          var N: vec3<f32>;
          if (fLen2 > 1e-10) {
            N = faceN * inverseSqrt(fLen2);
          } else {
            // Degenerate derivative: fall back to the vertex normal if populated, else +Y.
            N = vN;
            let nLen2 = dot(N, N);
            if (nLen2 > 1e-6) {
              N = N * inverseSqrt(nLen2);
            } else {
              N = vec3<f32>(0.0, 1.0, 0.0);
            }
          }

          // Orient N: its DIRECTION is exact on coplanar strips (the scar-line fix), but its
          // SIGN flips per quad at grazing angles (diagonal bands on flat walls/slabs), so the
          // quad-noise-free vertex normal orients it, unless missing or near-perpendicular.
          // A LOD1 face's vertex normals are other faces' (clustering moved its corners: a thin
          // slab's top took its underside's and read dark from above), so it uses the view:
          // cross(dpdx, dpdy) points away from the eye on every visible face.
          let alignDot = dot(N, vN);
          if (lod1Face && fLen2 > 1e-10) { N = -N; }
          else if (alignDot * alignDot > 0.03 * dot(vN, vN)) { N = N * sign(alignDot); }

          // Lighting environment — sun/hemisphere/exposure come from the
          // global env uniform. The fill follows the sun (it bounces in from
          // the opposite side); the rim stays fixed in world space as a
          // stylistic shaping light.
          let sunLight = env.sunDirection;
          // Horizontal mirror of the sun, lifted slightly. An overhead sun
          // leaves (0, 0.25, 0), which normalizes to straight up.
          let fillLight = normalize(vec3<f32>(-sunLight.x, 0.25, -sunLight.z));
          let rimLight = normalize(vec3<f32>(0.0, 0.2, -1.0));  // Rim light for edge definition

          // Hemisphere ambient. This, not the sun, keeps faces turned away
          // from the sun readable (I-beam webs and flange undersides, #5382).
          var ambient = diffuseIrradiance(N, mix(env.groundColor, env.skyColor, N.y * 0.5 + 0.5)) * env.ambientIntensity;

          // HDR_DAYLIGHT
          // One-sided sun, so a building has a lit side and a shaded side.
          // sunSoftness is the diffuse wrap (env uniform): 0 = crisp
          // terminator (hard shadows), larger = softer wrap-around (overcast).
          let NdotL = dot(N, sunLight);
          let wrap = env.sunSoftness;
          let diffuseSun = max((NdotL + wrap) / (1.0 + wrap), 0.0) * env.sunIntensity;

          // Fill light, one-sided like the sun.
          let NdotFill = max(dot(N, fillLight), 0.0);
          let diffuseFill = NdotFill * env.fillIntensity;

          // Rim light for edge definition
          let NdotRim = max(dot(N, rimLight), 0.0);
          let rim = pow(NdotRim, 4.0) * env.rimIntensity;

          // The authored colour is display-referred sRGB; light it in linear.
          // (textured.wgsl.ts anchors on the first line to multiply in the texel.)
          var baseColor = input.color.rgb;
          baseColor = srgbToLinear(baseColor);

          // Combine all lighting. Only the DIRECT sun term is occluded by cast
          // shadows (#2670); ambient/fill/rim are indirect and stay unshadowed.
          // Exposure scales the light, so the selection shade below and every
          // later stage see one exposed irradiance.
          let sunShadow = sunShadowFactor(input.eyePos, N, input.position.xy);
          let lightTerm = ambient + env.sunColor * (diffuseSun * sunShadow) + vec3<f32>(diffuseFill + rim);
          let irradiance = lightTerm * (env.exposure * IRRADIANCE_CALIBRATION);
          var color = baseColor * irradiance;

          // flags.x bit 0 (value 1) = isSelected → selection highlight, forced opaque.
          // bit 1 (value 2) = isOverlay → legacy overlay pipeline callers;
          // preserve alpha and skip specular for their blended draw.
          // Selected via the per-draw flag (flat path) OR the per-occurrence flag
          // (instanced path — vs_instanced reads it from the instance buffer).
          let isSelected = ((uniforms.flags.x & 1u) == 1u) || ((input.instSelected & 1u) == 1u);
          let isOverlay = (uniforms.flags.x & 2u) == 2u;

          // Selection highlight — a blue albedo RE-LIT by the scene lighting.
          //
          // We override the material albedo with selection-blue and re-light
          // it with the SAME lightTerm used for unselected surfaces, then
          // skip the view-dependent (specular) term below. Two requirements
          // are in tension and this satisfies both:
          //
          //   * No base-material bleed-through. The old fresnel-glow mix left
          //     ~80 % of the lit object colour visible at face centres (the
          //     green-site / red-roof wash-out). Here the base colour never
          //     enters the result — only lightTerm (geometry/light, colour-
          //     independent) modulates the constant blue albedo.
          //   * Facet/crease structure must survive. A single FLAT colour
          //     (the previous fix) collapsed every face to the same blue, so
          //     internal edges — which read as the per-face shading STEP, not
          //     just the faint screen-space edge line — disappeared on
          //     selection. Re-lighting keeps that per-face brightness step, so
          //     creases read on the highlight exactly as they do unselected.
          //
          // The luminance of the exposed irradiance is used as a multiplicative
          // gain (which preserves the per-face brightness RATIOS, so creases
          // read as strongly as on the unselected surface). The calibration
          // puts a sunlit face at 1.0, i.e. full selection-blue, and the
          // floor/ceiling clamp keeps shadowed faces only dimmed and bright
          // scenes from washing out.
          if (isSelected) {
            let shadeLum = dot(irradiance, vec3<f32>(0.299, 0.587, 0.114));
            let shade = clamp(shadeLum, 0.45, 1.2);
            // selectionColor is already linear-light (set by Renderer.setOverlayTheme
            // from the app theme, #5484) — no srgbToLinear here, unlike the constant
            // it replaces.
            color = selectionColor.rgb * shade;
          }

          // Public getOverlayPipeline() callers can still use the emphasized
          // overlay bit even though internal colour overrides now use a table.
          let emphasizedOverlay = isOverlay && (uniforms.flags.x & 32u) != 0u;
          if (emphasizedOverlay) {
            let facet = 0.85 + 0.15 * abs(dot(N, normalize(vec3<f32>(0.3, 1.0, 0.2))));
            color = baseColor * facet;
          }

          // Selected objects and emphasized overlays draw fully opaque.
          // HDR uses the spare ID alpha channel for opaque surface roughness.
          // Leave fades, glass without depth, overlays and selection out of SSR.
          var reflectionRoughness = 1.0;
          var finalAlpha = select(input.color.a, 1.0, isSelected || emphasizedOverlay);

          // Specular (#5386; specular.wgsl.ts), after the diffuse above. Not
          // on the selection highlight or legacy overlay (it would wash out
          // their colours); a table override is composited without it below. The
          // sun lobe is scaled exactly like the diffuse sun term, and both
          // terms like irradiance, so a preset's highlights and diffuse move together.
          if (!isSelected && !isOverlay) {
            // Glass is an authored translucent material (mesh-material.ts
            // also gives it its smooth roughness). An X-Ray or compare fade
            // only lowers the alpha and stays a fade. Instanced occurrences
            // are never authored translucent: prepareInstancedRender routes
            // those to the flat path, so the per-pass lane is ignored there.
            let instancedPass = (uniforms.flags.x & 4u) != 0u;
            let translucent = finalAlpha < 0.99;
            let glass = translucent && uniforms.transmission.x > 0.5 && !instancedPass;
            // #5984: an instanced occurrence's own authored finish rides its
            // flags lane (instanced-render.ts packInstanceFinish); the pass's
            // uniform row is the shared default.
            var metallicRoughness = vec2<f32>(uniforms.metallicRoughness.x, uniforms.metallicRoughness.y);
            if (instancedPass && (input.instSelected & 4u) != 0u) {
              metallicRoughness.x = f32((input.instSelected >> 16u) & 255u) / 255.0;
            }
            if (instancedPass && (input.instSelected & 8u) != 0u) {
              metallicRoughness.y = f32((input.instSelected >> 24u) & 255u) / 255.0;
            }
            let metallic = clamp(metallicRoughness.x, 0.0, 1.0);
            if (!translucent) { reflectionRoughness = metallicRoughness.y; }
            let spec = surfaceSpecular(
              N,
              normalize(-input.eyePos),
              baseColor,
              metallic,
              metallicRoughness.y,
              env.sunColor * (env.sunIntensity * sunShadow),
            );
            // What the lobe reflects is not there to diffuse; a metal has no
            // diffuse at all.
            let diffuse = color * (1.0 - spec.reflectance) * (1.0 - metallic);
            let reflected = spec.light * (env.exposure * IRRADIANCE_CALIBRATION);
            if (translucent) {
              finalAlpha = finalAlpha * TRANSLUCENT_OPACITY_SCALE;
            }
            if (glass) {
              // The transparent pipelines blend straight alpha:
              // out = c * a + behind * (1 - a). A pane passes what is behind
              // it except what its body absorbs and its surface reflects, and
              // its reflection is not dimmed by the body's opacity, so solve
              // for (c, a). The reflectance rising at grazing angles is what
              // makes glass more opaque there; a bright sun glint raises the
              // alpha further so it is not clipped to the body's opacity.
              let body = finalAlpha;
              let reflectance = dot(spec.reflectance, vec3<f32>(0.299, 0.587, 0.114));
              let premultiplied = diffuse * body + reflected;
              let peak = max(premultiplied.r, max(premultiplied.g, premultiplied.b));
              finalAlpha = clamp(max(body + reflectance * (1.0 - body), peak), 0.0, 1.0);
              color = premultiplied / max(finalAlpha, 0.0001);
            } else {
              color = diffuse + reflected;
            }
          }

          // Hue-preserving highlight roll-off (color-transfer.wgsl.ts). No
          // contrast curve and no saturation boost: an authored colour lit at
          // unit irradiance leaves here unchanged unless it is brighter than
          // the roll-off threshold.
          color = rasterSceneColor(color);

          var out: FragmentOutput;
          out.color = vec4<f32>(color, finalAlpha);
          // Colour override from the per-entity table (#6076): only draws the renderer marks
          // (overrideParams.y): opaque ones, and transparent ones holding a user fade (#13179).
          let entityOverride = entityOverrideColor(input.entityId);
          if (entityOverride.a >= 0.0 && !isSelected) {
            out.color = paintEntityOverride(out.color, entityOverride, irradiance, N);
          }
          out.objectIdEncoded = encodeId24(input.entityId);
          if (rasterSceneLinear && entityOverride.a < 0.0) {
            out.objectIdEncoded.a = reflectionRoughness;
          }
          return out;
        }
      `;
