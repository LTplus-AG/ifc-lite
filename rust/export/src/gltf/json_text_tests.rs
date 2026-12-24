// SPDX-License-Identifier: MPL-2.0
use super::super::material::node_extras;
use super::super::options::GltfStats;
use super::super::schema::{assemble_gltf_document, Buffer, Mesh, Node};
use super::super::texture::GltfTextures;
use super::*;
use serde_json::{json, Value};

fn node(i: u32, id: &str) -> Node<'_> {
    Node {
        name: None,
        rotation: None,
        mesh: Some(i),
        children: None,
        translation: (i % 3 == 0).then_some([f64::from(i) / 3.0, -0.0, 1e21]),
        scale: None,
        matrix: (i % 3 == 1).then_some([i as f32 / 7.0; 16]),
        extras: node_extras(true, i, "IfcWall", (i % 2 == 0).then_some(id), Some("m")),
    }
}

/// The pieces join to the text one serializer would write, at and around the
/// piece size.
#[test]
fn an_array_in_pieces_is_the_array_serde_writes() {
    for n in [0, 1, PIECE - 1, PIECE, PIECE + 1, 3 * PIECE + 5] {
        let nodes: Vec<Node> = (0..n as u32).map(|i| node(i, "a\"b\\c\u{e9}\n")).collect();
        let mut text = Vec::new();
        array(&mut text, &nodes);
        assert!(text == serde_json::to_vec(&nodes).unwrap(), "{n} items");
    }
}

/// The ids of a node are what the `serde_json` object they replaced wrote:
/// members in byte order of their names, absent ones left out.
#[test]
fn node_ids_are_the_object_serde_json_writes() {
    let all = node_extras(true, 7, "IfcWall", Some("0a\"$_"), Some("m1")).unwrap();
    assert_eq!(
        serde_json::to_string(&all).unwrap(),
        json!({ "expressId": 7, "ifcType": "IfcWall", "GlobalId": "0a\"$_", "modelId": "m1" }).to_string()
    );
    let few = node_extras(true, 7, "", None::<&str>, None).unwrap();
    assert_eq!(serde_json::to_string(&few).unwrap(), json!({ "expressId": 7, "ifcType": "" }).to_string());
    assert!(node_extras(false, 7, "IfcWall", None::<&str>, None).is_none());
}

#[test]
fn a_document_names_every_member_once() {
    let gltf = assemble_gltf_document(
        true, (false, false), true,
        &GltfStats { materials: 1, ..GltfStats::default() },
        vec![0], vec![node(0, "x")], Vec::<Mesh>::new(), Vec::new(), Vec::new(), Vec::new(),
        vec![Buffer { byte_length: 4, uri: None }], GltfTextures::default(),
    );
    let doc: Value = serde_json::from_slice(&document(&gltf)).expect("valid JSON");
    let mut names: Vec<&str> = doc.as_object().unwrap().keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(names, [
        "accessors", "asset", "bufferViews", "buffers", "extensionsRequired", "extensionsUsed",
        "meshes", "nodes", "scene", "scenes",
    ]);
}
