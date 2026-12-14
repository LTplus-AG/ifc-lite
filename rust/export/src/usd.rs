// SPDX-License-Identifier: MPL-2.0
//! OpenUSD (**USDA** ASCII) exporter — a real `.usda` stage, not the USD-flavored
//! JSON that IFCX emits. Produces a **Z-up** scene graph of `Xform` prims mirroring
//! the IFC spatial hierarchy (Project → Site → Building → Storey → element); each
//! geometry-bearing element carries `UsdGeomMesh` prims with `UsdPreviewSurface`
//! materials and IFC metadata as namespaced custom attributes. Opens in usdview /
//! Blender / Omniverse; targets `usdchecker` validity.
//!
//! Geometry source = `ifc_lite_processing::process_geometry` (Z-up, **metres** — the
//! router bakes the length-unit scale at mesh time). So the stage is authored
//! `upAxis = "Z"`, `metersPerUnit = 1` with NO basis/scale conversion (unlike glTF).
//!
//! Precision: each `MeshData` stores object-local f32 `positions` relative to a per-mesh
//! f64 `origin` (the RTC/placement offset). We author `positions` verbatim as local
//! `point3f[]` and carry `origin` as a **double3 `xformOp:translate`** on each Mesh
//! prim — so a georeferenced / national-grid model keeps full f64 placement precision
//! with small (object-scale) f32 vertices, at any model extent. Element Xforms are pure
//! identity grouping. The frame the pipeline baked in (its RTC offset and, for a
//! site-local model, the site rotation) is restored ONCE, as a `matrix4d` on `/World`
//! (`MeshFrame::world_matrix`, #7684), so the stage lands at the model's IFC world
//! coordinates, where the GLB puts it, while every vertex stays small.
//!
//! Emission (`emit`) and lexical helpers (`fmt`) live in submodules; this file is the
//! orchestration; the geometry pass and emittable-mesh gate are shared with the
//! Rhino scene in `crate::scene_input`.

mod emit;
mod fmt;
mod instance;
mod material;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;

use ifc_lite_processing::{process, InstanceRecord, MeshData};

use crate::error::ExportError;
use crate::ifc5::{project_name, spatial_children};
use crate::scene_input::gather_with;
use crate::model::{build_export_model, EntityRow};
use emit::{emit_material, emit_prim, write_header, Ctx};
use fmt::{fmt_matrix4d, Namer};
use material::{Finishes, MaterialKey};

/// Deepest spatial nesting the recursive emitter follows before it stops recursing
/// (the subtree is then caught by the leftover / Unassigned pass). IFC spatial trees
/// are shallow; this only guards against a pathological / cyclic aggregation graph
/// blowing the stack.
const MAX_DEPTH: usize = 64;

/// Options for USD (USDA) export.
pub struct UsdOptions {
    /// Opt into material-layer wall slicing; default false.
    pub layer_slicing: bool,
    /// Written to `customLayerData.author` (a bare `author` layer metadatum is
    /// unregistered and would fail `usdchecker`).
    pub author: String,
    /// Deduplicate repeated mapped geometry via referenced prototypes (file-size win).
    /// Default `true`; set `false` for the plain all-baked path (e.g. maximal
    /// tool compatibility).
    pub instancing: bool,
}

impl Default for UsdOptions {
    fn default() -> Self {
        Self {
            layer_slicing: false,
            author: "ifc-lite".to_string(),
            instancing: true,
        }
    }
}

/// Index occurrences and register their materials after the full meshes.
fn index_instance_materials<'a>(
    instances: &'a [InstanceRecord],
    finishes: &Finishes,
    materials: &mut BTreeMap<MaterialKey, [f32; 4]>,
) -> HashMap<u32, (&'a InstanceRecord, MaterialKey)> {
    instances
        .iter()
        .enumerate()
        .map(|(index, rec)| {
            let key = MaterialKey::new(rec.color, finishes.instances[index]);
            materials.entry(key).or_insert(rec.color);
            (rec.express_id, (rec, key))
        })
        .collect()
}

/// Collect sorted template prototype ids and their fallback mesh origins.
fn collect_prototypes(
    instances: &[InstanceRecord],
    meshes_by_id: &HashMap<u32, Vec<(&MeshData, MaterialKey)>>,
) -> (Vec<u32>, HashMap<u32, [f64; 3]>) {
    let mut template_origin: HashMap<u32, [f64; 3]> = HashMap::new();
    let mut proto_ids: Vec<u32> = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    for r in instances {
        let tid = r.template_express_id;
        if seen.insert(tid) {
            proto_ids.push(tid);
            if let Some((m, _)) = meshes_by_id.get(&tid).and_then(|v| v.first()) {
                template_origin.insert(tid, m.origin);
            }
        }
    }
    proto_ids.sort_unstable();
    (proto_ids, template_origin)
}

/// Build `(display-name, ifc-type)` metadata per id from model rows, project,
/// and mesh/instance fallbacks so geometry-only elements still get typed prims.
fn build_entity_info(
    content: &[u8],
    entities: &[EntityRow],
    mesh_order: &[u32],
    meshes_by_id: &HashMap<u32, Vec<(&MeshData, MaterialKey)>>,
    instances: &[InstanceRecord],
    project: Option<u32>,
) -> HashMap<u32, (String, String)> {
    let mut info: HashMap<u32, (String, String)> = HashMap::new();
    for e in entities {
        info.insert(e.express_id, (e.name.clone().unwrap_or_default(), e.ifc_type.clone()));
    }
    if let Some(pid) = project {
        info.entry(pid)
            .or_insert_with(|| (project_name(content, pid), "IfcProject".to_string()));
    }
    for id in mesh_order {
        if !info.contains_key(id) {
            if let Some((m, _)) = meshes_by_id.get(id).and_then(|v| v.first()) {
                info.insert(*id, (m.name.clone().unwrap_or_default(), m.ifc_type.clone()));
            }
        }
    }
    for r in instances {
        info.entry(r.express_id)
            .or_insert_with(|| (r.name.clone().unwrap_or_default(), r.ifc_type.clone()));
    }
    info
}

/// Emit geometry-bearing ids the spatial tree walk did not reach under `/World/Unassigned`
/// (or directly under `/World` when the model has no project root).
fn emit_leftovers(
    out: &mut String,
    ctx: &Ctx<'_>,
    project: Option<u32>,
    all_ids: &[u32],
    emitted: &mut HashSet<u32>,
    world_names: &mut Namer,
) {
    let leftover: Vec<u32> = all_ids.iter().copied().filter(|id| !emitted.contains(id)).collect();
    if leftover.is_empty() {
        return;
    }
    if project.is_some() {
        // Park them under a synthetic sibling so the project tree stays clean.
        world_names.reserve("Unassigned");
        out.push_str("\n    def Xform \"Unassigned\"\n    {\n");
        // A leftover id may itself have spatial children; `emit_prim` recurses, so
        // that subtree lands under Unassigned. Later `leftover` iterations for those
        // same ids no-op via the `emitted` guard — no drop, no double-emit.
        let mut un_names = Namer::new();
        for id in &leftover {
            emit_prim(out, ctx, *id, 2, 0, emitted, &mut un_names);
        }
        out.push_str("    }\n");
    } else {
        // No project at all → emit meshed elements directly under /World.
        for id in &leftover {
            emit_prim(out, ctx, *id, 1, 0, emitted, world_names);
        }
    }
}

/// Export the model in `content` (raw IFC/STEP bytes) as a `.usda` (ASCII USD) string.
///
/// Fail-closed like the GLB exporters: a model with no emittable mesh and no
/// instance occurrence is [`ExportError::NoRenderGeometry`], not a stage of
/// empty `Xform`s reported as success (#7695, EXPORT-GEOM-15). It is decided
/// before the attribute and relationship passes, so a refusal costs one
/// meshing pass.
pub fn export_usd(content: &[u8], opts: &UsdOptions) -> Result<String, ExportError> {
    // Instancing-on when requested and every instance is safe; else the plain baked path.
    let (input, finishes) = gather_with(opts.instancing, opts.layer_slicing, None, |req| {
        let mut finishes = Finishes::default();
        let features = req.features.finishes(true);
        let result = process(content, &req.features(features), &mut finishes);
        (result, finishes)
    });
    let result = &input.result;

    // Emittable meshes (`scene_input::mesh_emittable`): the glTF `mesh_visible` sanity
    // gate plus all-finite coordinates and in-range indices, so a degenerate mesh can
    // never emit non-finite `point3f`/`normal3f` (an usda parse error) or an
    // out-of-range `faceVertexIndices` (an usdchecker error).
    // Group full meshes by express id (an element may produce several submeshes), keeping a
    // first-appearance ORDER so the Unassigned bucket and output stay deterministic.
    let mut materials = BTreeMap::new();
    let mut meshes_by_id: HashMap<u32, Vec<(&MeshData, MaterialKey)>> = HashMap::new();
    let mut mesh_order: Vec<u32> = Vec::new();
    {
        let mut seen: HashSet<u32> = HashSet::new();
        for (index, m) in input.emittable_with_indices() {
            if seen.insert(m.express_id) {
                mesh_order.push(m.express_id);
            }
            let key = MaterialKey::new(m.color, finishes.meshes[index]);
            materials.entry(key).or_insert(m.color);
            meshes_by_id.entry(m.express_id).or_default().push((m, key));
        }
    }

    // De-baked instance occurrences (empty unless instancing is active + safe).
    let instances = input.instances();
    let instances_by_id = index_instance_materials(instances, &finishes, &mut materials);

    // One prototype per referenced template (sorted); its origin composes each occurrence's
    // local→world transform. Same mesh backs the prototype geometry AND its origin.
    let (proto_ids, template_origin) = collect_prototypes(instances, &meshes_by_id);

    // Ordered union of every geometry-bearing id (full meshes + instances) for the info
    // fallback and the leftover/Unassigned join — nothing with geometry is dropped.
    let mut all_ids: Vec<u32> = mesh_order.clone();
    {
        let mut seen: HashSet<u32> = mesh_order.iter().copied().collect();
        for r in instances {
            if seen.insert(r.express_id) {
                all_ids.push(r.express_id);
            }
        }
    }

    crate::error::require_render_geometry(all_ids.len())?;

    // Attribute rows (GlobalId / class / Name / psets / quantities), keyed by id.
    let model = build_export_model(content);
    let by_id: HashMap<u32, &EntityRow> =
        model.entities.iter().map(|e| (e.express_id, e)).collect();

    // (display-name, ifc-type) per id: rows first, then the IfcProject (not an IfcProduct →
    // not in the model), then meshed/instanced ids lacking a row (fall back to the mesh's or
    // instance record's own metadata so a geometry-only element still gets a typed prim).
    let (children, project) = spatial_children(content);
    let info = build_entity_info(content, &model.entities, &mesh_order, &meshes_by_id, instances, project);

    let ctx = Ctx {
        children: &children,
        info: &info,
        by_id: &by_id,
        meshes_by_id: &meshes_by_id,
        instances_by_id: &instances_by_id,
        template_origin: &template_origin,
    };

    // ── Emit ────────────────────────────────────────────────────────────────
    let mut out = String::new();
    write_header(&mut out, opts, content);

    // Root /World Xform: the baked frame back to IFC world (per-mesh placement
    // rides each Mesh's transform below it). Omitted for a raw-IFC model, which
    // has nothing to restore.
    out.push_str("def Xform \"World\"\n{\n");
    if result.frame.needs_shift() {
        // Column-major, so each 4-chunk is a USD row (the image of one axis).
        let m = result.frame.world_matrix();
        let rows: [[f64; 4]; 4] = std::array::from_fn(|c| std::array::from_fn(|r| m[c * 4 + r]));
        writeln!(out, "    matrix4d xformOp:transform = {}", fmt_matrix4d(&rows)).ok();
        out.push_str("    uniform token[] xformOpOrder = [\"xformOp:transform\"]\n");
    }

    // Materials under /World/Looks.
    let mut world_names = Namer::new();
    world_names.reserve("Looks");
    world_names.reserve("Prototypes");
    if !materials.is_empty() {
        out.push_str("\n    def Scope \"Looks\"\n    {\n");
        for (key, color) in materials {
            emit_material(&mut out, 2, key, color);
        }
        out.push_str("    }\n");
    }

    // Instancing prototypes (`class Mesh`) referenced by the occurrences below.
    if !proto_ids.is_empty() {
        out.push_str("\n    def Scope \"Prototypes\"\n    {\n");
        for tid in &proto_ids {
            if let Some((m, _)) = meshes_by_id.get(tid).and_then(|v| v.first()) {
                instance::emit_prototype(&mut out, 2, &instance::proto_name(*tid), m);
            }
        }
        out.push_str("    }\n");
    }

    let mut emitted: HashSet<u32> = HashSet::new();

    // Spatial subtree from the project (recursive DFS, first-parent-wins).
    if let Some(pid) = project {
        emit_prim(&mut out, &ctx, pid, 1, 0, &mut emitted, &mut world_names);
    }

    // Leftover geometry-bearing ids the spatial walk never reached (type-product meshes,
    // instances/elements outside the spatial tree). NEVER silently dropped.
    emit_leftovers(&mut out, &ctx, project, &all_ids, &mut emitted, &mut world_names);

    out.push_str("}\n");
    Ok(out)
}

#[cfg(test)]
mod tests;
