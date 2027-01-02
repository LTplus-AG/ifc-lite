/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { solarReviewIt } from './it/solar-review';
import type { Catalogue } from '../registry';
import { paramDefinitionIt } from './it/param-definition';
import { siteLayersIt } from './it/site-layers';
import { siteIssuesIt } from './it/site-issues';
import { noticesIt } from './it/notices';
import { editRefusalsIt } from './it/edit-refusals';
import { featureRefusalsIt } from './it/feature-refusals';
import { storageRefusalsIt } from './it/storage-refusals';
import { workflowRefusalsIt } from './it/workflow-refusals';
import { readingRefusalsIt } from './it/reading-refusals';
import { panelHintsIt } from './it/panel-hints';
import { terrainRefusalsIt } from './it/terrain-refusals';
import { exportWarningsIt } from './it/export-warnings';
import { fileOpeningIt } from './it/file-opening';
import { captureValidationRefusalsIt } from './it/capture-validation-refusals';
import { paramPanelIt } from './it/param-panel';
import { productEditorIt } from './it/product-editor';
import { ifcrenderIt } from './it/ifcrender';
import { pack01It } from './it/pack-01';
import { pack02It } from './it/pack-02';
import { appearanceWorkflowsIt } from './it/appearance-workflows';
import { pack03It } from './it/pack-03';
import { pack04It } from './it/pack-04';
import { pack05It } from './it/pack-05';
import { pack06It } from './it/pack-06';
import { pack07It } from './it/pack-07';
import { pack08It } from './it/pack-08';
import { pack09It } from './it/pack-09';
import { pack10It } from './it/pack-10';
import { pack11It } from './it/pack-11';
import { pack12It } from './it/pack-12';
import { pack13It } from './it/pack-13';
import { pack14It } from './it/pack-14';
import { pack15It } from './it/pack-15';
import { pack16It } from './it/pack-16';
import { pack17It } from './it/pack-17';
import { pack18It } from './it/pack-18';
import { pack19It } from './it/pack-19';
import { pack20It } from './it/pack-20';
import { pack21It } from './it/pack-21';
import { pack22It } from './it/pack-22';
import { pack23It } from './it/pack-23';
import { georeferencingIt } from './it/georeferencing';
import { pack24It } from './it/pack-24';
import { pack25It } from './it/pack-25';
import { pack26It } from './it/pack-26';
import { pack27It } from './it/pack-27';
import { pack28It } from './it/pack-28';
import { pack29It } from './it/pack-29';
import { pack30It } from './it/pack-30';
import { pack31It } from './it/pack-31';
import { pack32It } from './it/pack-32';
import { pack33It } from './it/pack-33';
import { pack34It } from './it/pack-34';
import { propertiesIt } from './it/properties';
import { pack35It } from './it/pack-35';
import { pack36It } from './it/pack-36';
import { pack37It } from './it/pack-37';
import { pack38It } from './it/pack-38';
import { pack39It } from './it/pack-39';
import { pack40It } from './it/pack-40';
import { pack41It } from './it/pack-41';
import { pack42It } from './it/pack-42';
import { pack43It } from './it/pack-43';
import { pack44It } from './it/pack-44';
import { sitePlanIt } from './it/site-plan';
import { pack45It } from './it/pack-45';
import { pack46It } from './it/pack-46';
import { pack47It } from './it/pack-47';
import { viewportLightingIt } from './it/viewport-lighting';
import { pack48It } from './it/pack-48';
import { pack49It } from './it/pack-49';
import { commandWordsIt } from './it/command-words';
import { storeyManagerIt } from './it/storey-manager';
import { lcaPanelIt } from './it/lca-panel';
import { costEstimateIt } from './it/cost-estimate';

export default {
  ...solarReviewIt,
  ...productEditorIt,
  ...ifcrenderIt,
  ...pack01It,
  ...pack02It,
  ...appearanceWorkflowsIt,
  ...pack03It,
  ...pack04It,
  ...pack05It,
  ...pack06It,
  ...pack07It,
  ...pack08It,
  ...pack09It,
  ...pack10It,
  ...pack11It,
  ...pack12It,
  ...pack13It,
  ...pack14It,
  ...pack15It,
  ...pack16It,
  ...pack17It,
  ...pack18It,
  ...pack19It,
  ...pack20It,
  ...pack21It,
  ...pack22It,
  ...pack23It,
  ...georeferencingIt,
  ...pack24It,
  ...pack25It,
  ...pack26It,
  ...pack27It,
  ...pack28It,
  ...pack29It,
  ...pack30It,
  ...pack31It,
  ...pack32It,
  ...pack33It,
  ...pack34It,
  ...propertiesIt,
  ...pack35It,
  ...pack36It,
  ...pack37It,
  ...pack38It,
  ...pack39It,
  ...pack40It,
  ...pack41It,
  ...pack42It,
  ...pack43It,
  ...pack44It,
  ...pack45It,
  ...sitePlanIt,
  ...pack46It,
  ...pack47It,
  ...viewportLightingIt,
  ...pack48It,
  ...pack49It,
  ...commandWordsIt,
  ...storeyManagerIt,
  ...lcaPanelIt,
  ...paramDefinitionIt,
  ...siteLayersIt,
  ...siteIssuesIt,
  ...noticesIt,
  ...editRefusalsIt,
  ...featureRefusalsIt,
  ...storageRefusalsIt,
  ...workflowRefusalsIt,
  ...readingRefusalsIt,
  ...panelHintsIt,
  ...terrainRefusalsIt,
  ...exportWarningsIt,
  ...fileOpeningIt,
  ...captureValidationRefusalsIt,
  ...paramPanelIt,
  ...costEstimateIt,
} satisfies Catalogue;
