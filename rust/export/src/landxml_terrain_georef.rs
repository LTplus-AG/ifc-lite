// SPDX-License-Identifier: MPL-2.0
//! Map coordinates for the LandXML terrain export: the `IfcMapConversion` of a
//! representation's own context, the project and map length units, and the
//! strict refusals that keep a guessed CRS or unit out of a survey hand-off.
//!
//! The arithmetic is `GeoReference::local_to_map`, the same conversion the
//! viewer and server georeference with; the numeric preflight is the one
//! map normalization already enforces (`step_map_transform::preflight`).

use ifc_lite_core::units::{get_conversion_based_unit_factor, try_si_prefix_multiplier};
use ifc_lite_core::{
    slot, AttributeValue, DecodedEntity, EntityDecoder, EntityScanner, GeoRefExtractor,
    GeoReference, IfcType, MAX_CONTEXT_DEPTH,
};

use crate::step_map_transform::preflight;

/// The target `IfcProjectedCRS`'s attributes, trimmed, blank as `None`.
/// The LandXML export writes `name` and the datums and compares all of them
/// across terrains; CityJSON and the GeoParquet footprints read the EPSG code
/// from all of them (`crs_epsg`, compiled with the `cityjson` feature only).
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct CrsDeclaration {
    pub name: String,
    pub geodetic_datum: Option<String>,
    pub vertical_datum: Option<String>,
    pub description: Option<String>,
    pub map_projection: Option<String>,
    pub map_zone: Option<String>,
    /// `IfcWellKnownText.WellKnownText` attached to the CRS (IFC4X3).
    pub well_known_text: Option<String>,
    /// Metres per `MapUnit`; IFC reads an omitted MapUnit as the project
    /// length unit, so it is resolved before comparing. The map frame
    /// converts with this same factor.
    pub map_unit_metres: f64,
}

impl CrsDeclaration {
    /// The first attribute on which two declarations differ, as its
    /// `Entity.Attribute` name, with both values, or `None` when two WKT
    /// definitions are both set and too long to quote. Every field is
    /// destructured, so a field added later must be compared here.
    ///
    /// `Description` is free text and takes part only through a compound
    /// code it states (see [`compound_code`]): two that state different
    /// compounds differ; a remark, or a compound on one side only, does not.
    pub fn first_difference(&self, other: &Self) -> Option<(&'static str, Option<[String; 2]>)> {
        let Self { name, description, geodetic_datum, vertical_datum, map_projection, map_zone, well_known_text, map_unit_metres } = self;
        let texts = [
            ("IfcProjectedCRS.Name", Some(name.as_str()), Some(other.name.as_str())),
            ("IfcProjectedCRS.GeodeticDatum", geodetic_datum.as_deref(), other.geodetic_datum.as_deref()),
            ("IfcProjectedCRS.VerticalDatum", vertical_datum.as_deref(), other.vertical_datum.as_deref()),
            ("IfcProjectedCRS.MapProjection", map_projection.as_deref(), other.map_projection.as_deref()),
            ("IfcProjectedCRS.MapZone", map_zone.as_deref(), other.map_zone.as_deref()),
        ];
        let quoted = |value: Option<&str>| value.map_or_else(|| "unset".to_string(), |value| format!("'{value}'"));
        if let Some((attribute, a, b)) = texts.into_iter().find(|(_, a, b)| a != b) {
            return Some((attribute, Some([quoted(a), quoted(b)])));
        }
        if let (Some(a), Some(b)) = (description.as_deref().and_then(compound_code), other.description.as_deref().and_then(compound_code)) {
            if a != b {
                return Some(("IfcProjectedCRS.Description", Some([quoted(description.as_deref()), quoted(other.description.as_deref())])));
            }
        }
        if !same_factor(*map_unit_metres, other.map_unit_metres) {
            return Some(("IfcProjectedCRS.MapUnit", Some([format!("{map_unit_metres} m"), format!("{} m", other.map_unit_metres)])));
        }
        // A WKT definition is too long to quote; say only which side has one.
        let present = |text: &Option<String>| if text.is_some() { "set" } else { "unset" }.to_string();
        (*well_known_text != other.well_known_text).then(|| {
            let values = (well_known_text.is_some() != other.well_known_text.is_some())
                .then(|| [present(well_known_text), present(&other.well_known_text)]);
            ("IfcWellKnownText.WellKnownText", values)
        })
    }
}

/// The `(horizontal, vertical)` codes of a Description whose whole value is
/// a compound EPSG identifier: `EPSG:<h>+<v>`, `EPSG:<h>+EPSG:<v>`, or the
/// OGC URN `urn:ogc:def:crs,crs:EPSG::<h>,crs:EPSG::<v>` (with or without a
/// version). Case and spaces are ignored. Anything else is a remark and
/// states no compound.
fn compound_code(description: &str) -> Option<(u32, u32)> {
    let text: String = description.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_ascii_lowercase();
    // A positive EPSG code: digits only, not zero.
    let code = |text: &str| text.parse::<u32>().ok().filter(|code| *code > 0 && text.bytes().all(|b| b.is_ascii_digit()));
    if let Some(components) = text.strip_prefix("urn:ogc:def:crs,") {
        let (horizontal, vertical) = components.split_once(',')?;
        let component = |part: &str| part.strip_prefix("crs:epsg:").and_then(|rest| code(rest.rsplit(':').next()?));
        return Some((component(horizontal)?, component(vertical)?));
    }
    let (horizontal, vertical) = text.strip_prefix("epsg:")?.split_once('+')?;
    Some((code(horizontal)?, code(vertical.strip_prefix("epsg:").unwrap_or(vertical))?))
}

/// Two metres-per-unit factors that name the same unit, whatever route
/// (SI prefix or conversion factor) resolved them.
fn same_factor(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-12 * a.max(b)
}

/// Local (project-unit) coordinates to map metres for one context.
pub(crate) struct MapFrame {
    georef: GeoReference,
    pub crs: CrsDeclaration,
}

impl MapFrame {
    /// `(northing, easting, elevation)` in metres.
    pub fn to_map_metres(&self, x: f64, y: f64, z: f64) -> [f64; 3] {
        let (e, n, h) = self.georef.local_to_map(x, y, z);
        let metres = self.crs.map_unit_metres;
        [n * metres, e * metres, h * metres]
    }
}

/// What a whole-file scan has to find once, whatever terrains are selected.
pub(crate) struct ModelFacts {
    /// `(id, type, SourceCRS)` of every `IfcMapConversion` / `…Scaled`.
    conversions: Vec<(u32, IfcType, Option<u32>)>,
    /// Every `IfcWellKnownText` (IFC4X3), for the target CRS's definition.
    well_known_texts: Vec<u32>,
    project_metres: f64,
    pub project_name: Option<String>,
}

impl ModelFacts {
    pub fn scan(content: &[u8], decoder: &mut EntityDecoder) -> Result<Self, String> {
        let mut scanner = EntityScanner::new(content);
        let mut conversion_ids = Vec::new();
        let mut projects = Vec::new();
        let mut well_known_texts = Vec::new();
        while let Some((id, name, _, _)) = scanner.next_entity() {
            match IfcType::from_str(name) {
                kind @ (IfcType::IfcMapConversion | IfcType::IfcMapConversionScaled) => conversion_ids.push((id, kind)),
                IfcType::IfcProject => projects.push(id),
                IfcType::IfcWellKnownText => well_known_texts.push(id),
                _ => {}
            }
        }
        let [project_id] = projects[..] else {
            return Err(format!("the model has {} IfcProject entities; exactly one is required to resolve its length unit", projects.len()));
        };
        let project = decode(decoder, project_id)?;
        let project_metres = project_length_metres(&project, decoder)?;
        let project_name = text(&project, slot::IfcProject::NAME).or_else(|| text(&project, slot::IfcProject::LONG_NAME));
        let mut conversions = Vec::with_capacity(conversion_ids.len());
        for (id, kind) in conversion_ids {
            let source = decode(decoder, id)?.ref_at(slot::IfcMapConversion::SOURCE_CRS);
            conversions.push((id, kind, source));
        }
        Ok(Self { conversions, well_known_texts, project_metres, project_name })
    }

    /// The map frame for a representation authored in `context`: the one
    /// conversion whose SourceCRS is that context or one of its parents.
    pub fn frame(&self, context: u32, decoder: &mut EntityDecoder) -> Result<MapFrame, String> {
        let mut matching = Vec::new();
        let mut current = Some(context);
        let mut seen = Vec::new();
        while let Some(id) = current {
            if seen.len() >= MAX_CONTEXT_DEPTH || seen.contains(&id) {
                return Err(format!("the ParentContext chain of context #{context} is cyclic or too deep"));
            }
            seen.push(id);
            matching.extend(self.conversions.iter().filter(|(_, _, source)| *source == Some(id)));
            let node = decode(decoder, id)?;
            current = match node.ifc_type {
                IfcType::IfcGeometricRepresentationSubContext => Some(node.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT).ok_or_else(|| format!("subcontext #{id} has no ParentContext"))?),
                _ => None,
            };
        }
        let (conversion_id, kind, source) = match matching[..] {
            [only] => only.clone(),
            [] => return Err(format!("context #{context} has no IfcMapConversion; a projected CRS and map conversion are required, and local coordinates are never assumed to be map coordinates")),
            _ => return Err(format!("context #{context} has {} IfcMapConversion operations; the target CRS is ambiguous", matching.len())),
        };
        let conversion = decode(decoder, conversion_id)?;
        preflight::operation(&conversion).map_err(|reason| format!("IfcMapConversion #{conversion_id}: {reason}"))?;
        // `local_to_map` reads the source context's own axes as the engineering
        // frame. A non-identity WorldCoordinateSystem would need composing once,
        // and composing it twice is the error map normalization refuses too.
        preflight::context_frame(source.unwrap_or(context), decoder)?;
        let crs_id = conversion.ref_at(slot::IfcMapConversion::TARGET_CRS).ok_or_else(|| format!("IfcMapConversion #{conversion_id} has no TargetCRS"))?;
        let target = decode(decoder, crs_id)?;
        if target.ifc_type != IfcType::IfcProjectedCRS {
            return Err(format!("TargetCRS #{crs_id} is an {}, not an IfcProjectedCRS", target.ifc_type.name()));
        }
        let name = text(&target, slot::IfcProjectedCRS::NAME).ok_or_else(|| format!("IfcProjectedCRS #{crs_id} has no Name; the exporter will not guess a CRS"))?;
        // IFC: an omitted MapUnit is the project length unit.
        let map_metres = match target.ref_at(slot::IfcProjectedCRS::MAP_UNIT) {
            Some(unit) => length_unit_metres(&decode(decoder, unit)?)?,
            None => self.project_metres,
        };
        // Scale is the combined local-to-map unit conversion. Defaulting it to
        // 1 across a unit change would misplace every vertex by that ratio.
        let scale_omitted = conversion.attr(slot::IfcMapConversion::SCALE).is_none_or(AttributeValue::is_null);
        if scale_omitted && !same_factor(map_metres, self.project_metres) {
            return Err(format!("IfcMapConversion #{conversion_id} omits Scale while the project and map length units differ; Scale is required, the exporter will not infer it"));
        }
        let mut entities = vec![(conversion_id, kind), (crs_id, IfcType::IfcProjectedCRS)];
        entities.extend(self.well_known_texts.iter().map(|id| (*id, IfcType::IfcWellKnownText)));
        let (georef, details) = GeoRefExtractor::extract_with_details(decoder, &entities)
            .map_err(|error| error.to_string())?
            .filter(|(georef, _)| georef.has_map_conversion)
            .ok_or_else(|| format!("IfcMapConversion #{conversion_id} cannot be resolved exactly"))?;
        let crs = CrsDeclaration {
            name,
            description: text(&target, slot::IfcProjectedCRS::DESCRIPTION),
            geodetic_datum: text(&target, slot::IfcProjectedCRS::GEODETIC_DATUM),
            vertical_datum: text(&target, slot::IfcProjectedCRS::VERTICAL_DATUM),
            map_projection: text(&target, slot::IfcProjectedCRS::MAP_PROJECTION),
            map_zone: text(&target, slot::IfcProjectedCRS::MAP_ZONE),
            well_known_text: details.well_known_text,
            map_unit_metres: map_metres,
        };
        Ok(MapFrame { georef, crs })
    }
}

pub(crate) fn decode(decoder: &mut EntityDecoder, id: u32) -> Result<DecodedEntity, String> {
    decoder.decode_by_id(id).map_err(|_| format!("entity #{id} does not exist"))
}

/// A non-blank IFC string attribute with its STEP escapes decoded.
pub(crate) fn text(entity: &DecodedEntity, at: impl Into<slot::SlotIx<slot::kind::Text>>) -> Option<String> {
    // `string_at` is already decoded; decoding again read an escaped backslash
    // as the escape it spells (CORE-16).
    let value = entity.string_at(at)?.trim().to_string();
    (!value.is_empty()).then_some(value)
}

fn project_length_metres(project: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<f64, String> {
    let assignment = project.ref_at(slot::IfcProject::UNITS_IN_CONTEXT).ok_or("IfcProject has no UnitsInContext; the exporter will not assume metres")?;
    let assignment = decode(decoder, assignment)?;
    let mut length_units = Vec::new();
    for id in assignment.ref_list_at(slot::IfcUnitAssignment::UNITS).unwrap_or_default() {
        let unit = decode(decoder, id)?;
        if preflight::unit_type(&unit) == Some("LENGTHUNIT") {
            length_units.push(unit);
        }
    }
    match &length_units[..] {
        [unit] => length_unit_metres(unit),
        units => Err(format!("IfcProject.UnitsInContext defines {} length units; exactly one is required", units.len())),
    }
}

/// Metres per one `unit`, refusing anything that is not a known length unit.
fn length_unit_metres(unit: &DecodedEntity) -> Result<f64, String> {
    if preflight::unit_type(unit) != Some("LENGTHUNIT") {
        return Err(format!("unit #{} is not a LENGTHUNIT", unit.id));
    }
    let metres = match unit.ifc_type {
        IfcType::IfcSIUnit if unit.enum_at(slot::IfcSIUnit::NAME) == Some("METRE") => {
            match unit.attr(slot::IfcSIUnit::PREFIX).filter(|prefix| !prefix.is_null()) {
                None => Some(1.0),
                Some(prefix) => prefix.as_enum().and_then(try_si_prefix_multiplier),
            }
        }
        IfcType::IfcConversionBasedUnit => text(unit, slot::IfcConversionBasedUnit::NAME).as_deref().and_then(get_conversion_based_unit_factor),
        _ => None,
    };
    metres.filter(|metres: &f64| metres.is_finite() && *metres > 0.0)
        .ok_or_else(|| format!("length unit #{} ({}) is not one the exporter can convert to metres exactly", unit.id, unit.ifc_type.name()))
}

/// Read access for the CityJSON exporter, which takes its map frame from this
/// resolver. Compiled only with the `cityjson` feature, so the default engine
/// (which builds without it) links exactly the code above.
#[cfg(feature = "cityjson")]
impl MapFrame {
    /// `(easting, northing, height)` in map units, from local project-unit
    /// coordinates.
    pub fn to_map(&self, x: f64, y: f64, z: f64) -> [f64; 3] {
        let (e, n, h) = self.georef.local_to_map(x, y, z);
        [e, n, h]
    }

    /// Metres per map unit.
    pub fn map_metres(&self) -> f64 {
        self.crs.map_unit_metres
    }
}

#[cfg(feature = "cityjson")]
impl ModelFacts {
    /// Metres per project length unit.
    pub fn project_metres(&self) -> f64 {
        self.project_metres
    }

    /// The `IfcMapConversion` operations found, as `(id, SourceCRS)`.
    pub fn conversion_sources(&self) -> impl Iterator<Item = (u32, Option<u32>)> + '_ {
        self.conversions.iter().map(|(id, _, source)| (*id, *source))
    }

    /// Metres per map unit of the one conversion [`Self::frame`] would use for
    /// `context` (its TargetCRS MapUnit, else the project unit), for a caller
    /// that explains a refusal; `None` when that conversion cannot be found.
    /// The context walk mirrors `frame`'s, which stays untouched.
    pub fn map_unit_metres(&self, context: u32, decoder: &mut EntityDecoder) -> Option<f64> {
        let mut matching = Vec::new();
        let mut current = Some(context);
        let mut seen = Vec::new();
        while let Some(id) = current {
            if seen.len() >= MAX_CONTEXT_DEPTH || seen.contains(&id) {
                return None;
            }
            seen.push(id);
            matching.extend(self.conversions.iter().filter(|(_, _, source)| *source == Some(id)));
            let node = decode(decoder, id).ok()?;
            current = match node.ifc_type {
                IfcType::IfcGeometricRepresentationSubContext => Some(node.ref_at(slot::IfcGeometricRepresentationSubContext::PARENT_CONTEXT)?),
                _ => None,
            };
        }
        let [(conversion_id, _, _)] = matching[..] else { return None };
        let crs_id = decode(decoder, *conversion_id).ok()?.ref_at(slot::IfcMapConversion::TARGET_CRS)?;
        let target = decode(decoder, crs_id).ok()?;
        match target.ref_at(slot::IfcProjectedCRS::MAP_UNIT) {
            Some(unit) => length_unit_metres(&decode(decoder, unit).ok()?).ok(),
            None => Some(self.project_metres),
        }
    }
}

#[cfg(test)]
mod decode_once_tests {
    use super::*;

    /// CORE-16 (F4 M-export-b): `get_string` is already decoded, and `text`
    /// decoded it again, so a name spelling an escape (`\\` is one backslash)
    /// came back as the escaped character.
    #[test]
    fn text_is_decoded_once() {
        let content = br"#1=IFCPROJECT('g',$,'C:\\X2\\00E9\\X0\\ \X2\00FC\X0\',$,$,$,$,$,$);";
        let mut decoder = EntityDecoder::new(&content[..]);
        let project = decoder.decode_by_id(1).unwrap();
        assert_eq!(text(&project, 2).as_deref(), Some("C:\\X2\\00E9\\X0\\ \u{fc}"));
    }
}
