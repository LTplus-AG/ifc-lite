/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Callback-ref helper that focuses an element once when it mounts, replacing
 * JSX `autoFocus` without adding a `useEffect` call.
 */

import { useCallback, useRef, type RefCallback, type RefObject } from 'react';

export function useMountFocus<T extends HTMLElement = HTMLInputElement>(
  externalRef?: RefObject<T | null>,
): RefCallback<T> {
  const focusedRef = useRef(false);
  return useCallback(
    (node: T | null) => {
      if (externalRef) externalRef.current = node;
      if (node && !focusedRef.current) {
        focusedRef.current = true;
        node.focus();
      } else if (!node) {
        focusedRef.current = false;
      }
    },
    [externalRef],
  );
}
