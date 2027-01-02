/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import type { Command } from './commandPaletteSearch';

interface Source {
  commands: readonly Command[];
  run: (command: Command) => void;
}

// Keep command closures inside their viewer, including when panels open in another window.
const Demand = createContext(false);
const Request = createContext<((active: boolean) => void) | null>(null);
const Publish = createContext<((source: Source | null) => void) | null>(null);
const Suggestions = createContext<Source | null>(null);

export function InlineCommandProvider({ children }: { children: ReactNode }) {
  const [requested, request] = useState(false);
  const [source, publish] = useState<Source | null>(null);
  return (
    <Demand.Provider value={requested}>
      <Request.Provider value={request}>
        <Publish.Provider value={publish}>
          <Suggestions.Provider value={source}>{children}</Suggestions.Provider>
        </Publish.Provider>
      </Request.Provider>
    </Demand.Provider>
  );
}

export const useInlineCommandDemand = () => useContext(Demand);

// A part name alone must not load the command palette and extension runtime.
export function useInlineCommands(matched: boolean) {
  const request = useContext(Request);
  useLayoutEffect(() => {
    if (!matched || !request) return;
    request(true);
    return () => request(false);
  }, [matched, request]);
  return useContext(Suggestions);
}

export function usePublishInlineCommands(active: boolean, commands: readonly Command[], run: Source['run']) {
  const publish = useContext(Publish);
  useLayoutEffect(() => {
    if (!active || !publish) return;
    publish({ commands, run });
    return () => publish(null);
  }, [active, commands, publish, run]);
}
