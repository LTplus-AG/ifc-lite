/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-safe glTF Gaussian splat (`KHR_gaussian_splatting`) refusal codes (#14777).
 * English strings stay here for logs, scripts and tests; the main thread translates
 * them in `gaussianRefusals.ts` without bundling any catalogue into the decode worker.
 */

export type GltfSplatFailureParams = Readonly<Record<string, string | number>>;

export const GLTF_SPLAT_FAILURE = {
  headerTooLarge: 'the GLB header declares {declared} bytes but the file has {size}.',
  headerBeforeJson: 'the GLB header declares {declared} bytes, which ends before its JSON chunk.',
  binPastFile: 'the BIN chunk extends past the file.',
  spzUnsupported: 'SPZ compression ({extension}) is not supported.',
  unsupportedExtension: 'the file requires the unsupported extension {value}.',
  multiplePrimitives: 'the file has {count} splat primitives; one is supported.',
  malformedExtension: 'the extension object is malformed.',
  primitiveMode: 'the primitive mode must be POINTS (0).',
  missingKernel: 'the required kernel property is missing.',
  unsupportedColorSpace: 'colorSpace {value} is not supported (srgb_rec709_display only).',
  unsupportedProjection: 'projection {value} is not supported.',
  unsupportedSortingMethod: 'sortingMethod {value} is not supported.',
  indexedPrimitive: 'indexed splat primitives are not supported.',
  morphTargets: 'morph targets are not supported.',
  noAttributes: 'the primitive has no attributes.',
  attributeCountMismatch: '{semantic} has {count} elements, POSITION has {expected}.',
  unknownAttribute: 'unknown attribute {name}.',
  missingShDc: 'the SH_DEGREE_0_COEF_0 attribute is missing.',
  incompleteSh: 'spherical harmonics degree {degree} is incomplete ({attribute} is missing).',
  bufferByteLength: 'buffer 0 has no valid byteLength.',
  bufferPastBin: 'buffer 0 declares more bytes than the BIN chunk holds.',
  missingAttribute: 'the {semantic} attribute is missing.',
  missingAccessor: '{semantic} names a missing accessor.',
  invalidAccessorCount: '{semantic} has an invalid count.',
  sparseAccessor: '{semantic} is a sparse accessor (not supported).',
  wrongAccessorType: '{semantic} must be {expected}, not {value}.',
  unsupportedComponentType: '{semantic} has an unsupported component type {value}.',
  unsupportedComponentTypeNormalized: '{semantic} has an unsupported component type {value} (normalized).',
  missingBufferView: '{semantic} names a missing bufferView.',
  externalBuffer: 'only buffers stored in the GLB BIN chunk are supported.',
  bufferViewOutside: 'the bufferView of {semantic} lies outside buffer 0.',
  invalidByteStride: 'the bufferView of {semantic} has an invalid byteStride.',
  pastBufferView: '{semantic} extends past its bufferView.',
  invalidScale: 'scale {value} at row {row} is negative or not finite.',
  invalidOpacity: 'opacity {value} at row {row} is outside [0, 1].',
  malformedList: 'the {list} list is malformed.',
  malformedSceneNodes: 'the scene nodes list is malformed.',
  malformedNodeChildren: 'the node children list is malformed.',
  missingSceneNode: 'the scene nodes list names a missing node.',
  missingChildNode: 'the node children list names a missing node.',
  nodeMatrixMalformed: 'a node matrix is malformed.',
  nodeTranslationMalformed: 'a node translation is malformed.',
  nodeRotationMalformed: 'a node rotation is malformed.',
  nodeScaleMalformed: 'a node scale is malformed.',
  sceneIndexMalformed: 'the scene index is malformed.',
  sceneMalformed: 'the scene at index {index} is malformed.',
  sceneMissing: 'the scene index {index} names a missing scene.',
  noScene: 'the file has no scene.',
  nodeVisitedTwice: 'a node is reached more than once in the scene hierarchy.',
  gpuInstancedNode: 'GPU-instanced splat nodes are not supported.',
  instanceCount: 'the splat primitive is instanced by {count} nodes of the scene; one is supported.',
  skinnedNode: 'skinned splat nodes are not supported.',
  transformNonFinite: 'the composed node transform is not finite.',
  transformNotAffine: 'the node transform is not affine.',
  transformNoLinear: 'the node transform has no linear part.',
  transformShear: 'the node transform has shear or non-uniform scale; splats are placed by uniform scale, rotation and translation only.',
  transformMirrored: 'the node transform mirrors the splats, which is not supported.',
  transformScaleRange: "the node transform's scale {scale} is outside the renderer's float32 range.",
} as const;

export type GltfSplatFailureCode = keyof typeof GLTF_SPLAT_FAILURE;

/** Describe a JSON value safely without coercing objects whose `toString` may throw. */
export function gltfShownParam(value: unknown): { value: string | number } | { valueType: string } {
  if (typeof value === 'string' || typeof value === 'number') return { value };
  return { valueType: value === null ? 'null' : typeof value };
}

export function formatGltfSplatFailure(code: GltfSplatFailureCode, params?: GltfSplatFailureParams): string {
  const body = GLTF_SPLAT_FAILURE[code].replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    if (name === 'value' && params && Object.hasOwn(params, 'valueType') && typeof params.valueType === 'string') {
      return `a value of type ${params.valueType}`;
    }
    const value = params && Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? match : String(value);
  });
  return `glTF Gaussian splats: ${body}`;
}

/** A refusal with a user-facing reason and a code that survives the worker boundary. */
export class GltfSplatError extends Error {
  constructor(readonly code: GltfSplatFailureCode, readonly params?: GltfSplatFailureParams) {
    super(formatGltfSplatFailure(code, params));
    this.name = 'GltfSplatError';
  }
}
