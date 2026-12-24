// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Adversarial end-to-end tests for GLB export (compiles identically against
//! both `main` and the unified writer so regressions vs pre-existing bugs are
//! separated cleanly):
//! - Finding 1: outward-oriented `IfcFacetedBrep` (no authored normals) in a
//!   shared `IfcRepresentationMap` must not be silently dropped
//! - Finding 2: exact 8-bit colours (`100/255` vs `101/255`) and near-opaque
//!   alpha (`254/255` vs `1.0`) must stay distinct
//! - Finding 3: `1e39 m` placement overflowing `f32` on the scene root must be
//!   refused as `ExportError::Serialization`
//! - Finding 4: sheared mapped copies at 0, 40 km, and 2,600 km from another
//!   copy must keep sub-mm precision and non-sheared glTF node matrices
//! - Hidden first copies (`hidden`, `isolated`, `hidden_types`), mirrored
//!   copies, geometry at 0 / 40 km / 2,600 km and 900 m touching walls,
//!   >65,535-vertex meshes, many unique products, and clipped mapped copies.

use std::collections::BTreeMap;

use ifc_lite_export::{try_export_glb_with_stats, ExportError, GltfOptions};
use serde_json::Value;

const GLB_MAGIC: u32 = 0x4654_6C67; // "glTF"
const CHUNK_JSON: u32 = 0x4E4F_534A; // "JSON"
const CHUNK_BIN: u32 = 0x004E_4942; // "BIN\0"
const UNSIGNED_SHORT: u64 = 5123;
const UNSIGNED_INT: u64 = 5125;
const FLOAT: u64 = 5126;

struct ParsedGlb {
    json: Value,
    bin: Vec<u8>,
}

struct ExtractedProduct {
    triangles_yup: Vec<[[f64; 3]; 3]>,
    base_colors: Vec<[f64; 4]>,
    alpha_modes: Vec<Option<String>>,
    material_indices: Vec<usize>,
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes(bytes[off..off + 4].try_into().unwrap())
}

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes(bytes[off..off + 2].try_into().unwrap())
}

fn read_f32_le(bytes: &[u8], off: usize) -> f32 {
    f32::from_le_bytes(bytes[off..off + 4].try_into().unwrap())
}

fn mat4_identity() -> [f64; 16] {
    [
        1.0, 0.0, 0.0, 0.0, //
        0.0, 1.0, 0.0, 0.0, //
        0.0, 0.0, 1.0, 0.0, //
        0.0, 0.0, 0.0, 1.0,
    ]
}

/// Column-major 4x4 multiply (glTF convention).
fn mat4_mul_col(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = (0..4).map(|k| a[k * 4 + r] * b[c * 4 + k]).sum();
        }
    }
    out
}

fn mat4_transform_col(m: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ]
}

fn mat4_from_trs(t: [f64; 3], q: [f64; 4], s: [f64; 3]) -> [f64; 16] {
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    let (xx, yy, zz) = (x * x, y * y, z * z);
    let (xy, xz, yz) = (x * y, x * z, y * z);
    let (wx, wy, wz) = (w * x, w * y, w * z);
    [
        (1.0 - 2.0 * (yy + zz)) * s[0],
        (2.0 * (xy + wz)) * s[0],
        (2.0 * (xz - wy)) * s[0],
        0.0,
        (2.0 * (xy - wz)) * s[1],
        (1.0 - 2.0 * (xx + zz)) * s[1],
        (2.0 * (yz + wx)) * s[1],
        0.0,
        (2.0 * (xz + wy)) * s[2],
        (2.0 * (yz - wx)) * s[2],
        (1.0 - 2.0 * (xx + yy)) * s[2],
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]
}

fn node_local_matrix(node: &Value, f32_trunc: bool) -> [f64; 16] {
    let cast = |v: f64| if f32_trunc { (v as f32) as f64 } else { v };
    if let Some(arr) = node.get("matrix").and_then(Value::as_array) {
        assert_eq!(arr.len(), 16, "node.matrix must have 16 elements");
        assert!(
            node.get("translation").is_none()
                && node.get("rotation").is_none()
                && node.get("scale").is_none(),
            "glTF forbids both matrix and TRS on the same node"
        );
        let m: [f64; 16] = std::array::from_fn(|i| {
            let v = arr[i].as_f64().expect("finite matrix entry");
            assert!((v as f32).is_finite(), "node.matrix[{i}]={v} overflows f32");
            cast(v)
        });
        assert_no_shear_col_major(&m);
        return m;
    }
    let read_arr = |name: &str, default: &[f64]| -> Vec<f64> {
        match node.get(name).and_then(Value::as_array) {
            Some(a) => a
                .iter()
                .map(|x| {
                    let v = x.as_f64().unwrap_or_else(|| panic!("non-finite {name}"));
                    assert!((v as f32).is_finite(), "node.{name} entry {v} overflows f32");
                    cast(v)
                })
                .collect(),
            None => default.to_vec(),
        }
    };
    let t = read_arr("translation", &[0.0, 0.0, 0.0]);
    let r = read_arr("rotation", &[0.0, 0.0, 0.0, 1.0]);
    let s = read_arr("scale", &[1.0, 1.0, 1.0]);
    mat4_from_trs([t[0], t[1], t[2]], [r[0], r[1], r[2], r[3]], [s[0], s[1], s[2]])
}

/// glTF 2.0 §3.7.3.1: every node matrix must be TRS-decomposable (no shear).
fn assert_no_shear_col_major(m: &[f64; 16]) {
    assert!(
        m[3].abs() < 1e-6 && m[7].abs() < 1e-6 && m[11].abs() < 1e-6 && (m[15] - 1.0).abs() < 1e-6,
        "non-affine bottom row in node.matrix: {:?}",
        [m[3], m[7], m[11], m[15]]
    );
    let col = |c: usize| [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let c = [col(0), col(1), col(2)];
    let len = [dot(c[0], c[0]).sqrt(), dot(c[1], c[1]).sqrt(), dot(c[2], c[2]).sqrt()];
    for (k, &l) in len.iter().enumerate() {
        assert!(l.is_finite() && l > 1e-12, "degenerate column {k} in node.matrix (len={l})");
    }
    for (i, j) in [(0, 1), (0, 2), (1, 2)] {
        let cos = dot(c[i], c[j]).abs() / (len[i] * len[j]);
        assert!(cos <= 1e-4, "sheared glTF node.matrix: |cos(col{i}, col{j})| = {cos} (matrix={m:?})");
    }
}

fn parse_and_validate_glb(glb: &[u8], expect_metadata: bool) -> ParsedGlb {
    assert!(glb.len() >= 28, "GLB too short");
    assert_eq!(read_u32_le(glb, 0), GLB_MAGIC, "bad GLB magic");
    assert_eq!(read_u32_le(glb, 4), 2, "bad GLB version");
    assert_eq!(read_u32_le(glb, 8) as usize, glb.len(), "GLB header length mismatch");

    let json_len = read_u32_le(glb, 12) as usize;
    assert_eq!(read_u32_le(glb, 16), CHUNK_JSON, "chunk 0 must be JSON");
    assert_eq!(json_len % 4, 0, "JSON chunk not 4-byte aligned");
    let json_end = 20 + json_len;
    let json: Value = serde_json::from_slice(&glb[20..json_end]).expect("valid glTF JSON");

    let bin_len = read_u32_le(glb, json_end) as usize;
    assert_eq!(read_u32_le(glb, json_end + 4), CHUNK_BIN, "chunk 1 must be BIN");
    assert_eq!(bin_len % 4, 0, "BIN chunk not 4-byte aligned");
    assert_eq!(json_end + 8 + bin_len, glb.len(), "trailing bytes past BIN chunk");
    let bin = glb[json_end + 8..].to_vec();

    let views = json["bufferViews"].as_array().expect("bufferViews array");
    let accessors = json["accessors"].as_array().expect("accessors array");
    for (ai, acc) in accessors.iter().enumerate() {
        let bv_idx = acc["bufferView"].as_u64().expect("bufferView") as usize;
        let bv = &views[bv_idx];
        let bv_off = bv["byteOffset"].as_u64().unwrap_or(0) as usize;
        let bv_len = bv["byteLength"].as_u64().expect("byteLength") as usize;
        assert!(bv_off + bv_len <= bin.len(), "bufferView {bv_idx} exceeds BIN");
        let acc_off = acc["byteOffset"].as_u64().unwrap_or(0) as usize;
        let count = acc["count"].as_u64().expect("count") as usize;
        let comp = acc["componentType"].as_u64().expect("componentType");
        let align = match comp {
            UNSIGNED_SHORT | 5122 => 2,
            UNSIGNED_INT | FLOAT => 4,
            _ => 1,
        };
        assert_eq!((bv_off + acc_off) % align, 0, "accessor {ai} unaligned offset");
        if comp == UNSIGNED_SHORT && acc["type"].as_str() == Some("SCALAR") {
            let start = bv_off + acc_off;
            assert!(start + count * 2 <= bv_off + bv_len, "u16 accessor {ai} out of bufferView");
            for k in 0..count {
                let idx = read_u16_le(&bin, start + k * 2);
                assert!(idx < u16::MAX, "glTF primitive-restart sentinel 0xFFFF in accessor {ai}");
            }
        }
        for key in ["min", "max"] {
            if let Some(arr) = acc.get(key).and_then(Value::as_array) {
                for v in arr {
                    assert!(v.as_f64().is_some_and(|x| (x as f32).is_finite()), "non-finite accessor.{key}");
                }
            }
        }
    }

    let nodes = json["nodes"].as_array().expect("nodes array");
    for (ni, node) in nodes.iter().enumerate() {
        let _ = node_local_matrix(node, false);
        if expect_metadata && node.get("mesh").is_some() {
            assert!(
                node.get("extras").and_then(|e| e.get("expressId")).and_then(Value::as_u64).is_some(),
                "mesh-carrying node {ni} missing extras.expressId (required by packages/cache/src/glb.ts)"
            );
        }
    }

    ParsedGlb { json, bin }
}

fn read_vec3_positions(parsed: &ParsedGlb, acc_idx: usize) -> Vec<[f64; 3]> {
    let acc = &parsed.json["accessors"][acc_idx];
    let bv = &parsed.json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
    let base = bv["byteOffset"].as_u64().unwrap_or(0) as usize
        + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
    let count = acc["count"].as_u64().unwrap() as usize;
    let comp = acc["componentType"].as_u64().unwrap();
    let stride = bv["byteStride"].as_u64().unwrap_or(if comp == FLOAT { 12 } else { 8 }) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let off = base + i * stride;
        if comp == FLOAT {
            out.push([
                read_f32_le(&parsed.bin, off) as f64,
                read_f32_le(&parsed.bin, off + 4) as f64,
                read_f32_le(&parsed.bin, off + 8) as f64,
            ]);
        } else {
            let s = |o: usize| i16::from_le_bytes(parsed.bin[o..o + 2].try_into().unwrap()) as f64 / 32767.0;
            out.push([s(off), s(off + 2), s(off + 4)]);
        }
    }
    out
}

fn read_indices(parsed: &ParsedGlb, acc_idx: usize) -> Vec<usize> {
    let acc = &parsed.json["accessors"][acc_idx];
    let bv = &parsed.json["bufferViews"][acc["bufferView"].as_u64().unwrap() as usize];
    let base = bv["byteOffset"].as_u64().unwrap_or(0) as usize
        + acc["byteOffset"].as_u64().unwrap_or(0) as usize;
    let count = acc["count"].as_u64().unwrap() as usize;
    let comp = acc["componentType"].as_u64().unwrap();
    (0..count)
        .map(|i| match comp {
            UNSIGNED_SHORT => read_u16_le(&parsed.bin, base + i * 2) as usize,
            UNSIGNED_INT => read_u32_le(&parsed.bin, base + i * 4) as usize,
            other => panic!("unexpected index componentType {other}"),
        })
        .collect()
}

fn extract_products(parsed: &ParsedGlb, f32_node_transforms: bool) -> BTreeMap<u32, ExtractedProduct> {
    let nodes = parsed.json["nodes"].as_array().unwrap();
    let meshes = parsed.json["meshes"].as_array().unwrap();
    let materials = parsed.json["materials"].as_array();
    let scene_idx = parsed.json["scene"].as_u64().unwrap_or(0) as usize;
    let roots = parsed.json["scenes"][scene_idx]["nodes"].as_array().unwrap();

    let mut world_mats = vec![mat4_identity(); nodes.len()];
    let mut stack: Vec<(usize, [f64; 16])> = roots
        .iter()
        .map(|r| (r.as_u64().unwrap() as usize, mat4_identity()))
        .collect();
    while let Some((idx, parent)) = stack.pop() {
        let local = node_local_matrix(&nodes[idx], f32_node_transforms);
        let world = mat4_mul_col(&parent, &local);
        world_mats[idx] = world;
        if let Some(children) = nodes[idx].get("children").and_then(Value::as_array) {
            for c in children {
                stack.push((c.as_u64().unwrap() as usize, world));
            }
        }
    }

    let mut out: BTreeMap<u32, ExtractedProduct> = BTreeMap::new();
    for (ni, node) in nodes.iter().enumerate() {
        let Some(mesh_idx) = node.get("mesh").and_then(Value::as_u64) else { continue };
        let express_id = node
            .get("extras")
            .and_then(|e| e.get("expressId"))
            .and_then(Value::as_u64)
            .map(|id| id as u32)
            .unwrap_or(ni as u32);
        let world = &world_mats[ni];
        let det = world[0] * (world[5] * world[10] - world[6] * world[9])
            - world[4] * (world[1] * world[10] - world[2] * world[9])
            + world[8] * (world[1] * world[6] - world[2] * world[5]);
        let entry = out.entry(express_id).or_insert_with(|| ExtractedProduct {
            triangles_yup: Vec::new(),
            base_colors: Vec::new(),
            alpha_modes: Vec::new(),
            material_indices: Vec::new(),
        });
        for prim in meshes[mesh_idx as usize]["primitives"].as_array().unwrap() {
            let pos = read_vec3_positions(parsed, prim["attributes"]["POSITION"].as_u64().unwrap() as usize);
            let idx = read_indices(parsed, prim["indices"].as_u64().unwrap() as usize);
            for tri in idx.chunks_exact(3) {
                let a = mat4_transform_col(world, pos[tri[0]]);
                let b = mat4_transform_col(world, pos[tri[1]]);
                let c = mat4_transform_col(world, pos[tri[2]]);
                // glTF §3.7.4: negative determinant flips front-facing winding.
                entry.triangles_yup.push(if det < 0.0 { [a, c, b] } else { [a, b, c] });
            }
            if let (Some(mi), Some(mats)) = (prim.get("material").and_then(Value::as_u64), materials) {
                let mat = &mats[mi as usize];
                let f = mat["pbrMetallicRoughness"]["baseColorFactor"].as_array().unwrap();
                entry.base_colors.push([
                    f[0].as_f64().unwrap(),
                    f[1].as_f64().unwrap(),
                    f[2].as_f64().unwrap(),
                    f[3].as_f64().unwrap(),
                ]);
                entry.alpha_modes.push(mat.get("alphaMode").and_then(Value::as_str).map(str::to_owned));
                entry.material_indices.push(mi as usize);
            }
        }
    }
    out
}

fn product_bounds_yup(prod: &ExtractedProduct) -> ([f64; 3], [f64; 3]) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for tri in &prod.triangles_yup {
        for p in tri {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
    }
    (lo, hi)
}

fn linear_to_srgb_u8(linear: f64) -> u8 {
    let c = linear.clamp(0.0, 1.0);
    let srgb = if c <= 0.003_130_8 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
    (srgb * 255.0).round().clamp(0.0, 255.0) as u8
}

fn ifc_header() -> &'static str {
    "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('adversarial'),'2;1');\n\
FILE_NAME('adv.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0AdvProj00000000000001',$,'P',$,$,$,$,(#2),#3);\n\
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
#3=IFCUNITASSIGNMENT((#6));\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#7=IFCDIRECTION((0.,0.,1.));\n"
}

// =========================================================================
// Finding 1: outward-oriented IfcFacetedBrep (no authored normals) in a
// shared IfcRepresentationMap must not be silently dropped.
// =========================================================================

#[test]
fn finding1_mapped_faceted_brep_without_authored_normals_is_not_dropped() {
    // Outward-oriented unit cube [0,1]^3 as IfcFacetedBrep (faceted_plan emits empty normals).
    let ifc = format!(
        "{hdr}\
#10=IFCCARTESIANPOINT((0.,0.,0.));\n#11=IFCCARTESIANPOINT((1.,0.,0.));\n\
#12=IFCCARTESIANPOINT((1.,1.,0.));\n#13=IFCCARTESIANPOINT((0.,1.,0.));\n\
#14=IFCCARTESIANPOINT((0.,0.,1.));\n#15=IFCCARTESIANPOINT((1.,0.,1.));\n\
#16=IFCCARTESIANPOINT((1.,1.,1.));\n#17=IFCCARTESIANPOINT((0.,1.,1.));\n\
#20=IFCPOLYLOOP((#10,#13,#12,#11));\n#21=IFCFACEOUTERBOUND(#20,.T.);\n#22=IFCFACE((#21));\n\
#23=IFCPOLYLOOP((#14,#15,#16,#17));\n#24=IFCFACEOUTERBOUND(#23,.T.);\n#25=IFCFACE((#24));\n\
#26=IFCPOLYLOOP((#10,#11,#15,#14));\n#27=IFCFACEOUTERBOUND(#26,.T.);\n#28=IFCFACE((#27));\n\
#29=IFCPOLYLOOP((#12,#13,#17,#16));\n#30=IFCFACEOUTERBOUND(#29,.T.);\n#31=IFCFACE((#30));\n\
#32=IFCPOLYLOOP((#10,#14,#17,#13));\n#33=IFCFACEOUTERBOUND(#32,.T.);\n#34=IFCFACE((#33));\n\
#35=IFCPOLYLOOP((#11,#12,#16,#15));\n#36=IFCFACEOUTERBOUND(#35,.T.);\n#37=IFCFACE((#36));\n\
#38=IFCCLOSEDSHELL((#22,#25,#28,#31,#34,#37));\n\
#39=IFCFACETEDBREP(#38);\n\
#40=IFCSHAPEREPRESENTATION(#2,'Body','Brep',(#39));\n\
#41=IFCREPRESENTATIONMAP(#5,#40);\n\
#42=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#50=IFCCARTESIANPOINT((0.,0.,0.));\n#51=IFCAXIS2PLACEMENT3D(#50,$,$);\n#52=IFCLOCALPLACEMENT($,#51);\n\
#53=IFCMAPPEDITEM(#41,#42);\n#54=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#53));\n\
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n\
#100=IFCBUILDINGELEMENTPROXY('0AdvBrp000000000000100',$,'B1',$,$,#52,#55,$,.NOTDEFINED.);\n\
#60=IFCCARTESIANPOINT((5.,0.,0.));\n#61=IFCAXIS2PLACEMENT3D(#60,$,$);\n#62=IFCLOCALPLACEMENT($,#61);\n\
#63=IFCMAPPEDITEM(#41,#42);\n#64=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#63));\n\
#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));\n\
#200=IFCBUILDINGELEMENTPROXY('0AdvBrp000000000000200',$,'B2',$,$,#62,#65,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true))
        .expect("mapped IfcFacetedBrep must not drop all geometry");
    let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
    assert_eq!(prods.keys().copied().collect::<Vec<_>>(), [100, 200], "both mapped brep copies must survive");
    for (id, x0) in [(100, 0.0), (200, 5.0)] {
        assert_eq!(prods[&id].triangles_yup.len(), 12, "cube #{id} has 12 triangles");
        let (lo, hi) = product_bounds_yup(&prods[&id]);
        assert!((lo[0] - x0).abs() < 1e-4 && (hi[0] - (x0 + 1.0)).abs() < 1e-4, "cube #{id} X bounds");
    }
}

// =========================================================================
// Finding 2: exact 8-bit colours & alpha 254/255 vs opaque 1.0
// =========================================================================

#[test]
fn finding2_adjacent_8bit_colours_and_near_opaque_alpha_stay_distinct() {
    let r100 = 100.0 / 255.0;
    let r101 = 101.0 / 255.0;
    let t_one_step = 1.0 / 255.0; // alpha = 254/255 = 0.996078
    let ifc = format!(
        "{hdr}\
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#21=IFCEXTRUDEDAREASOLID(#20,#5,#7,1.);\n#22=IFCEXTRUDEDAREASOLID(#20,#5,#7,1.);\n\
#23=IFCEXTRUDEDAREASOLID(#20,#5,#7,1.);\n#24=IFCEXTRUDEDAREASOLID(#20,#5,#7,1.);\n\
#30=IFCCOLOURRGB($,{r100:.8},0.5,0.5);\n#31=IFCSURFACESTYLERENDERING(#30,0.,$,$,$,$,$,$,.NOTDEFINED.);\n\
#32=IFCSURFACESTYLE($,.POSITIVE.,(#31));\n#33=IFCSTYLEDITEM(#21,(#32),$);\n\
#40=IFCCOLOURRGB($,{r101:.8},0.5,0.5);\n#41=IFCSURFACESTYLERENDERING(#40,0.,$,$,$,$,$,$,.NOTDEFINED.);\n\
#42=IFCSURFACESTYLE($,.POSITIVE.,(#41));\n#43=IFCSTYLEDITEM(#22,(#42),$);\n\
#50=IFCCOLOURRGB($,0.5,0.5,0.5);\n#51=IFCSURFACESTYLERENDERING(#50,0.,$,$,$,$,$,$,.NOTDEFINED.);\n\
#52=IFCSURFACESTYLE($,.POSITIVE.,(#51));\n#53=IFCSTYLEDITEM(#23,(#52),$);\n\
#60=IFCCOLOURRGB($,0.5,0.5,0.5);\n#61=IFCSURFACESTYLERENDERING(#60,{t_one_step:.8},$,$,$,$,$,$,.NOTDEFINED.);\n\
#62=IFCSURFACESTYLE($,.POSITIVE.,(#61));\n#63=IFCSTYLEDITEM(#24,(#62),$);\n\
#100=IFCCARTESIANPOINT((0.,0.,0.));\n#101=IFCAXIS2PLACEMENT3D(#100,$,$);\n#102=IFCLOCALPLACEMENT($,#101);\n\
#103=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#21));\n#104=IFCPRODUCTDEFINITIONSHAPE($,$,(#103));\n\
#110=IFCBUILDINGELEMENTPROXY('0AdvCol000000000000110',$,'R100',$,$,#102,#104,$,.NOTDEFINED.);\n\
#200=IFCCARTESIANPOINT((3.,0.,0.));\n#201=IFCAXIS2PLACEMENT3D(#200,$,$);\n#202=IFCLOCALPLACEMENT($,#201);\n\
#203=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#22));\n#204=IFCPRODUCTDEFINITIONSHAPE($,$,(#203));\n\
#210=IFCBUILDINGELEMENTPROXY('0AdvCol000000000000210',$,'R101',$,$,#202,#204,$,.NOTDEFINED.);\n\
#300=IFCCARTESIANPOINT((6.,0.,0.));\n#301=IFCAXIS2PLACEMENT3D(#300,$,$);\n#302=IFCLOCALPLACEMENT($,#301);\n\
#303=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#23));\n#304=IFCPRODUCTDEFINITIONSHAPE($,$,(#303));\n\
#310=IFCBUILDINGELEMENTPROXY('0AdvCol000000000000310',$,'A255',$,$,#302,#304,$,.NOTDEFINED.);\n\
#400=IFCCARTESIANPOINT((9.,0.,0.));\n#401=IFCAXIS2PLACEMENT3D(#400,$,$);\n#402=IFCLOCALPLACEMENT($,#401);\n\
#403=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#24));\n#404=IFCPRODUCTDEFINITIONSHAPE($,$,(#403));\n\
#410=IFCBUILDINGELEMENTPROXY('0AdvCol000000000000410',$,'A254',$,$,#402,#404,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
    let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
    assert_ne!(prods[&110].material_indices[0], prods[&210].material_indices[0], "100/255 and 101/255 must not merge");
    assert_eq!(linear_to_srgb_u8(prods[&110].base_colors[0][0]), 100);
    assert_eq!(linear_to_srgb_u8(prods[&210].base_colors[0][0]), 101);
    assert_ne!(prods[&310].material_indices[0], prods[&410].material_indices[0], "alpha 1.0 and 254/255 must not merge");
    assert_eq!(prods[&310].alpha_modes[0].as_deref(), None, "alpha 1.0 stays opaque");
    assert_eq!(prods[&410].alpha_modes[0].as_deref(), Some("BLEND"), "alpha 254/255 stays BLEND");
}

// =========================================================================
// Finding 3: placement overflowing f32 on scene root must be refused
// =========================================================================

#[test]
fn finding3_placement_overflowing_f32_on_scene_root_is_refused() {
    let ifc = format!(
        "{hdr}\
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#11=IFCEXTRUDEDAREASOLID(#10,#5,#7,1.);\n\
#20=IFCCARTESIANPOINT((1.0E39,0.,0.));\n\
#21=IFCAXIS2PLACEMENT3D(#20,$,$);\n#22=IFCLOCALPLACEMENT($,#21);\n\
#23=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#11));\n\
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
#100=IFCBUILDINGELEMENTPROXY('0AdvOvf000000000000100',$,'TooFar',$,$,#22,#24,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );
    let res = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default());
    assert!(
        matches!(res, Err(ExportError::Serialization { .. })),
        "1e39 m root translation must be refused as Serialization error, got {:?}",
        res.map(|(_, s)| s)
    );
}

// =========================================================================
// Finding 4: sheared mapped copies at 0, 40 km, and 2,600 km from another
// copy keep exact f64 world positions and valid non-sheared glTF matrices.
// =========================================================================

#[test]
fn finding4_sheared_mapped_copy_at_0_40km_and_2600km_preserves_f64_world_positions() {
    // Single-level IfcRepresentationMap with 30-deg rotated MappingOrigin (#19)
    // and non-uniform Scale=(2,1,1) MappingTarget (#22) -> MappingTarget * MappingOrigin
    // is sheared (|cos| = 0.545) AND single-level dont-bake eligible (hits route.rs:152).
    // Copy #100 sits at 0 (un-sheared); copies #200 and #300 sit at `dist + 10` / `dist + 20`.
    for (label, dist) in [("0 m", 0.0_f64), ("40 km", 40_000.0_f64), ("2600 km", 2_600_000.0_f64)] {
        let ifc = format!(
            "{hdr}\
#10=IFCCARTESIANPOINT((0.,0.));\n#11=IFCCARTESIANPOINT((1.,0.));\n#12=IFCCARTESIANPOINT((1.,0.005));\n\
#13=IFCCARTESIANPOINT((0.,0.005));\n#14=IFCPOLYLINE((#10,#11,#12,#13,#10));\n\
#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);\n\
#16=IFCEXTRUDEDAREASOLID(#15,#5,#7,1.);\n\
#17=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#16));\n\
#18=IFCDIRECTION((0.8660254037844386,0.5,0.));\n\
#19=IFCAXIS2PLACEMENT3D(#4,#7,#18);\n\
#20=IFCREPRESENTATIONMAP(#19,#17);\n\
#21=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#22=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#4,2.,$,1.,1.);\n\
#50=IFCCARTESIANPOINT((0.,0.,0.));\n#51=IFCAXIS2PLACEMENT3D(#50,$,$);\n#52=IFCLOCALPLACEMENT($,#51);\n\
#53=IFCMAPPEDITEM(#20,#21);\n#54=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#53));\n\
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n\
#100=IFCBUILDINGELEMENTPROXY('0AdvShd000000000000100',$,'Anchor',$,$,#52,#55,$,.NOTDEFINED.);\n\
#60=IFCCARTESIANPOINT(({x2:.6},0.,0.));\n#61=IFCAXIS2PLACEMENT3D(#60,$,$);\n#62=IFCLOCALPLACEMENT($,#61);\n\
#63=IFCMAPPEDITEM(#20,#22);\n#64=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#63));\n\
#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));\n\
#200=IFCBUILDINGELEMENTPROXY('0AdvShd000000000000200',$,'Sheared1',$,$,#62,#65,$,.NOTDEFINED.);\n\
#70=IFCCARTESIANPOINT(({x3:.6},0.,0.));\n#71=IFCAXIS2PLACEMENT3D(#70,$,$);\n#72=IFCLOCALPLACEMENT($,#71);\n\
#73=IFCMAPPEDITEM(#20,#22);\n#74=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#73));\n\
#75=IFCPRODUCTDEFINITIONSHAPE($,$,(#74));\n\
#300=IFCBUILDINGELEMENTPROXY('0AdvShd000000000000300',$,'Sheared2',$,$,#72,#75,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
            hdr = ifc_header(),
            x2 = dist + 10.0,
            x3 = dist + 20.0,
        );

        let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
        // parse_and_validate_glb verifies ZERO sheared glTF node matrices.
        let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
        assert_eq!(prods.keys().copied().collect::<Vec<_>>(), [100, 200, 300], "{label}");

        // Exact analytical X bounds for sheared #200:
        // diag(2,1,1) * R_30 maps (x,y) -> (2*(x*cos30 - y*sin30), x*sin30 + y*cos30) = (sqrt(3)*x - y, ...).
        // Over x in [0,1], y in [0,0.005]: x_min = x2 - 0.005, x_max = x2 + sqrt(3).
        let x2 = dist + 10.0;
        let expected_lo = x2 - 0.005;
        let expected_hi = x2 + 3.0_f64.sqrt();
        let (lo, hi) = product_bounds_yup(&prods[&200]);
        assert!(
            (lo[0] - expected_lo).abs() < 1e-3 && (hi[0] - expected_hi).abs() < 1e-3,
            "{label}: sheared #200 X bounds got [{}, {}], expected [{}, {}] (err lo={}, hi={})",
            lo[0], hi[0], expected_lo, expected_hi, (lo[0] - expected_lo).abs(), (hi[0] - expected_hi).abs()
        );
    }
}

// =========================================================================
// 5. Hidden first copy (hidden, isolated, hidden_types) on shared map
// =========================================================================

#[test]
fn hidden_first_copy_keeps_later_copies_intact_across_all_filters() {
    let ifc = format!(
        "{hdr}\
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,2.);\n\
#42=IFCEXTRUDEDAREASOLID(#40,#5,#7,3.);\n\
#43=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#42));\n\
#44=IFCREPRESENTATIONMAP(#5,#43);\n\
#45=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#50=IFCCARTESIANPOINT((0.,0.,0.));\n#51=IFCAXIS2PLACEMENT3D(#50,$,$);\n#52=IFCLOCALPLACEMENT($,#51);\n\
#53=IFCMAPPEDITEM(#44,#45);\n#54=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#53));\n\
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n\
#10=IFCWALL('0AdvHide00000000000010',$,'W10',$,$,#52,#55,$,$);\n\
#60=IFCCARTESIANPOINT((5.,0.,0.));\n#61=IFCAXIS2PLACEMENT3D(#60,$,$);\n#62=IFCLOCALPLACEMENT($,#61);\n\
#63=IFCMAPPEDITEM(#44,#45);\n#64=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#63));\n\
#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));\n\
#20=IFCCOLUMN('0AdvHide00000000000020',$,'C20',$,$,#62,#65,$,$);\n\
#70=IFCCARTESIANPOINT((10.,0.,0.));\n#71=IFCAXIS2PLACEMENT3D(#70,$,$);\n#72=IFCLOCALPLACEMENT($,#71);\n\
#73=IFCMAPPEDITEM(#44,#45);\n#74=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#73));\n\
#75=IFCPRODUCTDEFINITIONSHAPE($,$,(#74));\n\
#30=IFCCOLUMN('0AdvHide00000000000030',$,'C30',$,$,#72,#75,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let full_opts = GltfOptions::default().with_include_metadata(true);
    let (full_glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &full_opts).unwrap();
    let full_prods = extract_products(&parse_and_validate_glb(&full_glb, true), false);
    assert_eq!(full_prods.keys().copied().collect::<Vec<_>>(), [10, 20, 30]);

    let cases = [
        ("hidden=[10]", GltfOptions::default().with_include_metadata(true).with_hidden(vec![10])),
        ("isolated=[20,30]", GltfOptions::default().with_include_metadata(true).with_isolated(Some(vec![20, 30]))),
        ("hidden_types=[IfcWall]", GltfOptions::default().with_include_metadata(true).with_hidden_types(vec!["IfcWall".into()])),
    ];
    for (label, opts) in cases {
        let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &opts).unwrap();
        let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
        assert_eq!(prods.keys().copied().collect::<Vec<_>>(), [20, 30], "{label}");
        for id in [20, 30] {
            let (lo, hi) = product_bounds_yup(&prods[&id]);
            let (elo, ehi) = product_bounds_yup(&full_prods[&id]);
            for k in 0..3 {
                assert!((lo[k] - elo[k]).abs() < 1e-4 && (hi[k] - ehi[k]).abs() < 1e-4, "{label} #{id} axis {k}");
            }
        }
    }
}

// =========================================================================
// 6. Mirrored copies (negative determinant, exact world geometry & volume)
// =========================================================================

#[test]
fn mirrored_copy_emits_valid_gltf_and_exact_world_bounds() {
    let ifc = format!(
        "{hdr}\
#10=IFCCARTESIANPOINT((0.,0.));\n#11=IFCCARTESIANPOINT((2.,0.));\n#12=IFCCARTESIANPOINT((2.,0.5));\n\
#13=IFCCARTESIANPOINT((0.5,0.5));\n#14=IFCCARTESIANPOINT((0.5,1.5));\n#15=IFCCARTESIANPOINT((0.,1.5));\n\
#16=IFCPOLYLINE((#10,#11,#12,#13,#14,#15,#10));\n\
#17=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#16);\n\
#18=IFCEXTRUDEDAREASOLID(#17,#5,#7,1.);\n\
#19=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#18));\n\
#20=IFCREPRESENTATIONMAP(#5,#19);\n\
#21=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#22=IFCDIRECTION((-1.,0.,0.));\n#23=IFCDIRECTION((0.,1.,0.));\n#24=IFCDIRECTION((0.,0.,1.));\n\
#25=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#22,#23,#4,1.,#24);\n\
#50=IFCCARTESIANPOINT((0.,0.,0.));\n#51=IFCAXIS2PLACEMENT3D(#50,$,$);\n#52=IFCLOCALPLACEMENT($,#51);\n\
#53=IFCMAPPEDITEM(#20,#21);\n#54=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#53));\n\
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n\
#100=IFCBUILDINGELEMENTPROXY('0AdvMir000000000000100',$,'Orig',$,$,#52,#55,$,.NOTDEFINED.);\n\
#60=IFCCARTESIANPOINT((5.,0.,0.));\n#61=IFCAXIS2PLACEMENT3D(#60,$,$);\n#62=IFCLOCALPLACEMENT($,#61);\n\
#63=IFCMAPPEDITEM(#20,#25);\n#64=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#63));\n\
#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));\n\
#200=IFCBUILDINGELEMENTPROXY('0AdvMir000000000000200',$,'Mirrored',$,$,#62,#65,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
    let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
    assert_eq!(prods.keys().copied().collect::<Vec<_>>(), [100, 200]);
    let (lo1, hi1) = product_bounds_yup(&prods[&100]);
    let (lo2, hi2) = product_bounds_yup(&prods[&200]);
    // #100 occupies X=[0, 2]; mirrored #200 at +5 occupies X=[3, 5].
    assert!((lo1[0] - 0.0).abs() < 1e-4 && (hi1[0] - 2.0).abs() < 1e-4);
    assert!((lo2[0] - 3.0).abs() < 1e-4 && (hi2[0] - 5.0).abs() < 1e-4);
}

// =========================================================================
// 7. Geometry at 0, 40 km, 2,600 km (f64 node eval) & 900 m (f32 node eval)
// =========================================================================

fn touching_walls_ifc(base_x: f64, base_y: f64, base_z: f64) -> String {
    format!(
        "{hdr}\
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,0.2);\n\
#11=IFCEXTRUDEDAREASOLID(#10,#5,#7,3.);\n\
#12=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#11));\n\
#13=IFCREPRESENTATIONMAP(#5,#12);\n\
#14=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#20=IFCCARTESIANPOINT(({x1:.6},{base_y:.6},{base_z:.6}));\n\
#21=IFCAXIS2PLACEMENT3D(#20,$,$);\n#22=IFCLOCALPLACEMENT($,#21);\n\
#23=IFCMAPPEDITEM(#13,#14);\n#24=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#100=IFCWALL('0AdvFar000000000000100',$,'W1',$,$,#22,#25,$,$);\n\
#30=IFCCARTESIANPOINT(({x2:.6},{base_y:.6},{base_z:.6}));\n\
#31=IFCAXIS2PLACEMENT3D(#30,$,$);\n#32=IFCLOCALPLACEMENT($,#31);\n\
#33=IFCMAPPEDITEM(#13,#14);\n#34=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#33));\n\
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));\n\
#200=IFCWALL('0AdvFar000000000000200',$,'W2',$,$,#32,#35,$,$);\n\
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.001,0.2);\n\
#41=IFCEXTRUDEDAREASOLID(#40,#5,#7,3.);\n\
#42=IFCCARTESIANPOINT(({x3:.6},{base_y:.6},{base_z:.6}));\n\
#43=IFCAXIS2PLACEMENT3D(#42,$,$);\n#44=IFCLOCALPLACEMENT($,#43);\n\
#45=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#41));\n\
#46=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
#300=IFCWALL('0AdvFar000000000000300',$,'Strip1mm',$,$,#44,#46,$,$);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header(),
        x1 = base_x + 0.5,
        x2 = base_x + 1.5,
        x3 = base_x + 2.0005,
    )
}

#[test]
fn geometry_at_0_40km_2600km_and_900m_preserves_submillimetre_precision_and_zero_gap() {
    for (label, bx, by, bz, f32_reader) in [
        ("0 m", 0.0, 0.0, 0.0, false),
        ("40 km", 40_000.0, 40_000.0, 100.0, false),
        ("2600 km", 2_600_000.0, 1_200_000.0, 450.0, false),
        ("900 m (f32 node reader)", 900.0, 0.0, 0.0, true),
    ] {
        let ifc = touching_walls_ifc(bx, by, bz);
        let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
        let prods = extract_products(&parse_and_validate_glb(&glb, true), f32_reader);
        let (lo1, hi1) = product_bounds_yup(&prods[&100]);
        let (lo2, hi2) = product_bounds_yup(&prods[&200]);
        let (lo3, hi3) = product_bounds_yup(&prods[&300]);
        assert!((lo1[0] - bx).abs() < 1e-3, "{label}: wall 1 x_min off ({} vs {bx})", lo1[0]);
        assert!((hi1[0] - lo2[0]).abs() < 1e-5, "{label}: touching gap = {}", (hi1[0] - lo2[0]).abs());
        assert!((hi2[0] - (bx + 2.0)).abs() < 1e-3, "{label}: wall 2 x_max off");
        let strip_w = hi3[0] - lo3[0];
        assert!((strip_w - 0.001).abs() < 1e-4, "{label}: 1 mm strip collapsed to {strip_w}");
    }
}

// =========================================================================
// 8. Large unique shapes (>65,535 verts + 300 unique products) & clipped map
// =========================================================================

#[test]
fn single_mesh_over_65535_vertices_roundtrips_exact_triangles() {
    let side = 260usize; // 67,600 vertices (> 65,535)
    let mut pts = String::with_capacity(side * side * 16);
    for y in 0..side {
        for x in 0..side {
            if !pts.is_empty() {
                pts.push(',');
            }
            pts.push_str(&format!("({x}.,{y}.,0.)"));
        }
    }
    let mut tris = String::with_capacity((side - 1) * (side - 1) * 32);
    for y in 0..side - 1 {
        for x in 0..side - 1 {
            let v00 = y * side + x + 1;
            let v10 = v00 + 1;
            let v01 = v00 + side;
            let v11 = v01 + 1;
            if !tris.is_empty() {
                tris.push(',');
            }
            tris.push_str(&format!("({v00},{v10},{v11}),({v00},{v11},{v01})"));
        }
    }
    let ifc = format!(
        "{hdr}\
#20=IFCCARTESIANPOINTLIST3D(({pts}));\n\
#21=IFCTRIANGULATEDFACESET(#20,$,.T.,({tris}),$);\n\
#30=IFCLOCALPLACEMENT($,#5);\n\
#31=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#21));\n\
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));\n\
#33=IFCBUILDINGELEMENTPROXY('0AdvBig000000000000033',$,'BigGrid',$,$,#30,#32,$,.NOTDEFINED.);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let (glb, stats) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
    let parsed = parse_and_validate_glb(&glb, true);
    let prods = extract_products(&parsed, false);
    assert_eq!(prods[&33].triangles_yup.len(), 2 * (side - 1) * (side - 1));
    assert_eq!(stats.triangles, 2 * (side - 1) * (side - 1));
}

#[test]
fn many_unique_products_preserve_all_products_and_valid_gltf() {
    let mut ifc = String::from(ifc_header());
    for i in 0..300u32 {
        let base = 1000 + i * 10;
        let pid = 100 + i;
        let w = 0.5 + (i as f64) * 0.01;
        let h = 1.0 + ((i % 17) as f64) * 0.1;
        ifc.push_str(&format!(
            "#{b0}=IFCCARTESIANPOINT(({x}.,0.,0.));\n\
#{b1}=IFCAXIS2PLACEMENT3D(#{b0},$,$);\n#{b2}=IFCLOCALPLACEMENT($,#{b1});\n\
#{b3}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{w:.3},0.5);\n\
#{b4}=IFCEXTRUDEDAREASOLID(#{b3},#5,#7,{h:.3});\n\
#{b5}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{b4}));\n\
#{b6}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{b5}));\n\
#{pid}=IFCBUILDINGELEMENTPROXY('0AdvUniq0000000000{pid:04}',$,'U{i}',$,$,#{b2},#{b6},$,.NOTDEFINED.);\n",
            b0 = base, b1 = base + 1, b2 = base + 2, b3 = base + 3,
            b4 = base + 4, b5 = base + 5, b6 = base + 6, x = i * 4,
        ));
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");

    let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
    let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
    assert_eq!(prods.len(), 300);
}

#[test]
fn clipped_mapped_copy_does_not_reuse_unclipped_source() {
    let ifc = format!(
        "{hdr}\
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.3);\n\
#11=IFCEXTRUDEDAREASOLID(#10,#5,#7,3.);\n\
#12=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#11));\n\
#13=IFCREPRESENTATIONMAP(#5,#12);\n\
#14=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#20=IFCCARTESIANPOINT((0.,0.,0.));\n#21=IFCAXIS2PLACEMENT3D(#20,$,$);\n#22=IFCLOCALPLACEMENT($,#21);\n\
#23=IFCMAPPEDITEM(#13,#14);\n#24=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#100=IFCWALL('0AdvClip00000000000100',$,'Uncut',$,$,#22,#25,$,$);\n\
#30=IFCCARTESIANPOINT((10.,0.,0.));\n#31=IFCAXIS2PLACEMENT3D(#30,$,$);\n#32=IFCLOCALPLACEMENT($,#31);\n\
#33=IFCMAPPEDITEM(#13,#14);\n#34=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#33));\n\
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));\n\
#200=IFCWALL('0AdvClip00000000000200',$,'Cut',$,$,#32,#35,$,$);\n\
#40=IFCCARTESIANPOINT((0.,0.,0.5));\n#41=IFCAXIS2PLACEMENT3D(#40,$,$);\n#42=IFCLOCALPLACEMENT(#32,#41);\n\
#43=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n#44=IFCEXTRUDEDAREASOLID(#43,#5,#7,1.5);\n\
#45=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#44));\n#46=IFCPRODUCTDEFINITIONSHAPE($,$,(#45));\n\
#201=IFCOPENINGELEMENT('0AdvOpen00000000000201',$,'Hole',$,$,#42,#46,$,.OPENING.);\n\
#202=IFCRELVOIDSELEMENT('0AdvVoid00000000000202',$,$,$,#200,#201);\n\
ENDSEC;\nEND-ISO-10303-21;\n",
        hdr = ifc_header()
    );

    let (glb, _) = try_export_glb_with_stats(ifc.as_bytes(), &GltfOptions::default().with_include_metadata(true)).unwrap();
    let prods = extract_products(&parse_and_validate_glb(&glb, true), false);
    assert_eq!(prods.keys().copied().collect::<Vec<_>>(), [100, 200]);
    assert!(
        prods[&200].triangles_yup.len() > prods[&100].triangles_yup.len(),
        "cut wall #200 ({} tris) must not reuse uncut box #100 ({} tris)",
        prods[&200].triangles_yup.len(),
        prods[&100].triangles_yup.len()
    );
}
