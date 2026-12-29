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

type Read<T> = [placements: () => Iterable<StoredPlacement | undefined>, height: StoredHeight, read: () => Promise<T>, drop?: (result: T) => void];

/** What `read` gives, or a ShapesMovedError if a stored shape moved meanwhile. For a reader whose caller starts again. */
export async function readOnceInPlace<T>(...[placements, height, read, drop]: Read<T>): Promise<T> {
  const inPlace = stillInPlace(placements(), height), result = await read();
  if (inPlace()) return result;
  drop?.(result);
  throw new ShapesMovedError();
}

/**
 * What `read` gives while no stored shape moves. It is started again if one did, so its result never holds shapes from
 * two states, and ends in an error if they do not come to rest. `drop` is told of a result that is not used. Only the
 * outermost reader may use this, or the attempts multiply.
 */
export async function readWhileInPlace<T>(...args: Read<T>): Promise<T> {
  for (let attempt = 0; attempt < MOVED_ATTEMPTS; attempt++) {
    try {
      return await readOnceInPlace(...args);
    } catch (error) {
      if (!(error instanceof ShapesMovedError)) throw error;
    }
  }
  throw new GeometryUnavailableError('The shapes were moved during every attempt to read them. Try again when they stand still');
}
