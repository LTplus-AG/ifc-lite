/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish } from '../registry';
import { section2dEn } from './section-2d.en';
import { drawingUnderlayEn } from './drawing-underlay.en';
import { alignmentSectionEn } from './alignment-section.en';

import { sheetsPdfEn } from './sheets-pdf.en';

registerEnglish({ ...section2dEn, ...drawingUnderlayEn, ...alignmentSectionEn, ...sheetsPdfEn });
