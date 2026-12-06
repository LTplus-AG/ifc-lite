/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy runtime host that mounts the canonical `useIfcLoader` + `useIfcFederation`
 * hooks (and placement-edit's source-attribute wiring) on first model load or
 * `?model=`/`?processed=` autoload so cold empty boot does not eagerly pull the
 * parser, WASM bindings, geometry processor, cache, jszip, or proj4.
 */

import '@/lib/placement-edit.boot';
import '@/lib/model-placement/persistence';
import { useLayoutEffect } from 'react';
import { useIfcLoader } from './useIfcLoader.js';
import { useIfcFederation } from './useIfcFederation.js';
import { publishIfcLoaderRuntime } from './ifcLoaderBridge.js';

export function IfcLoaderRuntimeActive(): null {
  const loader = useIfcLoader();
  const federation = useIfcFederation(loader.loadFile, loader.loadProcessedModel);

  useLayoutEffect(() => {
    publishIfcLoaderRuntime({ loader, federation });
  }, [loader, federation]);

  useLayoutEffect(() => () => {
    publishIfcLoaderRuntime(null);
  }, []);

  return null;
}

export default IfcLoaderRuntimeActive;
