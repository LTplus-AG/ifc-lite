// SPDX-License-Identifier: MPL-2.0
//! The file is read back with a small reader of its own: world triangles per
//! product, compared by real distance.
use super::super::pack::Source;
use super::*;
use serde_json::Value;

const P: [f32; 12] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0];
const N: [f32; 12] = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0];
const I: [u32; 6] = [0, 1, 2, 0, 1, 3];
const RED: [f32; 4] = [1.0, 0.0, 0.0, 1.0];
const BLUE: [f32; 4] = [0.0, 0.0, 1.0, 1.0];

fn shape(size: f32, origin: [f64; 3], quantize: bool) -> Packed {
    let positions = P.map(|c| c * size);
    let source = Source { positions: &positions, normals: &N, indices: &I, uvs: None, origin, zup: false };
    Packed::new(source, quantize).unwrap()
}

fn item(shape: u32, at: At, express_id: u32, color: [f32; 4]) -> Placed {
    Placed { shape, at, color, key: MaterialKey::new(color, None), express_id, ifc_type: "IfcMember".into(),
        global_id: Some(format!("g{express_id}")), texture: None }
}

const FRAME: Frame<'static> = (MeshCoordinateSpace::RawIfc, [0.0; 3], None);

fn options() -> GltfOptions {
    GltfOptions::default().with_include_metadata(true)
}

fn file(scene: Scene, opts: &GltfOptions) -> Vec<u8> {
    super::super::container::to_vec(scene.finish(opts, FRAME).unwrap()).unwrap()
}

pub(in crate::gltf) fn json(glb: &[u8]) -> (Value, &[u8]) {
    let word = |at: usize| u32::from_le_bytes(glb[at..at + 4].try_into().unwrap()) as usize;
    assert_eq!((&glb[..4], word(4), word(8)), (&b"glTF"[..], 2, glb.len()));
    let end = 20 + word(12);
    assert_eq!((word(end), end % 4), (glb.len() - end - 8, 0));
    (serde_json::from_slice(&glb[20..end]).unwrap(), &glb[end + 8..])
}

fn numbers<const L: usize>(v: &Value) -> Option<[f64; L]> {
    let list: Vec<f64> = v.as_array()?.iter().map(|n| n.as_f64().unwrap()).collect();
    list.try_into().ok()
}

/// (express id, corner in the world) in file order; a node that mirrors turns
/// its triangles over, as readers do.
pub(in crate::gltf) fn read(glb: &[u8]) -> Vec<(u64, [f64; 3])> {
    let (doc, bin) = json(glb);
    let mut out = Vec::new();
    for top in doc["scenes"][0]["nodes"].as_array().unwrap() {
        walk(&doc, bin, top.as_u64().unwrap() as usize, mat4::IDENTITY, &mut out);
    }
    out
}

fn walk(doc: &Value, bin: &[u8], node: usize, parent: [f64; 16], out: &mut Vec<(u64, [f64; 3])>) {
    let node = &doc["nodes"][node];
    let own = match numbers::<16>(&node["matrix"]) {
        Some(m) => mat4::transpose(&m),
        None => {
            let [x, y, z] = numbers::<3>(&node["scale"]).unwrap_or([1.0; 3]);
            let mut m = mat4::translation(numbers::<3>(&node["translation"]).unwrap_or([0.0; 3]));
            let turn = numbers::<4>(&node["rotation"]).unwrap_or([0.0, 0.0, 0.0, 1.0]);
            for (axis, size) in [x, y, z].into_iter().enumerate() {
                let along = turned(turn, std::array::from_fn(|k| if k == axis { size } else { 0.0 }));
                (0..3).for_each(|r| m[r * 4 + axis] = along[r]);
            }
            m
        }
    };
    let world = mat4::mul(&parent, &own);
    for child in node["children"].as_array().into_iter().flatten() {
        walk(doc, bin, child.as_u64().unwrap() as usize, world, out);
    }
    let Some(mesh) = node["mesh"].as_u64() else { return };
    let id = node["extras"]["expressId"].as_u64().unwrap();
    for primitive in doc["meshes"][mesh as usize]["primitives"].as_array().unwrap() {
        let at = |accessor: &Value, item: u64, step: u64| {
            let a = &doc["accessors"][accessor.as_u64().unwrap() as usize];
            let view = &doc["bufferViews"][a["bufferView"].as_u64().unwrap() as usize];
            let offset = a["byteOffset"].as_u64().unwrap() + item * step;
            assert!(offset + step <= view["byteLength"].as_u64().unwrap());
            (view["byteOffset"].as_u64().unwrap() + offset) as usize
        };
        let position = &primitive["attributes"]["POSITION"];
        let kind = &doc["accessors"][position.as_u64().unwrap() as usize]["componentType"];
        let column = |c: usize| mat4::transform_vector(&world, std::array::from_fn(|k| if k == c { 1.0 } else { 0.0 }));
        let (a, b, c) = (column(0), column(1), column(2));
        let volume = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
        let order = if volume < 0.0 { [0, 2, 1] } else { [0, 1, 2] };
        for i in 0..doc["accessors"][primitive["indices"].as_u64().unwrap() as usize]["count"].as_u64().unwrap() {
            let k = at(&primitive["indices"], i / 3 * 3 + order[i as usize % 3], 2);
            let v = u16::from_le_bytes([bin[k], bin[k + 1]]) as u64;
            let p: [f64; 3] = if kind == SHORT {
                let b = at(position, v, 8);
                std::array::from_fn(|c| i16::from_le_bytes([bin[b + c * 2], bin[b + c * 2 + 1]]) as f64 / 32767.0)
            } else {
                let b = at(position, v, 12);
                std::array::from_fn(|c| f32::from_le_bytes(bin[b + c * 4..b + c * 4 + 4].try_into().unwrap()) as f64)
            };
            out.push((id, mat4::transform_point(&world, p)));
        }
    }
}

/// `v` turned by a unit quaternion (x, y, z, w).
fn turned([x, y, z, w]: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    };
    let half = cross([x, y, z], v);
    let rest = cross([x, y, z], half);
    std::array::from_fn(|k| v[k] + 2.0 * (w * half[k] + rest[k]))
}

fn flipped(corners: Vec<(u64, [f64; 3])>) -> Vec<(u64, [f64; 3])> {
    corners.chunks(3).flat_map(|t| [t[0], t[2], t[1]]).collect()
}

fn want(size: f64, id: u64, place: impl Fn([f64; 3]) -> [f64; 3]) -> Vec<(u64, [f64; 3])> {
    I.iter().map(|&i| (id, place(std::array::from_fn(|k| P[i as usize * 3 + k] as f64 * size)))).collect()
}

fn assert_near(got: &[(u64, [f64; 3])], want: &[(u64, [f64; 3])], tol: f64) {
    assert_eq!(got.len(), want.len());
    for (g, w) in got.iter().zip(want) {
        assert_eq!(g.0, w.0);
        for k in 0..3 {
            assert!((g.1[k] - w.1[k]).abs() <= tol, "{g:?} against {w:?}");
        }
    }
}

/// A quarter turn about Y, mirrored in X, moved.
const TURNED: [f64; 16] =
    [0.0, 0.0, 1.0, 40.5, 0.0, 1.0, 0.0, 6.0, 1.0, 0.0, 0.0, -8.25, 0.0, 0.0, 0.0, 1.0];

fn mixed(quantize: bool) -> Scene {
    let mut scene = Scene::default();
    let shared = scene.add_shape(shape(1.0, [100.0, 0.0, 0.0], quantize));
    let own = shape(2.0, [5.0, 6.0, 7.0], quantize);
    let (own, at) = scene.add_own(own.content_key(), own);
    scene.place(item(shared, At::Matrix(Box::new(mat4::IDENTITY)), 10, RED));
    scene.place(item(own, at, 11, RED));
    scene.place(item(shared, At::Matrix(Box::new(TURNED)), 12, BLUE));
    scene
}

fn mixed_world() -> Vec<(u64, [f64; 3])> {
    let modelled = |p: [f64; 3]| [p[0] + 100.0, p[1], p[2]];
    [
        want(1.0, 10, modelled),
        want(2.0, 11, |p| [p[0] + 5.0, p[1] + 6.0, p[2] + 7.0]),
        flipped(want(1.0, 12, |p| mat4::transform_point(&TURNED, modelled(p)))),
    ]
    .concat()
}

#[test]
fn every_product_stands_where_it_should() {
    assert_near(&read(&file(mixed(false), &options())), &mixed_world(), 1e-5);
}

#[test]
fn quantized_products_stand_within_a_step() {
    assert_near(&read(&file(mixed(true), &options().with_quantize(true))), &mixed_world(), 1.1e-4);
}

#[test]
fn a_shape_in_two_colours_is_stored_once() {
    let glb = file(mixed(false), &options());
    let (doc, bin) = json(&glb);
    assert_eq!(doc["meshes"].as_array().unwrap().len(), 3);
    assert_eq!(doc["accessors"].as_array().unwrap().len(), 6);
    assert_eq!(bin.len(), 2 * (4 * 24 + 6 * 2));
    let names = |k: &str| doc["nodes"].as_array().unwrap()[..3].iter().map(|n| n["extras"][k].clone()).collect::<Vec<_>>();
    assert_eq!(names("GlobalId"), ["g10", "g11", "g12"]);
}

#[test]
fn equal_shapes_without_a_common_source_are_stored_once() {
    let mut scene = Scene::default();
    for (id, x) in [(1, 0.0), (2, 9.5)] {
        let own = shape(1.0, [x, 0.0, 0.0], false);
        let (index, at) = scene.add_own(own.content_key(), own);
        scene.place(item(index, at, id, RED));
    }
    let glb = file(scene, &options());
    assert_eq!(json(&glb).0["meshes"].as_array().unwrap().len(), 1);
    let world = [want(1.0, 1, |p| p), want(1.0, 2, |p| [p[0] + 9.5, p[1], p[2]])].concat();
    assert_near(&read(&glb), &world, 1e-6);
}

#[test]
fn a_translation_is_short_and_exact() {
    let mut scene = Scene::default();
    // Native meshes: origin zero, positions in the building's frame.
    for (id, x) in [(1, 33.3f32), (2, 71.7)] {
        let positions: Vec<f32> = P.chunks(3).flat_map(|c| [c[0] + x, c[1], c[2]]).collect();
        let source = Source { positions: &positions, normals: &N, indices: &I, uvs: None, origin: [0.0; 3], zup: false };
        let own = Packed::new(source, false).unwrap();
        let (index, at) = scene.add_own(own.content_key(), own);
        scene.place(item(index, at, id, RED));
    }
    let glb = file(scene, &options());
    for node in &json(&glb).0["nodes"].as_array().unwrap()[..2] {
        assert!(numbers::<3>(&node["translation"]).unwrap().iter().all(|c| (c * 8.0).fract() == 0.0));
    }
    let world = [want(1.0, 1, |p| [(p[0] as f32 + 33.3) as f64, p[1], p[2]]),
        want(1.0, 2, |p| [(p[0] as f32 + 71.7) as f64, p[1], p[2]])].concat();
    assert_near(&read(&glb), &world, 1e-7);
}

#[test]
fn the_document_refuses_what_a_reader_would() {
    assert!(matches!(Scene::default().finish(&options(), FRAME), Err(ExportError::NoRenderGeometry)));
    let mut scene = Scene::default();
    let index = scene.add_shape(shape(1.0, [0.0; 3], false));
    let mut far = TURNED;
    far[3] = 1e39;
    scene.place(item(index, At::Matrix(Box::new(mat4::IDENTITY)), 1, RED));
    scene.place(item(index, At::Matrix(Box::new(far)), 2, RED));
    assert!(matches!(scene.finish(&options(), FRAME), Err(ExportError::Serialization { .. })));
}
