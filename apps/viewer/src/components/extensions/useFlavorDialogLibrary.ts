/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useChanged } from '@/hooks/useChanged';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Flavor } from '@ifc-lite/extensions';
import type { ExtensionHostService } from '@/services/extensions/host';

type ReadPhase = 'loading' | 'ready' | 'unavailable';
export function useFlavorDialogLibrary(host: ExtensionHostService, open: boolean) {
  const current = useRef({ host, open });
  useLayoutEffect(() => { current.current = { host, open }; }, [host, open]);
  const sequence = useRef(0);
  const [library, setLibrary] = useState<{ host: ExtensionHostService; flavors: Flavor[]; activeId?: string; phase: ReadPhase }>({ host, flavors: [], phase: 'loading' });
  if (useChanged([host, open]) && open) setLibrary({ host, flavors: [], phase: 'loading' });
  const load = useCallback(() => {
    const request = ++sequence.current;
    const wanted = () => current.current.host === host && current.current.open && request === sequence.current;
    return Promise.all([host.flavors.list(), host.flavors.getActive()]).then(([flavors, active]) => {
      if (wanted()) setLibrary({ host, flavors, activeId: active?.id, phase: 'ready' });
    }, error => {
      console.warn('[Profiles] Native profile library could not be read', error);
      if (wanted()) setLibrary(previous => ({ ...previous, host, phase: 'unavailable' }));
    });
  }, [host]);
  const refresh = useCallback(() => {
    if (current.current.host !== host || !current.current.open) return Promise.resolve();
    setLibrary(previous => ({ ...previous, phase: 'loading' }));
    return load();
  }, [host, load]);
  useEffect(() => {
    if (!open) return;
    void load();
    const off = host.flavors.onChange(() => void refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a request counter, not a DOM node: cleanup must bump its latest value to retire the newest load
    return () => { sequence.current++; off(); };
  }, [host, open, load, refresh]);
  return { ...(library.host === host ? library : { flavors: [], activeId: undefined, phase: 'loading' as const }), refresh };
}
