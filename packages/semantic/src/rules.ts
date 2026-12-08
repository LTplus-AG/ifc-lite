/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded SHACL-to-SPARQL compiler and metered WebAssembly rule runner.
 *
 * Published on the dedicated `@ifc-lite/semantic/rules` subpath so the
 * compiler and Wasm loader stay completely out of eager viewer bundles.
 */

export { compileShaclShapes } from './shacl-compiler.js';
export type { CompiledShaclCheck, CompiledShaclProgram } from './shacl-compiler.js';
export { evaluateSemanticRules, setCompiledSemanticWasmModule } from './rule-runner.js';
export type { SemanticRuleEvalOptions } from './rule-runner.js';
