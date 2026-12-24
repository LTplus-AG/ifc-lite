/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Where the building stands: LV95 and LN02, rotated 1.5 degrees, on the lawn by the lake in Lucerne. */
import type { Model } from './model.ts';

const PLOT = { easting: 2667176, northing: 1211953, height: 435, rotationDeg: 1.5 };

export function georeference(model: Model): void {
  const angle = (PLOT.rotationDeg * Math.PI) / 180;
  model.key('georeference');
  model.creator.terrain().setGeoreferencing({
    Name: 'EPSG:2056', Description: 'CH1903+ / LV95', GeodeticDatum: 'CH1903+', VerticalDatum: 'LN02', MapProjection: 'Swiss Oblique Mercator 1995',
    Eastings: PLOT.easting, Northings: PLOT.northing, OrthogonalHeight: PLOT.height,
    XAxisAbscissa: Number(Math.cos(angle).toFixed(9)), XAxisOrdinate: Number(Math.sin(angle).toFixed(9)), Scale: 1,
  });
  // The creator names both fixed; latitude and longitude are the plot's, from LV95.
  model.later.push(({ step }) => {
    step.amend(",'Site',$,$,", ",'Lakeside plot',$,$,");
    step.amend(',.ELEMENT.,$,$,$,$,$);', ',.ELEMENT.,(47,3,18,705000),(8,19,22,71000),435.,$,$);');
    step.amend(",'Building',$,$,", ",'Terrace',$,$,");
    step.amend(',.ELEMENT.,$,$,$);', ',.ELEMENT.,435.,435.,$);');
  });
}
