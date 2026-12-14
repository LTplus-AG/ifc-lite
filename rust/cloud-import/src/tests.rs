/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
use super::*;
use serde_json::json;

fn artifact(snapshot: &Snapshot, blobs: &BTreeMap<String, Vec<u8>>) -> Result<Value> {
    let mut bytes = Vec::new();
    write(snapshot, blobs, &mut bytes, u64::MAX)?;
    serde_json::from_slice(&bytes).map_err(|_| "Invalid IFCX test output".into())
}

// A real binary glTF triangle fixture, with a node translation and material.
fn triangle() -> Vec<u8> {
    let mut binary = Vec::new();
    for point in [[0.0_f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]] {
        for v in point { binary.extend_from_slice(&v.to_le_bytes()); }
    }
    let doc = json!({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],
        "nodes":[{"mesh":0,"translation":[0,2,0]}],
        "meshes":[{"name":"part","primitives":[{"attributes":{"POSITION":0},"material":0}]}],
        "materials":[{"alphaMode":"BLEND","pbrMetallicRoughness":{"baseColorFactor":[1,0,0,0.5]}}],
        "buffers":[{"byteLength":36}],"bufferViews":[{"buffer":0,"byteLength":36}],
        "accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3","min":[0,0,0],"max":[1,1,0]}]});
    let mut json = serde_json::to_vec(&doc).unwrap();
    while !json.len().is_multiple_of(4) { json.push(b' '); }
    let length = (12 + 8 + json.len() + 8 + binary.len()) as u32;
    let mut bytes = Vec::new();
    for word in [0x46546c67_u32, 2, length, json.len() as u32, 0x4e4f534a] { bytes.extend_from_slice(&word.to_le_bytes()); }
    bytes.extend(json);
    for word in [binary.len() as u32, 0x004e4942] { bytes.extend_from_slice(&word.to_le_bytes()); }
    bytes.extend(binary);
    bytes
}
fn snapshot() -> Snapshot {
    serde_json::from_value(json!({"revisionId":"root","site":{"coordinateSystem":{"srid":"EPSG:32632","refPoint":[500000,6000000]}},"elements":{
        "root":{"urn":"root","children":[{"key":"a","urn":"part"},{"key":"b","urn":"part","transform":[1,0,0,0,0,1,0,0,0,0,1,0,10,0,0,1]}]},
        "part":{"urn":"part","properties":{"name":"Repeated floor","category":"building","analysisFigures":{"parking":{"numberOfParkingSpots":2}}},"representations":{"volumeMesh":{"type":"linked","blobId":"blob","selection":{"type":"equals","value":"part"}}}}
    }})).unwrap()
}
#[test]
fn repeated_instances_keep_coordinates_material_and_source_properties() {
    let snapshot = snapshot();
    let file = artifact(&snapshot, &BTreeMap::from([(":blob".into(), triangle())])).unwrap();
    let data = file["data"].as_array().unwrap();
    let meshes: Vec<_> = data.iter().filter_map(|n| n["attributes"].get("usd::usdgeom::mesh")).collect();
    assert_eq!(meshes.len(), 2);
    let mut x: Vec<_> = meshes.iter().map(|m| m["points"][0][0].as_f64().unwrap()).collect();
    x.sort_by(f64::total_cmp);
    assert_eq!(x, vec![0.0, 10.0]);
    // glTF Y=2 maps to Forma Z=2 exactly once.
    assert!(meshes.iter().all(|m| m["points"][0] [2] == 2.0));
    assert!(data.iter().any(|n| n["attributes"]["autodesk::Properties"]["analysisFigures"]["parking"]["numberOfParkingSpots"] == 2));
    assert!(data.iter().any(|n| n["attributes"]["bsi::ifc::presentation::opacity"] == 0.5));
    assert_eq!(file["header"]["ifcxVersion"], "ifcx_alpha");
}
#[test]
fn cycles_and_missing_revisions_report_failure() {
    let mut snapshot = snapshot();
    snapshot.elements.get_mut("part").unwrap().children.push(Child { key:"back".into(), urn:"root".into(), transform:None });
    assert!(artifact(&snapshot, &BTreeMap::from([(":blob".into(), triangle())])).unwrap_err().contains("Cycle"));
    snapshot.elements.remove("part");
    assert!(artifact(&snapshot, &BTreeMap::new()).unwrap_err().contains("Missing"));
}
#[test]
fn selection_and_transform_fail_closed() {
    let mut snapshot = snapshot();
    snapshot.elements.get_mut("part").unwrap().representations.get_mut("volumeMesh").unwrap()["selection"]["value"] = json!("other");
    assert!(artifact(&snapshot, &BTreeMap::from([(":blob".into(), triangle())])).unwrap_err().contains("no geometry"));
    assert!(matrix(Some([0.0;16])).is_err());
    let mut m: [f64;16] = std::array::from_fn(|i| if i % 5 == 0 { 1.0 } else { 0.0 }); m[0] = f64::NAN;
    assert!(matrix(Some(m)).is_err());
}
#[test]
fn long_acyclic_chains_are_bounded_without_recursion() {
    let mut snapshot = snapshot();
    for i in 0..300 { snapshot.elements.insert(format!("chain{i}"), Element { urn:format!("chain{i}"), properties:Value::Null, metadata:Value::Null, representations:BTreeMap::new(), children:vec![Child{key:"next".into(), urn:format!("chain{}",i+1),transform:None}] }); }
    snapshot.revision_id = "chain0".into();
    assert!(artifact(&snapshot, &BTreeMap::new()).unwrap_err().contains("limit"));
}
#[test]
fn wide_repeated_instances_are_bounded_before_the_queue_expands() {
    let mut snapshot = snapshot();
    snapshot.elements.get_mut("root").unwrap().children = (0..=MAX_OCCURRENCES)
        .map(|i| Child { key: i.to_string(), urn: "part".into(), transform: None }).collect();
    assert!(artifact(&snapshot, &BTreeMap::new()).unwrap_err().contains("queued occurrence limit"));
}

#[test]
// Security regression acf_faceae005bc52ffa1d8e37e7a4725a86.
fn repeated_occurrences_reserve_output_before_queue_expansion() {
    let mut snapshot = snapshot();
    snapshot.elements.get_mut("part").unwrap().metadata = json!({"payload":"x".repeat(4096)});
    let root_floor = output::element_output_floor(snapshot.elements.get("root").unwrap()).unwrap()
        + output::value_output_floor(&snapshot.site).unwrap();
    let part_floor = output::element_output_floor(snapshot.elements.get("part").unwrap()).unwrap();
    let limit = root_floor + "forma".len() as u64 + part_floor + "forma/key-61".len() as u64;
    let mut bytes = Vec::new();
    let error = write(&snapshot, &BTreeMap::from([(":blob".into(), triangle())]), &mut bytes, limit).unwrap_err();
    assert_eq!(error, OUTPUT_LIMIT_ERROR);
    // Admission rejects the second child while the root's children are queued,
    // before any data record is emitted. Without the reservation the writer
    // would still fail on the byte limit, but only after streaming records.
    assert!(bytes.ends_with(br#""data":["#), "occurrence admission must refuse before any record is written");
    assert!(bytes.len() as u64 <= limit);
}

#[test]
// Security regression acf_faceae005bc52ffa1d8e37e7a4725a86.
fn counting_writer_never_crosses_output_limit() {
    let snapshot = snapshot();
    let blobs = BTreeMap::from([(":blob".into(), triangle())]);
    let mut complete = Vec::new();
    write(&snapshot, &blobs, &mut complete, u64::MAX).unwrap();
    let exact_limit = complete.len() as u64;
    let mut exact = Vec::new();
    write(&snapshot, &blobs, &mut exact, exact_limit).unwrap();
    assert_eq!(exact, complete);
    let limit = exact_limit - 1;
    let mut limited = Vec::new();
    assert_eq!(write(&snapshot, &blobs, &mut limited, limit).unwrap_err(), OUTPUT_LIMIT_ERROR);
    assert!(limited.len() as u64 <= limit);
}
