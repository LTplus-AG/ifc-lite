// SPDX-License-Identifier: MPL-2.0

// Node uses the eager solver. Keep this entry free of solver imports because
// the authoring slice checks readiness and the solver imports the store (#15455).
// Vite maps both this entry and the pointer entry to the same lazy module.
export function isSnapSolveLoaded(): boolean { return true; }

export function hydrateSnapSolve(): Promise<void> {
  return Promise.resolve();
}
