/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OpenUSD `UsdPreviewSurface` material and `UsdUVTexture` shader network
 * serialization helpers for USDZ export.
 */

import { fmtUsdNum } from './usdz-stage.js';

export interface UsdMaterialSpec {
  name: string;
  diffuseLinear: [number, number, number];
  opacity: number;
  metallic: number;
  roughness: number;
  texturePath?: string;
  wrapS?: 'repeat' | 'clamp';
  wrapT?: 'repeat' | 'clamp';
  textureHasAlpha?: boolean;
}

/** Convert an sRGB channel in `[0, 1]` to linear light. */
export function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(1, Number.isFinite(c) ? c : 0));
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Emit `/World/Looks` `def Material` blocks for every resolved USDZ material. */
export function emitUsdMaterials(materials: Iterable<UsdMaterialSpec>): string[] {
  const matLines: string[] = [];
  for (const mat of materials) {
    matLines.push(
      `        def Material "${mat.name}"`,
      '        {',
      `            token outputs:surface.connect = </World/Looks/${mat.name}/Surface.outputs:surface>`,
      '',
      '            def Shader "Surface"',
      '            {',
      '                uniform token info:id = "UsdPreviewSurface"',
    );
    if (mat.texturePath) {
      matLines.push(`                color3f inputs:diffuseColor.connect = </World/Looks/${mat.name}/DiffuseTexture.outputs:rgb>`);
      if (mat.textureHasAlpha) {
        matLines.push(`                float inputs:opacity.connect = </World/Looks/${mat.name}/DiffuseTexture.outputs:a>`);
        if (mat.opacity >= 0.99) {
          matLines.push('                float inputs:opacityThreshold = 0.01');
        }
      } else {
        matLines.push(`                float inputs:opacity = ${fmtUsdNum(mat.opacity)}`);
      }
    } else {
      matLines.push(
        `                color3f inputs:diffuseColor = (${fmtUsdNum(mat.diffuseLinear[0])}, ${fmtUsdNum(mat.diffuseLinear[1])}, ${fmtUsdNum(mat.diffuseLinear[2])})`,
        `                float inputs:opacity = ${fmtUsdNum(mat.opacity)}`,
      );
    }
    matLines.push(
      `                float inputs:metallic = ${fmtUsdNum(mat.metallic)}`,
      `                float inputs:roughness = ${fmtUsdNum(mat.roughness)}`,
      '                token outputs:surface',
      '            }',
    );
    if (mat.texturePath) {
      const [sr, sg, sb] = mat.diffuseLinear;
      const sa = mat.textureHasAlpha ? mat.opacity : 1;
      const needsScale =
        Math.abs(sr - 1) > 1e-4 || Math.abs(sg - 1) > 1e-4 || Math.abs(sb - 1) > 1e-4 || Math.abs(sa - 1) > 1e-4;
      matLines.push(
        '', '            def Shader "STReader"', '            {',
        '                uniform token info:id = "UsdPrimvarReader_float2"',
        '                string inputs:varname = "st"',
        '                float2 outputs:result',
        '            }', '', '            def Shader "DiffuseTexture"', '            {',
        '                uniform token info:id = "UsdUVTexture"',
        `                asset inputs:file = @${mat.texturePath}@`,
        ...(needsScale ? [`                float4 inputs:scale = (${fmtUsdNum(sr)}, ${fmtUsdNum(sg)}, ${fmtUsdNum(sb)}, ${fmtUsdNum(sa)})`] : []),
        `                float2 inputs:st.connect = </World/Looks/${mat.name}/STReader.outputs:result>`,
        `                token inputs:wrapS = "${mat.wrapS ?? 'repeat'}"`,
        `                token inputs:wrapT = "${mat.wrapT ?? 'repeat'}"`,
        '                token inputs:sourceColorSpace = "sRGB"',
        '                float3 outputs:rgb', '                float outputs:a', '            }',
      );
    }
    matLines.push('        }', '');
  }
  return matLines;
}
