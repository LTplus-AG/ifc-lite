// SPDX-License-Identifier: MPL-2.0
//! Persistent IFC face identity (#7955 M11-F). `FaceKey{item, via, role}` is
//! derived by source-surface incidence over the part's own Boolean lineage and
//! cross-checked against the kernel's revision-local faces; it is never a
//! `GetFaces` index. Unattributable or ambiguous parts refuse the product.
use super::face_attribution::{candidates, resolve, Candidates, Choice, Halt, Operand, Support, Unproven};
use super::face_surfaces::{self, NoFaces};
use super::{Context, Requirement, ShapeOnlyProduct};
use super::super::publication::{FaceKey, PartFaces, ShapePart};
use super::super::runtime::{NumericalReceipt, ReceiptEvidence};
use super::super::value::RuntimeRealization;
use super::super::{OwnedResourceContext, RetainedExecutionError, Storage};
use ifc_lite_geometry::{program::transactions::relative_frame, resource, BoolOp};
use std::sync::Arc;

/// One part's construction leaves in left-first lineage order, or why none exist.
pub(in super::super) type FaceSources = Result<Vec<Operand>, Unproven>;

fn charge(work: usize, live_bytes: usize) -> Result<(), RetainedExecutionError> {
    resource::charge(resource::Cost { work: work as u64, live_bytes: live_bytes as u64, ..Default::default() })
        .map_err(RetainedExecutionError::Stopped)?.retain();
    Ok(())
}

/// Column-major `a * b`.
fn compose(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    std::array::from_fn(|i| (0..4).map(|k| a[k * 4 + i % 4] * b[i / 4 * 4 + k]).sum())
}
fn transposed(m: &[f64; 16]) -> [f64; 16] { std::array::from_fn(|i| m[i % 4 * 4 + i / 4]) }
/// Column-major inverse of a sealed affine copy, through the shared row-major home.
fn inverse(m: &[f64; 16]) -> Option<[f64; 16]> {
    ifc_lite_geometry::math::mat4::affine_inverse(&transposed(m)).map(|r| transposed(&r))
}
fn determinant(m: &[f64; 16]) -> f64 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2])
}
/// Spectral norm of the linear part (power iteration on LᵀL; exactly 1 when rigid).
fn stretch(m: &[f64; 16]) -> f64 {
    let apply = |v: [f64; 3], t: bool| -> [f64; 3] {
        std::array::from_fn(|i| (0..3).map(|k| if t { m[i * 4 + k] } else { m[k * 4 + i] } * v[k]).sum())
    };
    let mut v = [1., 0.7548776662466927, 0.5698402909980532];
    let mut norm = 1.;
    for _ in 0..64 {
        let w = apply(apply(v, false), true);
        norm = w.iter().map(|x| x * x).sum::<f64>().sqrt();
        if !(norm > 0.) { return f64::NAN; }
        v = w.map(|x| x / norm);
    }
    norm.sqrt()
}
const MAX_LINEAGE_NODES: usize = 8192;
const IDENTITY: [f64; 16] = [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.];

/// Places every construction leaf in the part's frame through each Boolean's
/// own sealed frames (operand evaluation frames at its issuance; later
/// placements move the whole result rigidly). Subtracted leaves are reversed;
/// an M3 cut's sealed opening is the `via` of its cutter subtree.
pub(in super::super) fn sources<R: NumericalReceipt>(root: &Arc<RuntimeRealization<R>>, layered: bool)
    -> Result<FaceSources, RetainedExecutionError> {
    let unattributed = |entity| Ok(Err(Unproven::Unattributed { entity }));
    let mut operands = Vec::new();
    // (node, node evaluation <- part, orientation, via, removed material)
    let mut stack = vec![(root, IDENTITY, 1., 0, false)];
    let mut visits = 0;
    while let Some((node, from_part, sign, via, subtracted)) = stack.pop() {
        // Shared operands (`A ∪ A`) expand a DAG into a tree: bound the expansion.
        visits += 1;
        if visits > MAX_LINEAGE_NODES { return unattributed(None); }
        charge(1, 0)?;
        match node.kind.evidence() {
            ReceiptEvidence::Construction(completion) => {
                let request = completion.request();
                // M4 removes every interface cap before attribution. Derived
                // band cutters supply NO final source surface: every survivor
                // must still match the host/opening lineage below.
                if layered && matches!(request.recipe(), ifc_lite_geometry::document::RetainedRecipe::Prism(p)
                    if p.role == ifc_lite_geometry::document::PrismRole::LayerRegion) { continue; }
                let item = request.recipe().solid_id();
                let (faces, region) = match face_surfaces::faces(request.recipe(), request.payload()) {
                    Ok(faces) => faces,
                    // M5/M6 halfspace and M4 band provenance join here through their hooks.
                    Err(NoFaces::Hook(id)) => return unattributed(Some(id)),
                    Err(NoFaces::Malformed) => return unattributed(Some(item)),
                };
                let setup: usize = faces.iter().map(|f| match &f.support { Support::Tube { curve, .. } => curve.setup_cost(), _ => 1 }).sum();
                let pieces: usize = faces.iter().map(|f| match &f.extent { super::face_attribution::Extent::Row { triangles, .. } => triangles.len(), _ => 0 }).sum();
                charge(setup, std::mem::size_of::<Operand>() + pieces * std::mem::size_of::<[[f64; 3]; 3]>()
                    + faces.len() * std::mem::size_of::<super::face_attribution::SourceFace>())?;
                let stretch = stretch(&from_part);
                if !stretch.is_finite() { return unattributed(Some(item)); }
                let rows_identify_faces = Arc::ptr_eq(node, root) && face_surfaces::is_face_set(request.recipe());
                let request = face_surfaces::is_face_set(request.recipe()).then(|| request.clone());
                operands.push(Operand { item, via, from_part, sign, stretch, faces, region, rows_identify_faces, request, subtracted });
            }
            ReceiptEvidence::Boolean { operation, world_from_left, world_from_right, world_from_evaluation, .. } => {
                let [Some(left), Some(right)] = &node._inputs else { return unattributed(None) };
                let place = |world: &[f64; 16]| relative_frame(*world, *world_from_evaluation).map(|m| compose(&m, &from_part));
                let (Ok(left_frame), Ok(right_frame)) = (place(world_from_left), place(world_from_right))
                    else { return unattributed(None) };
                let flip = if operation == BoolOp::Difference { -sign } else { sign };
                stack.push((right, right_frame, flip, node.opening.unwrap_or(via), subtracted || operation == BoolOp::Difference));
                stack.push((left, left_frame, sign, via, subtracted));
            }
            // A sealed affine copy keeps its input's surfaces, mapped by its matrix (mirrors reverse them).
            ReceiptEvidence::Affine { column_major, .. } => {
                let ([Some(input), None], Some(back)) = (&node._inputs, inverse(column_major)) else { return unattributed(None) };
                stack.push((input, compose(&back, &from_part), sign * determinant(column_major).signum(), via, subtracted));
            }
        }
    }
    Ok(Ok(operands))
}

fn refuse(unproven: Unproven) -> RetainedExecutionError {
    match unproven {
        Unproven::Unattributed { entity } => RetainedExecutionError::FaceProvenance { cause: "unattributed", entity },
        Unproven::Ambiguous { entity } => RetainedExecutionError::FaceProvenance { cause: "ambiguous", entity },
    }
}

fn halt(halt: Halt) -> RetainedExecutionError {
    match halt { Halt::Unproven(unproven) => refuse(unproven), Halt::Stopped(stop) => RetainedExecutionError::Stopped(stop) }
}

pub(super) fn apply(product: &mut ShapeOnlyProduct, context: &Context<'_>) -> Result<Vec<Requirement>, RetainedExecutionError> {
    let ShapeOnlyProduct { parts, _storage: storage, normal_planar_fallbacks, .. } = product;
    if parts.len() != context.faces.len() { return Err(refuse(Unproven::Unattributed { entity: None })); }
    for (part, sources) in parts.iter_mut().zip(context.faces) {
        let operands = sources.as_ref().map_err(|unproven| refuse(*unproven))?;
        // Curved incidence is bounded by the chord the kernel tessellated with.
        *normal_planar_fallbacks += attribute(part, operands, context.chord_metres, storage, context.resources)?;
    }
    Ok(vec![Requirement::PersistentFaces])
}

/// Live bytes of candidate matches accumulated before they are charged.
const MATCH_CHARGE_CHUNK: usize = 64 * 1024;
/// Corner normal for a sliver of a planeless authored row: kept unit, never a source plane.
const NO_PLANE_STAND_IN: [f64; 3] = [0., 0., 1.];

fn hold(held: &mut Storage, resources: &OwnedResourceContext, pending: &mut usize) -> Result<(), RetainedExecutionError> {
    if *pending == 0 { return Ok(()); }
    held.charge(resources, resource::Cost { live_bytes: *pending as u64, ..Default::default() })?;
    *pending = 0;
    Ok(())
}

/// Keys one part's triangles and returns its planar fallbacks. Only the published table
/// and triangle keys are charged to the product's `storage`; the working lists live on
/// a local scratch that refunds them when the part is done (#14048).
fn attribute(part: &mut ShapePart, operands: &[Operand], chord: f64, storage: &mut Storage,
    resources: &OwnedResourceContext) -> Result<usize, RetainedExecutionError> {
    let mut scratch = Storage::default();
    let mut fallbacks = 0;
    let count = part.indices.len() / 3;
    if part.revision_local_faces.len() != count { return Err(refuse(Unproven::Unattributed { entity: None })); }
    // Per triangle and source face; swept-disk foot points and row scans charge their own work.
    let work: usize = operands.iter().map(|o| o.faces.len()).sum();
    let mut order: Vec<usize> = Vec::new();
    scratch.reserve(resources, &mut order, count)?;
    order.extend(0..count);
    order.sort_unstable_by_key(|&t| (part.revision_local_faces[t], t));
    let mut choices: Vec<Choice> = Vec::new();
    scratch.reserve(resources, &mut choices, count)?;
    choices.resize(count, (0, 0));
    let mut start = 0;
    while start < order.len() {
        let id = part.revision_local_faces[order[start]];
        let mut end = start + 1;
        while end < order.len() && part.revision_local_faces[order[end]] == id { end += 1; }
        let face = &order[start..end];
        start = end;
        let key = if let [Operand { rows_identify_faces: true, faces, item, .. }] = operands {
            charge(face.len(), 0)?;
            if id as usize >= faces.len() { return Err(refuse(Unproven::Unattributed { entity: Some(*item) })); }
            (0, id as usize)
        } else {
            // Held only while this kernel face resolves; dropping it refunds every list.
            // Reserving the lists charges one work unit per triangle as well.
            let mut held = Storage::default();
            let mut lists = Vec::new();
            held.reserve(resources, &mut lists, face.len())?;
            let mut pending = 0;
            for &t in face {
                charge(work, 0)?;
                let corner = |i: u32| -> Option<[f64; 3]> {
                    let at = (i as usize).checked_mul(3)?;
                    part.positions.get(at..at + 3).map(|p| [p[0], p[1], p[2]])
                };
                let (Some(a), Some(b), Some(c)) = (corner(part.indices[3 * t]), corner(part.indices[3 * t + 1]),
                    corner(part.indices[3 * t + 2])) else { return Err(refuse(Unproven::Unattributed { entity: None })) };
                let found: Candidates = candidates(operands, &[a, b, c], chord).map_err(halt)?;
                // Each triangle's matches are charged as they accumulate, a chunk at a time.
                pending += found.matches.capacity() * std::mem::size_of::<(Choice, bool)>();
                lists.push(found);
                if pending >= MATCH_CHARGE_CHUNK { hold(&mut held, resources, &mut pending)?; }
            }
            hold(&mut held, resources, &mut pending)?;
            resolve(operands, &lists, chord).map_err(refuse)?
        };
        match operands[key.0].faces[key.1].support {
            Support::Plane { origin, normal } => {
                let fell_back = super::normals::apply_plane(
                    part,&operands[key.0].from_part,origin,normal,face,resources)?;
                fallbacks += usize::from(fell_back);
                // An authored row has no kernel face to smooth over: a warped row keeps its
                // facets, and a sliver with no facet of its own takes the row's plane.
                if fell_back && operands[key.0].rows_identify_faces {
                    super::normals::apply_row_facets(part,normal,face,resources)?;
                }
            }
            // A planeless row that still publishes slivers has no direction to give them: they
            // keep any facet of their own, else the stand-in, and count as a fallback (#14048).
            Support::NoPlane if operands[key.0].rows_identify_faces => {
                super::normals::apply_row_facets(part,NO_PLANE_STAND_IN,face,resources)?;
                fallbacks += 1;
            }
            _ => {}
        }
        for &t in face { choices[t] = key; }
    }
    let mut used: Vec<Choice> = Vec::new();
    scratch.reserve(resources, &mut used, count)?;
    used.extend_from_slice(&choices);
    used.sort_unstable();
    used.dedup();
    let mut table = Vec::new();
    storage.reserve(resources, &mut table, used.len())?;
    for &(o, f) in &used {
        let mut role = operands[o].faces[f].role.to_string();
        if let Some(layer) = part.layer { role = format!("{role};band({})", layer.index); }
        charge(1, role.len())?;
        table.push(FaceKey { item: operands[o].item, via: operands[o].via, role });
    }
    let mut triangles = Vec::new();
    storage.reserve(resources, &mut triangles, count)?;
    triangles.extend(choices.iter().map(|c| used.binary_search(c).unwrap_or(0) as u32));
    part.faces = Some(PartFaces { table, triangles });
    Ok(fallbacks)
}

#[cfg(test)]
#[path = "faces_tests.rs"]
mod tests;
