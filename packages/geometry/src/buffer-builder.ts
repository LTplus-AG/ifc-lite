/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Buffer builder - creates GPU-ready interleaved vertex buffers
 */

import type { MeshData } from './types.js';

export interface BufferResult {
  meshes: MeshData[];
  totalTriangles: number;
  totalVertices: number;
}

export class BufferBuilder {
  /**
   * Build interleaved vertex buffer from mesh data
   * Format: [x,y,z,nx,ny,nz] per vertex
   */
  buildInterleavedBuffer(mesh: MeshData): Float32Array {
    const positions = mesh.positions;
    const normals = mesh.normals;
    const posLen = positions.length;
    const vertexCount = posLen / 3;
    const buffer = new Float32Array(vertexCount * 6); // 6 floats per vertex (pos + normal)

    for (let p = 0, b = 0; p < posLen; p += 3, b += 6) {
      buffer[b] = positions[p];
      buffer[b + 1] = positions[p + 1];
      buffer[b + 2] = positions[p + 2];
      buffer[b + 3] = normals[p];
      buffer[b + 4] = normals[p + 1];
      buffer[b + 5] = normals[p + 2];
    }

    return buffer;
  }

  /**
   * Process all meshes and build GPU-ready buffers
   */
  processMeshes(meshes: MeshData[]): BufferResult {
    let totalTriangles = 0;
    let totalVertices = 0;

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      totalTriangles += mesh.indices.length / 3;
      totalVertices += mesh.positions.length / 3;
    }

    return {
      meshes,
      totalTriangles,
      totalVertices,
    };
  }
}
