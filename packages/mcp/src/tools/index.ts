/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ToolRegistry } from './types.js';
import { discoveryTools } from './discovery.js';
import { queryTools } from './query-tools.js';
import { geometryTools } from './geometry.js';
import { clashTools } from './clash.js';
import { validationTools } from './validation.js';
import { checkRulesTools } from './check-rules.js';
import { reviewFindingsTools } from './review-findings.js';
import { mutationTools } from './mutate.js';
import { bcfTools } from './bcf.js';
import { bcfPublicationTools } from './bcf-publication.js';
import { bsddTools } from './bsdd.js';
import { diffTools } from './diff.js';
import { modelHealthTools } from './model-health.js';
import { doorTopologyTool } from './door-topology.js';
import { exportTools } from './export.js';
import { viewerTools } from './viewer.js';
import { draftLayerTools } from './layer.js';
import { layerReviewTools } from './layer-review.js';
import { costTools } from './cost.js';
import { structuralTools } from './structural.js';
import { flowTools } from './flow.js';
import { idsAuthoringTools } from './ids-authoring.js';
import { idsAuthoringModelTools } from './ids-authoring-model.js';
import { presentationTools } from './presentation.js';
import { surfaceAction, viewerSelect } from './surface-action.js';
import { idsSchemaTools } from './ids-schema.js';
import { scriptTools } from './script-run.js';
import { transformTools } from './transform.js';

/** Agent draft-layer family (06-agents.md): draft lifecycle + review loop. */
export const layerTools = [...draftLayerTools, ...layerReviewTools];

export { ToolRegistry } from './types.js';
export type { Tool } from './types.js';

export {
  discoveryTools,
  queryTools,
  geometryTools,
  clashTools,
  validationTools,
  checkRulesTools,
  mutationTools,
  bcfTools,
  bsddTools,
  diffTools,
  exportTools,
  modelHealthTools,
  [doorTopologyTool],
  viewerTools,
  costTools,
  structuralTools,
  flowTools,
  idsAuthoringTools,
  idsAuthoringModelTools,
  idsSchemaTools,
};
export { resetLayerWorkspace, getLayerWorkspace, disposeLayerWorkspace } from './layer-store.js';

/**
 * Build a ToolRegistry pre-loaded with every tool ifc-lite-mcp ships in v0.1.
 * Callers can pass through to `MCPServerOptions.tools`, or filter by category
 * for narrower deployments (e.g. read-only public mirror).
 */
export function buildDefaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerAll(discoveryTools);
  registry.registerAll(queryTools);
  registry.registerAll(geometryTools);
  registry.registerAll(clashTools);
  registry.registerAll(validationTools);
  registry.registerAll(checkRulesTools);
  registry.registerAll(reviewFindingsTools);
  registry.registerAll(mutationTools);
  registry.registerAll(bcfTools);
  registry.registerAll(bcfPublicationTools);
  registry.registerAll(bsddTools);
  registry.registerAll(diffTools);
  registry.registerAll(exportTools);
  registry.registerAll(modelHealthTools);
  registry.register(doorTopologyTool);
  registry.registerAll(viewerTools);
  registry.registerAll(costTools);
  registry.registerAll(structuralTools);
  registry.registerAll(flowTools);
  registry.registerAll(idsAuthoringTools);
  registry.registerAll(idsAuthoringModelTools);
  registry.registerAll(idsSchemaTools);
  registry.registerAll(layerTools);
  registry.registerAll(presentationTools);
  registry.registerAll(scriptTools);
  registry.registerAll(transformTools);
  registry.register(surfaceAction);
  registry.register(viewerSelect);
  return registry;
}
