/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * English catalogues that load with their feature's chunk instead of the
 * page's first load (#6923). A feature module registers its catalogue with
 * `registerEnglish` when it is imported, before it renders; only
 * the key TYPES are referenced here, so nothing of these catalogues is
 * bundled eagerly.
 */

import type { flowReviewEn } from './catalogues/flow-review.en';
import type { retainedGeometryEn } from './catalogues/retained-geometry.en';
import type { registryEn } from './catalogues/registry.en';
import type { structuralGlyphsEn } from './catalogues/structural-glyphs.en';
import type { structuralDeriveEn } from './catalogues/structural-derive.en';
import type { agentBridgeEn } from './catalogues/agent-bridge.en';
import type { a2uiEn } from './catalogues/a2ui.en';
import type { paramDefinitionEn } from './catalogues/param-definition.en';
import type { paramPanelEn } from './catalogues/param-panel.en';
import type { editRefusalsEn } from './catalogues/edit-refusals.en';
import type { featureRefusalsEn } from './catalogues/feature-refusals.en';
import type { startupRefusalsEn } from './catalogues/startup-refusals.en';
import type { storageRefusalsEn } from './catalogues/storage-refusals.en';
import type { workflowRefusalsEn } from './catalogues/workflow-refusals.en';
import type { readingRefusalsEn } from './catalogues/reading-refusals.en';
import type { panelHintsEn } from './catalogues/panel-hints.en';
import type { terrainRefusalsEn } from './catalogues/terrain-refusals.en';
import type { exportWarningsEn } from './catalogues/export-warnings.en';
import type { fileOpeningEn } from './catalogues/file-opening.en';
import type { captureValidationRefusalsEn } from './catalogues/capture-validation-refusals.en';
import type { siteRoadsEn } from './catalogues/site-roads.en';
import type { siteIssuesEn } from './catalogues/site-issues.en';
import type { costEstimateEn } from './catalogues/cost-estimate.en';

export type LazyTranslationKey = keyof typeof flowReviewEn | keyof typeof retainedGeometryEn | keyof typeof registryEn | keyof typeof structuralGlyphsEn | keyof typeof structuralDeriveEn | keyof typeof agentBridgeEn | keyof typeof a2uiEn | keyof typeof paramDefinitionEn | keyof typeof paramPanelEn | keyof typeof editRefusalsEn | keyof typeof featureRefusalsEn | keyof typeof startupRefusalsEn | keyof typeof storageRefusalsEn | keyof typeof workflowRefusalsEn | keyof typeof readingRefusalsEn | keyof typeof panelHintsEn | keyof typeof terrainRefusalsEn | keyof typeof exportWarningsEn | keyof typeof fileOpeningEn | keyof typeof captureValidationRefusalsEn | keyof typeof siteRoadsEn | keyof typeof siteIssuesEn | keyof typeof costEstimateEn;

