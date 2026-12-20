// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{
    authored::{self, refs, Metadata},
    pdf_fill_provenance::Provenance,
    pdf_fill_regions::{
        author_fill_regions, produce_and_verify_pdf_meshes, verify_pdf_mesh_precision,
        FillRegions,
    },
    pdf_fill_types::*,
};
use ifc_lite_core::{AttributeValue as A, IfcType};
use crate::fingerprint::{sha256_hex, Sha256Writer};

pub(super) const ALGORITHM: &str = "ifclite-pdf-fill-annotation-v1";

/// Create opaque polygonal fill pages through canonical product authoring and
/// geometry. An exact page converts as is; a page with visible unsupported
/// content converts only when the request quotes its fidelity report digest,
/// and the omissions are recorded with the annotation. Raster-only pages and
/// geometric qualification failures refuse the whole page.
pub fn plan_pdf_fill_annotation(
    bytes: &[u8],
    r: &PdfFillAnnotationRequest,
) -> Result<PdfFillAnnotationPlan, String> {
    plan_pdf_fill_annotation_with_clip(bytes, r, None)
}

/// Plan an annotation from an optional registered rectangle in native PDF
/// space without changing the source-compatible request struct.
pub fn plan_pdf_fill_annotation_with_clip(
    bytes: &[u8],
    r: &PdfFillAnnotationRequest,
    conversion_clip_pdf: Option<[f64; 4]>,
) -> Result<PdfFillAnnotationPlan, String> {
    let prepared =
        crate::pdf_vector::prepare_pdf_vector_page_with_clip(&r.page, conversion_clip_pdf)?;
    let fidelity = &prepared.fidelity;
    if let Some(accepted) = &r.accepted_fidelity_sha256 {
        if *accepted != fidelity.sha256 {
            return Err("Accepted PDF fidelity report does not match this page; review the current report".into());
        }
    }
    let accept_partial = r.accepted_fidelity_sha256.is_some();
    let geometry = crate::pdf_vector::fills::compose(&prepared, r.page.model_metres_from_pdf, accept_partial)?;
    let extra_global_ids = [r.property_set_global_id.as_str(), r.property_relation_global_id.as_str()];
    let metadata = Metadata {
        schema: &r.schema,
        source_revision: &r.source_revision,
        next_express_id: r.next_express_id,
        container_id: r.container_id,
        global_id: &r.global_id,
        containment_global_id: &r.containment_global_id,
        extra_global_ids: &extra_global_ids,
        name: &r.name,
    };
    let provenance = Provenance {
        request: r,
        prepared: &prepared,
        grid_size_metres: geometry.grid_metres,
        fill_regions: geometry.shapes.len(),
    };
    let mut reserve = 9usize + provenance.reserve();
    for shape in &geometry.shapes {
        reserve = reserve
            .checked_add(4 + shape.rings.len() + shape.rings.iter().map(Vec::len).sum::<usize>())
            .ok_or("PDF annotation entity budget overflow")?;
    }
    let authored::Authoring {
        mut author,
        mut source,
        placement,
        context_id,
        owner,
        scale,
        rtc_offset,
    } = authored::prepare(bytes, &metadata, &r.frame, reserve)?;
    let FillRegions {
        items,
        styled,
        regions,
    } = author_fill_regions(&mut author, &geometry.shapes, scale)?;
    let shape = author.add(
        IfcType::IfcShapeRepresentation,
        vec![
            A::EntityRef(context_id),
            A::String("Annotation".into()),
            A::String("Annotation2D".into()),
            refs(&items),
        ],
    );
    let pds = author.add(
        IfcType::IfcProductDefinitionShape,
        vec![A::Null, A::Null, refs(&[shape])],
    );
    let mut attrs = vec![
        A::String(r.global_id.clone()),
        owner.clone(),
        A::String(r.name.clone()),
        A::String(format!("PDF vectors, page {}: {}", r.page.page_number, fidelity.describe())),
        A::String("IfcLite:PdfVectorFills".into()),
        A::EntityRef(placement),
        A::EntityRef(pds),
    ];
    if r.schema == "IFC4X3" {
        attrs.push(A::Enum("USERDEFINED".into()));
    }
    let annotation = author.add(IfcType::IfcAnnotation, attrs);
    author.add(
        IfcType::IfcRelContainedInSpatialStructure,
        vec![
            A::String(r.containment_global_id.clone()),
            owner.clone(),
            A::Null,
            A::Null,
            refs(&[annotation]),
            A::EntityRef(r.container_id),
        ],
    );
    let property_set_id = provenance.author(&mut author, &owner, annotation)?;
    if author.plan.created.len() != reserve {
        return Err("PDF annotation allocation preflight disagrees with authored rows".into());
    }
    source.install_authored_entities(&author.entities);
    let meshes = produce_and_verify_pdf_meshes(&mut source, &author, annotation, &styled, &items)?;
    let geometry_work = verify_pdf_mesh_precision(r, &geometry, &regions, &meshes, rtc_offset)?;
    let source_ifc_sha256 = sha256_hex(bytes);
    let mut digest = Sha256Writer::new();
    digest.bytes(ALGORITHM.as_bytes());
    digest.bytes(b"\0");
    digest.bytes(source_ifc_sha256.as_bytes());
    digest.bytes(serde_json::to_vec(r).map_err(|e| e.to_string())?);
    // The clip selects which page content converts, so it is request
    // identity, bound exactly as the prepared page binds it (#14048). An
    // unclipped plan keeps its digest.
    if let Some(clip) = conversion_clip_pdf {
        digest.bytes(b"conversion-clip-pdf\0");
        digest.bytes(serde_json::to_vec(&clip).map_err(|e| e.to_string())?);
    }
    Ok(PdfFillAnnotationPlan {
        plan: author.plan,
        annotation_id: annotation,
        property_set_id,
        meshes,
        coordinate_space: "ifc-z-up",
        rtc_offset,
        frame: r.frame.clone(),
        source_ifc_sha256,
        source_pdf_sha256: r.page.pdf_sha256.clone(),
        page_number: r.page.page_number,
        request_sha256: digest.finish_hex(),
        algorithm: ALGORITHM,
        calibration_key: r.page.calibration_key.clone(),
        tolerance_metres: r.page.tolerance_metres,
        grid_size_metres: geometry.grid_metres,
        geometry_work,
        regions,
        fidelity: prepared.fidelity,
    })
}

#[cfg(test)]
#[path = "pdf_fill_tests.rs"]
mod tests;
