/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Authored transmission and reflection from IFC rendering styles.

use ifc_lite_core::slot::IfcSurfaceStyleRendering as Rendering;
use ifc_lite_core::{slot, EntityDecoder, IfcType};

use super::surface::{read_colour_or_factor, read_colour_rgb, ColourOrFactor};

/// Authored optical terms of one `IfcSurfaceStyleRendering`. Each
/// `IfcColourOrFactor` retains its SELECT arm so a neutral RGB triple does
/// not become a scalar coefficient. Unauthored terms remain absent.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SurfaceOptics {
    pub transmission_colour: Option<ColourOrFactor>,
    pub diffuse_transmission_colour: Option<ColourOrFactor>,
    pub reflection_colour: Option<ColourOrFactor>,
}

/// Read the optical terms from the first usable rendering in an IFC surface
/// style. A shading leaf has no optical terms of its own.
pub fn extract_surface_style_optics(
    surface_style_id: u32,
    decoder: &mut EntityDecoder,
) -> Option<SurfaceOptics> {
    read_surface_style_optics(surface_style_id, decoder).map(|(_, optics)| optics)
}

/// Return the authored SurfaceColour alongside the SELECT terms. Factors
/// are relative to SurfaceColour, which can differ from the displayed RGB.
pub(crate) fn read_surface_style_optics(
    surface_style_id: u32,
    decoder: &mut EntityDecoder,
) -> Option<([f32; 3], SurfaceOptics)> {
    let style = decoder.decode_by_id(surface_style_id).ok()?;
    if style.ifc_type != IfcType::IfcSurfaceStyle {
        return None;
    }
    for element_id in style.ref_list_at(slot::IfcSurfaceStyle::STYLES)? {
        let Ok(rendering) = decoder.decode_by_id(element_id) else {
            continue;
        };
        if rendering.ifc_type != IfcType::IfcSurfaceStyleRendering {
            continue;
        }
        let Some([r, g, b, _]) = rendering
            .ref_at(Rendering::SURFACE_COLOUR)
            .and_then(|id| read_colour_rgb(id, decoder))
        else {
            continue;
        };
        let optics = SurfaceOptics {
            transmission_colour: read_colour_or_factor(&rendering, Rendering::TRANSMISSION_COLOUR.index(), decoder),
            diffuse_transmission_colour: read_colour_or_factor(
                &rendering,
                Rendering::DIFFUSE_TRANSMISSION_COLOUR.index(),
                decoder,
            ),
            reflection_colour: read_colour_or_factor(&rendering, Rendering::REFLECTION_COLOUR.index(), decoder),
        };
        return (optics != SurfaceOptics::default()).then_some(([r, g, b], optics));
    }
    None
}
