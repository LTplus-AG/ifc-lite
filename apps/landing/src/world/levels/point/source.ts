/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which file stops `point` and `bits` show: terrace.ifc, or one the visitor opened. Both stops always show the same. */
import type { LevelContext } from '../../contract.js';
import { readField, type Field } from './field.js';

/** A file the visitor opened, with the light of its die painted ahead by the worker. */
export interface OwnPicture { field: Field; paint: Uint8Array }

export interface Shown {
  field: Field;
  /** Set for the visitor's file only. */
  own: OwnPicture | null;
}

let own: OwnPicture | null = null;
const listeners = new Set<() => void>();

/** Null brings terrace.ifc back. */
export function setOwn(next: OwnPicture | null): void {
  if (own === next) return;
  own = next;
  for (const tell of listeners) tell();
}

const current = async (context: LevelContext): Promise<Shown> => (own ? { field: own.field, own } : { field: await readField(context), own });

export interface Source {
  shown: Shown;
  /** Calls `change` whenever another file is to be shown, until the returned function is called. */
  follow(change: (next: Shown) => void): () => void;
}

/** What to show now. The visitor may choose another file while a level still loads, so `follow` catches up first. */
export async function openSource(context: LevelContext): Promise<Source> {
  const shown = await current(context);
  return {
    shown,
    follow(change) {
      let last = shown.own;
      let gone = false;
      const show = (next: Shown): void => {
        // Reading terrace.ifc again takes a moment, and another file may have been opened meanwhile.
        if (gone || next.own !== own || next.own === last) return;
        last = next.own;
        change(next);
        context.invalidate();
      };
      const tell = (): void => {
        if (own) show({ field: own.field, own });
        else current(context).then(show, (error: unknown) => {
          if (!context.signal.aborted && !gone) console.error('terrace.ifc did not come back:', error);
        });
      };
      listeners.add(tell);
      if (own !== last) tell();
      return () => {
        gone = true;
        listeners.delete(tell);
      };
    },
  };
}
