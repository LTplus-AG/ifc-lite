/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useRef } from 'react';

/** Check at completion before acting on a deferred command or file read. */
export function useMountedRef() {
  const mounted = useRef(true);
  useEffect(() => {
    // StrictMode can replay setup after cleanup with the same ref.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}
