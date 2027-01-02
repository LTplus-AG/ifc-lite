/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { solarReviewDe } from './de/solar-review';
import type { Catalogue } from '../registry';
import { paramDefinitionDe } from './de/param-definition';
import { siteLayersDe } from './de/site-layers';
import { siteIssuesDe } from './de/site-issues';
import { noticesDe } from './de/notices';
import { editRefusalsDe } from './de/edit-refusals';
import { featureRefusalsDe } from './de/feature-refusals';
import { storageRefusalsDe } from './de/storage-refusals';
import { workflowRefusalsDe } from './de/workflow-refusals';
import { readingRefusalsDe } from './de/reading-refusals';
import { panelHintsDe } from './de/panel-hints';
import { terrainRefusalsDe } from './de/terrain-refusals';
import { exportWarningsDe } from './de/export-warnings';
import { fileOpeningDe } from './de/file-opening';
import { captureValidationRefusalsDe } from './de/capture-validation-refusals';
import { paramPanelDe } from './de/param-panel';
import { productEditorDe } from './de/product-editor';
import { ifcrenderDe } from './de/ifcrender';
import { pack01De } from './de/pack-01';
import { pack02De } from './de/pack-02';
import { appearanceWorkflowsDe } from './de/appearance-workflows';
import { pack03De } from './de/pack-03';
import { pack04De } from './de/pack-04';
import { pack05De } from './de/pack-05';
import { pack06De } from './de/pack-06';
import { pack07De } from './de/pack-07';
import { pack08De } from './de/pack-08';
import { pack09De } from './de/pack-09';
import { pack10De } from './de/pack-10';
import { pack11De } from './de/pack-11';
import { pack12De } from './de/pack-12';
import { pack13De } from './de/pack-13';
import { pack14De } from './de/pack-14';
import { pack15De } from './de/pack-15';
import { pack16De } from './de/pack-16';
import { pack17De } from './de/pack-17';
import { pack18De } from './de/pack-18';
import { pack19De } from './de/pack-19';
import { pack20De } from './de/pack-20';
import { georeferencingDe } from './de/georeferencing';
import { pack21De } from './de/pack-21';
import { pack22De } from './de/pack-22';
import { pack23De } from './de/pack-23';
import { pack24De } from './de/pack-24';
import { pack25De } from './de/pack-25';
import { pack26De } from './de/pack-26';
import { pack27De } from './de/pack-27';
import { pack28De } from './de/pack-28';
import { pack29De } from './de/pack-29';
import { propertiesDe } from './de/properties';
import { pack30De } from './de/pack-30';
import { pack31De } from './de/pack-31';
import { pack32De } from './de/pack-32';
import { pack33De } from './de/pack-33';
import { pack34De } from './de/pack-34';
import { pack35De } from './de/pack-35';
import { pack36De } from './de/pack-36';
import { pack37De } from './de/pack-37';
import { pack38De } from './de/pack-38';
import { pack39De } from './de/pack-39';
import { commandWordsDe } from './de/command-words';
import { storeyManagerDe } from './de/storey-manager';
import { lcaPanelDe } from './de/lca-panel';
import { pack40De } from './de/pack-40';
import { sitePlanDe } from './de/site-plan';
import { pack41De } from './de/pack-41';
import { pack42De } from './de/pack-42';
import { viewportLightingDe } from './de/viewport-lighting';
import { pack43De } from './de/pack-43';
import { costEstimateDe } from './de/cost-estimate';

export default {
  ...solarReviewDe,
  ...productEditorDe,
  ...ifcrenderDe,
  ...pack01De,
  ...pack02De,
  ...appearanceWorkflowsDe,
  ...pack03De,
  ...pack04De,
  ...pack05De,
  ...pack06De,
  ...pack07De,
  ...pack08De,
  ...pack09De,
  ...pack10De,
  ...pack11De,
  ...pack12De,
  ...pack13De,
  ...pack14De,
  ...pack15De,
  ...pack16De,
  ...pack17De,
  ...pack18De,
  ...pack19De,
  ...pack20De,
  ...georeferencingDe,
  ...pack21De,
  ...pack22De,
  ...pack23De,
  ...pack24De,
  ...pack25De,
  ...pack26De,
  ...pack27De,
  ...pack28De,
  ...pack29De,
  ...propertiesDe,
  ...pack30De,
  ...pack31De,
  ...pack32De,
  ...pack33De,
  ...pack34De,
  ...pack35De,
  ...pack36De,
  ...pack37De,
  ...pack38De,
  ...pack39De,
  ...commandWordsDe,
  ...storeyManagerDe,
  ...lcaPanelDe,
  ...pack40De,
  ...sitePlanDe,
  ...pack41De,
  ...pack42De,
  ...viewportLightingDe,
  ...pack43De,
  ...paramDefinitionDe,
  ...siteLayersDe,
  ...siteIssuesDe,
  ...noticesDe,
  ...editRefusalsDe,
  ...featureRefusalsDe,
  ...storageRefusalsDe,
  ...workflowRefusalsDe,
  ...readingRefusalsDe,
  ...panelHintsDe,
  ...terrainRefusalsDe,
  ...exportWarningsDe,
  ...fileOpeningDe,
  ...captureValidationRefusalsDe,
  ...paramPanelDe,
  ...costEstimateDe,
} satisfies Catalogue;
