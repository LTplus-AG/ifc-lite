// SPDX-License-Identifier: MPL-2.0
//! Schema-specific dimensions shared by outline generation and GPU admission.

use super::flange::flange_slope;
use crate::{Error, Result};
use ifc_lite_core::{
    slot::IfcAsymmetricIShapeProfileDef as Shape, AttributeValue, DecodedEntity, EntityDecoder,
};

pub(crate) struct AsymmetricI {
    pub bottom_width: f64,
    pub top_width: f64,
    pub overall_depth: f64,
    pub web_thickness: f64,
    pub bottom_flange_thickness: f64,
    pub top_flange_thickness: f64,
    pub bottom_radius: f64,
    pub top_radius: f64,
    /// Radii of the flange edges, and the slopes of the inner faces as tangents.
    pub bottom_edge: f64,
    pub top_edge: f64,
    pub bottom_slope: Option<f64>,
    pub top_slope: Option<f64>,
}

impl AsymmetricI {
    pub fn read(profile: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        // Choose by declared schema attribute name via a schema-varying slot,
        // not `decoder.attribute_index(...)`: after #13806 unified the
        // IFC2X3/IFC4+ bottom-flange slots at indices 3/6/7,
        // `decoder.slot(Shape::BOTTOM_FLANGE_WIDTH)` is `Some` on IFC2X3 too,
        // whereas `Shape::BOTTOM_FLANGE_EDGE_RADIUS` is absent on IFC2X3 and
        // present on IFC4/IFC4X1/IFC4X2/IFC4X3 (and undeclared schemas, which
        // default to IFC4X3) without pulling the five full schema registries
        // into the core WASM bundle.
        // That IFC2X3 slot holds CentreOfGravityInY, so it is no radius there.
        let edge = decoder.slot(Shape::BOTTOM_FLANGE_EDGE_RADIUS);
        let (width, thickness, radius, width_name, thickness_name, radius_name) =
            if edge.is_some() {
                (
                    decoder.slot(Shape::BOTTOM_FLANGE_WIDTH),
                    decoder.slot(Shape::BOTTOM_FLANGE_THICKNESS),
                    decoder.slot(Shape::BOTTOM_FLANGE_FILLET_RADIUS),
                    "BottomFlangeWidth",
                    "BottomFlangeThickness",
                    "BottomFlangeFilletRadius",
                )
            } else {
                (
                    decoder.slot(Shape::OVERALL_WIDTH),
                    decoder.slot(Shape::FLANGE_THICKNESS),
                    decoder.slot(Shape::FILLET_RADIUS),
                    "OverallWidth",
                    "FlangeThickness",
                    "FilletRadius",
                )
            };
        let positive = |value: Option<f64>, name: &str| match value {
            Some(x) if x.is_finite() && x > 0.0 => Ok(x),
            Some(_) => Err(Error::geometry_fmt(format_args!(
                "AsymmetricI {name} must be positive"
            ))),
            None => Err(Error::geometry_fmt(format_args!("AsymmetricI missing {name}"))),
        };
        let bottom_width = positive(width.and_then(|s| profile.real_at(s)), width_name)?;
        let top_width = positive(profile.real_at(Shape::TOP_FLANGE_WIDTH), "TopFlangeWidth")?;
        let overall_depth = positive(profile.real_at(Shape::OVERALL_DEPTH), "OverallDepth")?;
        let web_thickness = positive(profile.real_at(Shape::WEB_THICKNESS), "WebThickness")?;
        let bottom_flange_thickness =
            positive(thickness.and_then(|s| profile.real_at(s)), thickness_name)?;
        // Default only omitted dimensions. A present non-number is malformed.
        let optional = |value: Option<&AttributeValue>, name: &str, default: f64| match value {
            None | Some(AttributeValue::Null) => Ok(default),
            Some(v) => v
                .as_float()
                .filter(|x| x.is_finite() && *x >= 0.0)
                .ok_or_else(|| Error::geometry_fmt(format_args!("AsymmetricI invalid {name}"))),
        };
        // WR3 permits the bottom thickness to stand in for an omitted top value.
        let top = optional(
            profile.attr(Shape::TOP_FLANGE_THICKNESS),
            "TopFlangeThickness",
            bottom_flange_thickness,
        )?;
        let top_flange_thickness = positive(Some(top), "TopFlangeThickness")?;
        if web_thickness >= bottom_width.min(top_width) {
            return Err(Error::geometry_fmt(format_args!(
                "AsymmetricI WebThickness must be less than {width_name} and TopFlangeWidth"
            )));
        }
        if overall_depth <= bottom_flange_thickness + top_flange_thickness {
            return Err(Error::geometry_fmt(format_args!(
                "AsymmetricI OverallDepth must exceed {thickness_name} + TopFlangeThickness"
            )));
        }
        let bottom_radius = optional(radius.and_then(|s| profile.attr(s)), radius_name, 0.0)?;
        // IFC2X3 passes FilletRadius on to a top flange without its own. From
        // IFC4 on, an omitted radius is unknown and drawn sharp.
        let inherited = if edge.is_some() { 0.0 } else { bottom_radius };
        Ok(Self {
            bottom_width,
            top_width,
            overall_depth,
            web_thickness,
            bottom_flange_thickness,
            top_flange_thickness,
            bottom_radius,
            top_radius: optional(
                profile.attr(Shape::TOP_FLANGE_FILLET_RADIUS),
                "TopFlangeFilletRadius",
                inherited,
            )?,
            bottom_edge: optional(
                edge.and_then(|s| profile.attr(s)),
                "BottomFlangeEdgeRadius",
                0.0,
            )?,
            top_edge: optional(profile.attr(Shape::TOP_FLANGE_EDGE_RADIUS), "TopFlangeEdgeRadius", 0.0)?,
            bottom_slope: flange_slope(profile, Shape::BOTTOM_FLANGE_SLOPE, decoder),
            top_slope: flange_slope(profile, Shape::TOP_FLANGE_SLOPE, decoder),
        })
    }
}
