// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a GLB draws: every triangle at its place in the world, with the
//! product it belongs to. How the file is arranged can not be told from it.

use crate::data::{
    accessors, container, ensure, list, needed, numbers, whole, Values, FLOAT, SHORT,
};
use crate::surface::{materials, pictures, Material, Picture, NO_MATERIAL};
use serde_json::Value;

pub type P3 = [f64; 3];

#[derive(Clone, Copy, Debug)]
pub struct Corner {
    pub at: P3,
    /// Length 1.
    pub normal: P3,
    /// Its place on the picture, from the top left.
    pub on_picture: Option<[f64; 2]>,
}

#[derive(Clone, Copy, Debug)]
pub struct Triangle {
    /// Counter-clockwise seen from outside.
    pub corners: [Corner; 3],
    pub material: Material,
}

/// What the nodes above a mesh say about the product. The node nearest to the
/// mesh counts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Label {
    pub id: Option<u64>,
    pub class: Option<String>,
    pub global_id: Option<String>,
    pub model: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug)]
pub struct Part {
    pub label: Label,
    pub triangles: Vec<Triangle>,
}

#[derive(Debug)]
pub struct Scene {
    pub parts: Vec<Part>,
    pub pictures: Vec<Picture>,
    /// Size of the binary data in bytes.
    pub binary: usize,
}

/// A node's transformation: where the three axes and the origin go.
type Frame = [P3; 4];

const STILL: Frame = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.0; 3]];

fn dot(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: P3, b: P3) -> P3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn turn(frame: &Frame, v: P3) -> P3 {
    [0, 1, 2].map(|k| frame[0][k] * v[0] + frame[1][k] * v[1] + frame[2][k] * v[2])
}

fn place(frame: &Frame, p: P3) -> P3 {
    let turned = turn(frame, p);
    [0, 1, 2].map(|k| turned[k] + frame[3][k])
}

fn inside(outer: &Frame, inner: &Frame) -> Frame {
    let [x, y, z] = [0, 1, 2].map(|k| turn(outer, inner[k]));
    [x, y, z, place(outer, inner[3])]
}

/// Section 3.5.3: a matrix, or translation, rotation and scale, not both.
fn frame_of(node: &Value) -> Result<Frame, String> {
    let translation = numbers::<3>(node, "translation")?;
    let rotation = numbers::<4>(node, "rotation")?;
    let scale = numbers::<3>(node, "scale")?;
    if let Some(m) = numbers::<16>(node, "matrix")? {
        ensure!(
            translation.is_none() && rotation.is_none() && scale.is_none(),
            "a matrix and other transformations"
        );
        ensure!(
            [m[3], m[7], m[11], m[15]] == [0.0, 0.0, 0.0, 1.0],
            "the last row of the matrix"
        );
        let frame = [0, 4, 8, 12].map(|c| [m[c], m[c + 1], m[c + 2]]);
        // It must be made of a rotation and scales, so its axes stay at right
        // angles. `f32` rounding tilts them by less than 1e-6.
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let (a, b) = (frame[a], frame[b]);
            let tilt = dot(a, b).abs() / (dot(a, a) * dot(b, b)).sqrt();
            ensure!(tilt < 1.0e-5, "the matrix shears by {tilt:.1e}");
        }
        return Ok(frame);
    }
    let [x, y, z, w] = rotation.unwrap_or([0.0, 0.0, 0.0, 1.0]);
    let length = (x * x + y * y + z * z + w * w).sqrt();
    ensure!(
        (length - 1.0).abs() < 1.0e-5,
        "a rotation of length {length}"
    );
    let [sx, sy, sz] = scale.unwrap_or([1.0; 3]);
    let turned = [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y + z * w),
            2.0 * (x * z - y * w),
        ],
        [
            2.0 * (x * y - z * w),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z + x * w),
        ],
        [
            2.0 * (x * z + y * w),
            2.0 * (y * z - x * w),
            1.0 - 2.0 * (x * x + y * y),
        ],
    ];
    Ok([
        turned[0].map(|v| v * sx),
        turned[1].map(|v| v * sy),
        turned[2].map(|v| v * sz),
        translation.unwrap_or([0.0; 3]),
    ])
}

fn text(json: &Value) -> Option<String> {
    json.as_str().map(str::to_string)
}

/// `above`, and what `node` itself says.
fn label_of(node: &Value, above: &Label) -> Label {
    let extras = &node["extras"];
    let mut label = above.clone();
    label.id = extras["expressId"].as_u64().or(label.id);
    label.class = text(&extras["ifcType"]).or(label.class);
    label.global_id = text(&extras["GlobalId"]).or(label.global_id);
    label.model = text(&extras["modelId"]).or(label.model);
    label.name = text(&node["name"]).or(label.name);
    label
}

struct File {
    json: Value,
    accessors: Vec<Values>,
    materials: Vec<Material>,
    pictures: Vec<Picture>,
    quantized: bool,
    /// How many accessors use each view.
    users: Vec<usize>,
}

/// Extensions this reader understands; each only adds what is read here.
const KNOWN: [&str; 2] = ["KHR_materials_unlit", "KHR_mesh_quantization"];

impl File {
    fn read(glb: &[u8]) -> Result<(Self, usize), String> {
        let (json, bin) = container(glb)?;
        let used = list(&json, "extensionsUsed");
        for required in list(&json, "extensionsRequired") {
            let known = required.as_str().is_some_and(|name| KNOWN.contains(&name));
            ensure!(known, "{required} is required, not known here");
            ensure!(
                used.contains(required),
                "{required} is not in extensionsUsed"
            );
        }
        let quantized = list(&json, "extensionsRequired")
            .iter()
            .any(|name| name == "KHR_mesh_quantization");
        let accessors = accessors(&json, bin)?;
        let pictures = pictures(&json, bin)?;
        let materials = materials(&json, pictures.len())?;
        let mut users = vec![0; list(&json, "bufferViews").len()];
        for values in &accessors {
            users[values.view] += 1;
        }
        let file = Self {
            json,
            accessors,
            materials,
            pictures,
            quantized,
            users,
        };
        Ok((file, bin.len()))
    }

    fn accessor(&self, json: &Value, key: &str) -> Result<&Values, String> {
        let i = needed(json, key)?;
        self.accessors
            .get(i)
            .ok_or(format!("{key}: accessor {i} is missing"))
    }

    fn material(&self, primitive: &Value) -> Result<Material, String> {
        match whole(primitive, "material")? {
            None => Ok(NO_MATERIAL),
            Some(i) => {
                let material = self.materials.get(i).copied();
                material.ok_or(format!("material {i} is missing"))
            }
        }
    }

    /// Where each vertex lies on the picture, if there is one.
    fn on_picture(
        &self,
        primitive: &Value,
        material: Material,
        vertices: usize,
    ) -> Result<Vec<Option<[f64; 2]>>, String> {
        if material.picture.is_none() {
            return Ok(vec![None; vertices]);
        }
        let values = self.vertices(primitive, "TEXCOORD_0", 2)?;
        ensure!(values.count() == vertices, "{} TEXCOORD_0", values.count());
        let pairs = values.stored.chunks_exact(2);
        Ok(pairs.map(|p| Some([p[0], p[1]])).collect())
    }

    /// Section 3.7.2: something of each vertex, `width` numbers.
    fn vertices(&self, primitive: &Value, key: &str, width: usize) -> Result<&Values, String> {
        let values = self.accessor(&primitive["attributes"], key)?;
        let known = values.kind == FLOAT || self.quantized && values.kind == SHORT && width == 3;
        ensure!(values.width == width && known, "{key} is of the wrong type");
        let view = &list(&self.json, "bufferViews")[values.view];
        ensure!(view["target"] != 34963, "{key} in a view for indices");
        // Each vertex begins at a multiple of 4, which for 16-bit numbers
        // takes a stride; so does a view that several accessors use.
        ensure!(
            !view["byteStride"].is_null() || values.kind == FLOAT && self.users[values.view] == 1,
            "{key}: the view needs a stride"
        );
        Ok(values)
    }

    /// Section 3.7.2.1: triangles, their indices within the vertices.
    fn indices(&self, primitive: &Value, vertices: usize) -> Result<Vec<usize>, String> {
        if primitive["indices"].is_null() {
            return Ok((0..vertices).collect());
        }
        let values = self.accessor(primitive, "indices")?;
        let most = match values.kind {
            5121 => 0xff,
            5123 => 0xffff,
            5125 => 0xffff_ffff_usize,
            kind => return Err(format!("indices of type {kind}")),
        };
        ensure!(values.width == 1 && !values.normalized, "indices");
        let view = &list(&self.json, "bufferViews")[values.view];
        ensure!(
            view["byteStride"].is_null() && view["target"] != 34962,
            "indices in a view for vertices"
        );
        let indices: Vec<usize> = values.stored.iter().map(|&v| v as usize).collect();
        for &i in &indices {
            ensure!(i < vertices, "index {i} of {vertices} vertices");
            // The highest number of a type ends a strip.
            ensure!(i < most, "index {i} is not allowed in type {}", values.kind);
        }
        Ok(indices)
    }

    /// The triangles of one primitive at `frame`.
    fn triangles(&self, primitive: &Value, frame: &Frame) -> Result<Vec<Triangle>, String> {
        let mode = &primitive["mode"];
        ensure!(mode.is_null() || *mode == 4, "mode {mode}");
        let positions = self.vertices(primitive, "POSITION", 3)?;
        ensure!(positions.has_bounds, "POSITION without min and max");
        let normals = self.vertices(primitive, "NORMAL", 3)?;
        ensure!(
            positions.count() == normals.count(),
            "{} positions, {} normals",
            positions.count(),
            normals.count()
        );
        let material = self.material(primitive)?;
        let on_picture = self.on_picture(primitive, material, positions.count())?;
        // The normal of a moved face is the cross product of its moved edges.
        let side = dot(cross(frame[0], frame[1]), frame[2]).signum();
        let normal_frame = [
            cross(frame[1], frame[2]),
            cross(frame[2], frame[0]),
            cross(frame[0], frame[1]),
            [0.0; 3],
        ];
        let mut vertices = Vec::with_capacity(positions.count());
        let corners = positions.triples().zip(normals.triples()).zip(on_picture);
        for ((p, n), on_picture) in corners {
            let length = dot(n, n).sqrt();
            ensure!((length - 1.0).abs() < 1.0e-3, "a normal of length {length}");
            let n = turn(&normal_frame, n).map(|v| v * side);
            let length = dot(n, n).sqrt();
            vertices.push(Corner {
                at: place(frame, p),
                normal: n.map(|v| v / length),
                on_picture,
            });
        }
        let indices = self.indices(primitive, vertices.len())?;
        ensure!(
            !indices.is_empty() && indices.len() % 3 == 0,
            "{} indices",
            indices.len()
        );
        Ok(indices
            .chunks_exact(3)
            .map(|t| {
                // Section 3.7.4: a frame that mirrors turns the triangle round.
                let [a, b, c] = if side < 0.0 {
                    [t[0], t[2], t[1]]
                } else {
                    [t[0], t[1], t[2]]
                };
                Triangle {
                    corners: [vertices[a], vertices[b], vertices[c]],
                    material,
                }
            })
            .collect())
    }
}

/// Everything `glb` draws, or the first rule of the standard it breaks. A node
/// that is not drawn would be allowed; here it is a product lost.
pub fn read(glb: &[u8]) -> Result<Scene, String> {
    let (file, binary) = File::read(glb)?;
    let (nodes, meshes) = (list(&file.json, "nodes"), list(&file.json, "meshes"));
    let scene = needed(&file.json, "scene")?;
    let scene = list(&file.json, "scenes")
        .get(scene)
        .ok_or("the scene is missing")?;
    let mut waiting: Vec<(&Value, Frame, Label)> = list(scene, "nodes")
        .iter()
        .map(|node| (node, STILL, Label::default()))
        .collect();
    let mut met = vec![false; nodes.len()];
    let mut parts = Vec::new();
    while let Some((number, above, label)) = waiting.pop() {
        let number = number.as_u64().ok_or(format!("node {number}"))? as usize;
        let node = nodes
            .get(number)
            .ok_or(format!("node {number} is missing"))?;
        // Section 3.5.1: no loops, and only one parent.
        ensure!(!met[number], "node {number} hangs in two places");
        met[number] = true;
        let own = frame_of(node).map_err(|e| format!("node {number}: {e}"))?;
        let (frame, label) = (inside(&above, &own), label_of(node, &label));
        if !node["mesh"].is_null() {
            let mesh = needed(node, "mesh")?;
            let mesh_json = meshes.get(mesh).ok_or(format!("mesh {mesh} is missing"))?;
            let primitives = list(mesh_json, "primitives");
            ensure!(!primitives.is_empty(), "mesh {mesh} is empty");
            let mut triangles = Vec::new();
            for primitive in primitives {
                let found = file
                    .triangles(primitive, &frame)
                    .map_err(|e| format!("mesh {mesh}: {e}"))?;
                triangles.extend(found);
            }
            parts.push(Part {
                label: label.clone(),
                triangles,
            });
        }
        let children = list(node, "children");
        ensure!(
            node["children"].is_null() || !children.is_empty(),
            "node {number}: an empty list of children"
        );
        waiting.extend(children.iter().map(|c| (c, frame, label.clone())));
    }
    ensure!(met.iter().all(|&m| m), "a node that no scene draws");
    Ok(Scene {
        parts,
        pictures: file.pictures,
        binary,
    })
}
