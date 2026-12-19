// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Adapters retain the canonical numeric engines and never infer a geographic frame.
use super::{CorridorAxis, CorridorPoint};
use ifc_lite_landxml::{alignment::{LandXmlAlignment, LandXmlAlignmentPrimitive}, LandXmlUnits};

pub struct LandXmlCorridorAxis<'a> {
    alignment: &'a LandXmlAlignment,
    scale: f64,
    boundaries: Vec<f64>,
}
impl<'a> LandXmlCorridorAxis<'a> {
    pub fn new(alignment: &'a LandXmlAlignment, units: Option<&LandXmlUnits>) -> Result<Self, String> {
        if alignment.segments.len() > 4096 || alignment.station_equations.len() > 4096 {
            return Err("corridor alignment complexity budget exceeded".into());
        }
        if alignment.segments.iter().any(|s| matches!(s.primitive, LandXmlAlignmentPrimitive::IrregularLine(_) | LandXmlAlignmentPrimitive::UnsupportedSpiral(_))) {
            return Err("corridor class supports only continuous numeric line/arc/clothoid primitives".into());
        }
        let units = units.ok_or("LandXML corridor requires declared units")?;
        let scale = units.linear_scale_to_meters;
        if units.assumed || !scale.is_finite() || scale <= 0.0 {
            return Err("LandXML corridor refuses assumed/invalid units".into());
        }
        let boundaries = alignment.geometric_boundaries().map_err(|e| e.to_string())?
            .into_iter().map(|v| v * scale).collect();
        Ok(Self { alignment, scale, boundaries })
    }
}
impl CorridorAxis for LandXmlCorridorAxis<'_> {
    fn length_m(&self) -> f64 { self.alignment.length * self.scale }
    fn evaluation_work(&self) -> usize { self.alignment.segments.len() + self.alignment.station_equations.len() + 1 }
    fn boundaries_m(&self) -> Result<Vec<f64>, String> { Ok(self.boundaries.clone()) }
    fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String> {
        let p = self.alignment.probe_at_distance(distance_m / self.scale, 0.0).map_err(|e| e.to_string())?;
        Ok(CorridorPoint { distance_m, xy_m: [p.easting * self.scale, p.northing * self.scale],
            station_m: Some([p.station.displayed_back * self.scale, p.station.displayed_ahead * self.scale]) })
    }
}

pub struct IfcCorridorAxis(pub ifc_lite_geometry::AlignmentAxis);
impl CorridorAxis for IfcCorridorAxis {
    fn length_m(&self) -> f64 { self.0.length_m() }
    fn evaluation_work(&self) -> usize { self.0.geometric_boundaries_m().len().max(1) }
    fn boundaries_m(&self) -> Result<Vec<f64>, String> {
        if self.0.approximate { return Err("corridor refuses approximate IFC alignment evaluator".into()); }
        let boundaries = self.0.geometric_boundaries_m();
        if boundaries.len() > 4096 { return Err("IFC corridor complexity budget exceeded".into()); }
        Ok(boundaries)
    }
    fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String> {
        let p = self.0.evaluate(distance_m).map_err(|e| e.to_string())?;
        Ok(CorridorPoint { distance_m, xy_m: [p.point[0], p.point[1]], station_m: None })
    }
}
