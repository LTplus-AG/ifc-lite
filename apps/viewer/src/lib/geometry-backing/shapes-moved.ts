/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads of the stored shapes that take longer than the shapes stand still (#14895). */

import { GeometryUnavailableError } from './geometry-readback';
import { stillInPlace, type StoredHeight, type StoredPlacement } from './stored-placement';

export class StaleGeometryGenerationError extends Error {
  constructor(message = 'The backed geometry generation was replaced while it was read') {
    super(message);
    this.name = 'StaleGeometryGenerationError';
  }
}

/** Shapes were moved, or the storeys switched, during a read: what it has read so far stands elsewhere now. */
export class ShapesMovedError extends StaleGeometryGenerationError {
  constructor() {
    super('The shapes were moved while they were read');
    this.name = 'ShapesMovedError';
  }
}

export const MOVED_ATTEMPTS = 5;

/**
 * What `read` gives while no stored shape moves. It is started again if one did, so its result never holds shapes from
 * two states, and ends in an error if they do not come to rest. `drop` is told of a result that is not used.
 */
export async function readWhileInPlace<T>(
  placements: () => Iterable<StoredPlacement | undefined>, height: StoredHeight, read: () => Promise<T>, drop: (result: T) => void = () => {},
): Promise<T> {
  for (let attempt = 0; attempt < MOVED_ATTEMPTS; attempt++) {
    const inPlace = stillInPlace(placements(), height);
    try {
      const result = await read();
      if (inPlace()) return result;
      drop(result);
    } catch (error) {
      if (!(error instanceof ShapesMovedError)) throw error;
    }
  }
  throw new GeometryUnavailableError('The shapes were moved during every attempt to read them. Try again when they stand still');
}
