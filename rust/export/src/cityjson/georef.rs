// SPDX-License-Identifier: MPL-2.0
//! The coordinate frame a CityJSON export is written in.
//!
//! Georeferenced output needs three things the model has to state, none of
//! which is guessed: one `IfcMapConversion` from the model's 3D context, a
//! target `IfcProjectedCRS` that states one EPSG code (`crs_epsg`), and length units
//! the conversion can be applied in exactly. The map conversion is resolved
//! by the same code the LandXML terrain export uses
//! (`landxml_terrain::georef::ModelFacts::frame`, which applies
//! `GeoReference::local_to_map` after the map-normalization preflight), so
//! the eastings, northings, orthogonal height, rotation, scale and IFC4X3
//! per-axis factors are applied by the one arithmetic the viewer and server
//! georeference with. Anything missing or ambiguous leaves the export in
//! local IFC coordinates without a `referenceSystem`, and says why.

use ifc_lite_core::{keyword_eq, slot, EntityDecoder, EntityScanner};

use crate::landxml_terrain::georef::{MapFrame, ModelFacts};

/// Where output coordinates come from.
pub(crate) enum OutputFrame {
    /// IFC world coordinates in metres, Z up. No CRS is claimed.
    Local,
    /// Map coordinates of a projected CRS.
    Map {
        frame: Box<MapFrame>,
        /// Metres per project length unit: mesh metres back to the local
        /// coordinates the map conversion is defined on.
        project_metres: f64,
        /// Output units per map unit: `map_metres` when the map unit is a
        /// metre (written in metres, the unit of metric EPSG CRSs), else 1
        /// (written in the map unit itself).
        out_per_map: f64,
        claim: ClaimedCrs,
    },
}

/// What the export claims about the target CRS. `compound` and `metres`
/// are read only by the GeoParquet footprints.
#[derive(Clone, Copy)]
pub(crate) struct ClaimedCrs {
    pub epsg: u32,
    #[cfg_attr(not(feature = "parquet-bos"), allow(dead_code))]
    /// Stated as a compound `EPSG:<h>+<v>`; `epsg` is its horizontal part.
    pub compound: bool,
    /// Coordinates are written in metres, not in a non-metre map unit.
    #[cfg_attr(not(feature = "parquet-bos"), allow(dead_code))]
    pub metres: bool,
}

impl OutputFrame {
    /// An IFC world point (metres, Z up) in output coordinates.
    pub(crate) fn apply(&self, p: [f64; 3]) -> [f64; 3] {
        match self {
            Self::Local => p,
            Self::Map { frame, project_metres, out_per_map, .. } => {
                let [e, n, h] = frame.to_map(p[0] / project_metres, p[1] / project_metres, p[2] / project_metres);
                [e * out_per_map, n * out_per_map, h * out_per_map]
            }
        }
    }

    /// A vertical length of `metres` IFC metres as a length in output units:
    /// the height difference it makes through [`Self::apply`], so a storey
    /// `Elevation` goes through the same unit conversion, map scale and
    /// IFC4X3 `FactorZ` as the coordinates and `measuredHeight`.
    /// Rounded to a nanounit: the difference of two map heights carries
    /// float noise far below any length IFC states.
    pub(super) fn vertical_length(&self, metres: f64) -> f64 {
        let d = self.apply([0.0, 0.0, metres])[2] - self.apply([0.0, 0.0, 0.0])[2];
        (d * 1e9).round() / 1e9
    }

    /// The claimed CRS; `None` for local coordinates.
    #[cfg(feature = "parquet-bos")]
    pub(crate) fn claim(&self) -> Option<ClaimedCrs> {
        match self {
            Self::Local => None,
            Self::Map { claim, .. } => Some(*claim),
        }
    }

    /// `metadata.referenceSystem`, when a CRS is claimed.
    pub(super) fn reference_system(&self) -> Option<String> {
        match self {
            Self::Local => None,
            Self::Map { claim, .. } => Some(format!("https://www.opengis.net/def/crs/EPSG/0/{}", claim.epsg)),
        }
    }
}

/// Resolve the output frame, appending the reason to `warnings` whenever the
/// export falls back to local coordinates or makes an assumption.
pub(super) fn resolve(content: &[u8], warnings: &mut Vec<String>) -> OutputFrame {
    match try_resolve(content, warnings) {
        Ok(frame) => frame,
        Err(reason) => {
            warnings.push(format!(
                "not georeferenced: {reason}. Coordinates are local IFC world coordinates in metres and metadata.referenceSystem is omitted"
            ));
            OutputFrame::Local
        }
    }
}

pub(crate) fn try_resolve(content: &[u8], warnings: &mut Vec<String>) -> Result<OutputFrame, String> {
    let mut decoder = EntityDecoder::new(content);
    let facts = ModelFacts::scan(content, &mut decoder)?;
    if facts.conversion_sources().next().is_none() {
        return Err("the model has no IfcMapConversion".to_string());
    }
    let context = model_context(content, &mut decoder)?;
    let frame = facts.frame(context, &mut decoder).map_err(|reason| explain_scale(reason, &facts, context, &mut decoder))?;
    let resolved = frame.crs.epsg()?;
    let epsg = resolved.code;
    if !resolved.from_name {
        warnings.push(format!("the target IfcProjectedCRS '{}' is read as EPSG:{epsg} from its {}", frame.crs.name, resolved.source));
    }
    if !resolved.overruled.is_empty() {
        warnings.push(format!(
            "the target IfcProjectedCRS '{}' spells EPSG:{epsg} in its Name, which is used, but {}",
            frame.crs.name,
            resolved.overruled.join(", ")
        ));
    }
    if resolved.compound {
        warnings.push(format!(
            "the target CRS '{}' is compound ({}); only its horizontal part EPSG:{epsg} is claimed, heights are as authored",
            frame.crs.name, resolved.source
        ));
    }
    let metres = is_metric(frame.map_metres());
    let out_per_map = if metres {
        frame.map_metres()
    } else {
        warnings.push(format!(
            "the map unit of EPSG:{epsg} is not a metre; coordinates are written in that map unit, taken to be the CRS axis unit"
        ));
        1.0
    };
    Ok(OutputFrame::Map { project_metres: facts.project_metres(), out_per_map, claim: ClaimedCrs { epsg, compound: resolved.compound, metres }, frame: Box::new(frame) })
}

/// The resolver's omitted-Scale refusal, with the units named and the value to
/// set: a millimetre project with a metre map unit and no `Scale` is the most
/// common authoring error. Composed here from the same facts so the shared
/// LandXML resolver (linked into the default engine) keeps its short message;
/// the Scale is still never applied.
fn explain_scale(reason: String, facts: &ModelFacts, context: u32, decoder: &mut EntityDecoder) -> String {
    // The resolver's wording (pinned by the LandXML terrain tests).
    if !reason.contains("omits Scale") {
        return reason;
    }
    let Some(map_metres) = facts.map_unit_metres(context, decoder) else { return reason };
    let project_metres = facts.project_metres();
    format!(
        "{reason}. The project length unit ({}) and the map unit ({}) differ: if the map conversion is otherwise right, \
         set IfcMapConversion.Scale to {} (map units per project unit)",
        unit_label(project_metres),
        unit_label(map_metres),
        format_ratio(project_metres / map_metres),
    )
}

/// Whether a length unit of `metres` is a (prefixed) metre: a power of ten.
/// No conversion-based length unit IFC readers recognise (foot, inch, yard,
/// mile, US survey foot) is one, so this is the SI test for a map unit.
fn is_metric(metres: f64) -> bool {
    let l = metres.log10();
    l.is_finite() && (l - l.round()).abs() < 1e-9
}

/// A length unit for a message: its name when it is a common one, else its
/// size in metres.
fn unit_label(metres: f64) -> String {
    let named = [(1.0, "metre"), (0.001, "millimetre"), (0.01, "centimetre"), (0.1, "decimetre"), (1000.0, "kilometre"), (0.3048, "foot"), (0.0254, "inch"), (1200.0 / 3937.0, "US survey foot")];
    named.iter().find(|(m, _)| (m - metres).abs() <= 1e-12 * metres).map_or_else(|| format!("{metres} m"), |(_, name)| format!("{name}, {metres} m"))
}

/// A unit ratio without float noise (0.001, not 0.0010000000000000002).
fn format_ratio(ratio: f64) -> String {
    let s = format!("{ratio:.12}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "0" { format!("{ratio:e}") } else { s.to_string() }
}

/// The one 3D `IfcGeometricRepresentationContext` of type `Model`, whose
/// world coordinate system the meshes are expressed in.
fn model_context(content: &[u8], decoder: &mut EntityDecoder) -> Result<u32, String> {
    let mut scanner = EntityScanner::new(content);
    let mut found = Vec::new();
    while let Some((id, name, start, end)) = scanner.next_entity() {
        if !keyword_eq(name, "IFCGEOMETRICREPRESENTATIONCONTEXT") {
            continue;
        }
        let Ok(ctx) = decoder.decode_at_with_id(id, start, end) else { continue };
        let kind = ctx.string_at(slot::IfcGeometricRepresentationContext::CONTEXT_TYPE).unwrap_or_default();
        // A 2D 'Model' context beside the 3D one is not a candidate: the
        // meshes, and the map conversion the export applies, are 3D.
        let three_d = ctx.int_at(slot::IfcGeometricRepresentationContext::COORDINATE_SPACE_DIMENSION) == Some(3);
        if kind.eq_ignore_ascii_case("Model") && three_d {
            found.push(id);
        }
    }
    match found[..] {
        [only] => Ok(only),
        [] => Err("the model has no 3D IfcGeometricRepresentationContext of type 'Model'".to_string()),
        _ => Err(format!("the model has {} 'Model' representation contexts; the georeferenced one is ambiguous", found.len())),
    }
}
