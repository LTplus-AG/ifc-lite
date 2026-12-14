// SPDX-License-Identifier: MPL-2.0
import { create } from 'zustand';

// A panel can disappear during an asynchronous replacement. Keep the last
// committed bytes in this tab until the user explicitly discards them.
export const useProductCopies = /* @__PURE__ */ create<string[]>(() => []);
export function retainProductCopy(file: string) {
  useProductCopies.setState(all => all.includes(file) ? all : [...all, file], true);
}
export function discardProductCopy(file: string) {
  useProductCopies.setState(all => all.filter(item => item !== file), true);
}
