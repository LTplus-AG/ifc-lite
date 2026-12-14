// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{
    authored::{self, refs, vector},
    canonical,
    pdf_fill_types::{PdfFillAnnotationRequest, PdfFillRegion},
};
use ifc_lite_core::{AttributeValue as A, IfcType};

pub(super) struct FillRegions {
    pub items: Vec<u32>,
    pub styled: Vec<(u32, u32)>,
    pub regions: Vec<PdfFillRegion>,
}

pub(super) fn author_fill_regions(
    author: &mut authored::Author,
    shapes: &[crate::pdf_vector::fills::FillShape],
    scale: f64,
) -> Result<FillRegions, String> {
    let mut items = Vec::new();
    let mut styled = Vec::new();
    let mut regions = Vec::new();
    for shape in shapes {
        let mut boundaries = Vec::new();
        for ring in &shape.rings {
            let mut points = Vec::new();
            for point in ring {
                points.push(author.add(
                    IfcType::IfcCartesianPoint,
                    vec![vector([point[0] / scale, point[1] / scale, 0.])],
                ));
            }
            points.push(*points.first().ok_or("PDF fill has an empty boundary")?);
            boundaries.push(author.add(IfcType::IfcPolyline, vec![refs(&points)]));
        }
        // Never empty: the fixed-grid composition only opens a shape on an
        // outer ring of 3+ points (contour_composition.rs). Refused rather
        // than indexed anyway (#7677, PROCESSING-APP-21).
        let (outer, holes) = boundaries.split_first().ok_or("PDF fill shape has no outer boundary")?;
        let item = author.add(
            IfcType::IfcAnnotationFillArea,
            vec![
                A::EntityRef(*outer),
                if holes.is_empty() { A::Null } else { refs(holes) },
            ],
        );
        let rgb = shape.rgb;
        let color = author.add(
            IfcType::IfcColourRgb,
            vec![
                A::Null,
                A::Float(rgb[0]),
                A::Float(rgb[1]),
                A::Float(rgb[2]),
            ],
        );
        let style = author.add(
            IfcType::IfcFillAreaStyle,
            vec![
                A::String("PDF solid fill".into()),
                refs(&[color]),
                A::Enum("T".into()),
            ],
        );
        styled.push((
            item,
            author.add(
                IfcType::IfcStyledItem,
                vec![A::EntityRef(item), refs(&[style]), A::Null],
            ),
        ));
        items.push(item);
        regions.push(PdfFillRegion {
            geometry_item_id: item,
            source_operator_ordinal: shape.ordinal,
            rgb,
        });
    }
    Ok(FillRegions {
        items,
        styled,
        regions,
    })
}

pub(super) fn produce_and_verify_pdf_meshes(
    source: &mut super::source::Source<'_>,
    author: &authored::Author,
    annotation: u32,
    styled: &[(u32, u32)],
    items: &[u32],
) -> Result<Vec<crate::types::mesh::MeshData>, String> {
    let mut styles = super::owned_context::Styles::default();
    for &(item, styled) in styled {
        let info = crate::style::fill::fill_style_from_styled_item(
            &author.entities[&styled],
            &mut source.decoder,
        )
        .ok_or("Generated PDF fill failed canonical style resolution")?;
        styles.insert_style(item, info);
    }
    let meshes = canonical::produce(
        source,
        annotation,
        &std::sync::Arc::default(),
        Some(&styles),
    )?;
    if meshes.len() != items.len()
        || items.iter().any(|item| {
            meshes
                .iter()
                .filter(|m| m.geometry_item_id == Some(*item))
                .count()
                != 1
        })
        || meshes.iter().any(|m| {
            m.indices.is_empty() || m.positions.iter().chain(&m.normals).any(|v| !v.is_finite())
        })
    {
        return Err(
            "Canonical PDF annotation geometry lost or combined a visible fill region".into(),
        );
    }
    // Explicit transport limits, independent of contour and work budgets. The
    // host mirrors these before staging a multi-part annotation owner.
    if meshes.iter().map(|m| m.positions.len() / 3).sum::<usize>() > 65_536
        || meshes.iter().map(|m| m.indices.len() / 3).sum::<usize>() > 131_072
    {
        return Err("PDF annotation exceeds emitted mesh transport budget".into());
    }
    Ok(meshes)
}

pub(super) fn verify_pdf_mesh_precision(
    r: &PdfFillAnnotationRequest,
    geometry: &crate::pdf_vector::fills::FillGeometry,
    regions: &[PdfFillRegion],
    meshes: &[crate::types::mesh::MeshData],
    rtc_offset: [f64; 3],
) -> Result<u64, String> {
    let mut geometry_work = geometry.work;
    for (shape, region) in geometry.shapes.iter().zip(regions) {
        let mesh = meshes
            .iter()
            .find(|m| m.geometry_item_id == Some(region.geometry_item_id))
            .ok_or("Missing PDF fill mesh")?;
        let expected: Vec<[f64; 3]> = shape
            .rings
            .iter()
            .flatten()
            .map(|p| {
                std::array::from_fn(|i| {
                    r.frame.origin[i] + r.frame.axis_u[i] * p[0] + r.frame.axis_v[i] * p[1]
                })
            })
            .collect();
        let actual: Vec<[f64; 3]> = mesh
            .positions
            .chunks_exact(3)
            .map(|p| std::array::from_fn(|i| f64::from(p[i]) + mesh.origin[i] + rtc_offset[i]))
            .collect();
        geometry_work = geometry_work
            .checked_add((expected.len() as u64) * (actual.len() as u64) * 2)
            .ok_or("PDF fill precision work overflow")?;
        if geometry_work > 4_000_000 {
            return Err("PDF fill canonical precision check exceeds shared work budget".into());
        }
        let tolerance2 = r.page.tolerance_metres * r.page.tolerance_metres;
        let near = |a: &[f64; 3], b: &[f64; 3]| {
            a.iter().zip(b).map(|(a, b)| (a - b) * (a - b)).sum::<f64>() <= tolerance2
        };
        if expected.iter().any(|p| !actual.iter().any(|q| near(p, q)))
            || actual.iter().any(|p| !expected.iter().any(|q| near(p, q)))
        {
            return Err("Canonical PDF fill vertices exceed the requested metric precision; move the page nearer the model origin".into());
        }
    }
    Ok(geometry_work)
}
