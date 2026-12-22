// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! End-to-end fixture regression for #5582: `AC20-FZK-Haus.ifc` authors
//! `IfcSurfaceStyleRendering.SpecularColour` as a scalar
//! `IfcNormalisedRatioMeasure` on named styles this file's own text confirms
//! verbatim — 'Glas' at 1.0 (`#22748`), 'Kiefer, glänzend' at 0.75
//! (`#17448`), 'Kiefer' at 0.1 (`#17390`) — and this test proves the finish reaches real mesh output the
//! way the browser batch path joins it: [`resolve_geometry_finishes`] over the
//! file's styled items, looked up by each mesh's `geometry_item_id`, the same
//! key the colour index (`GeometryStyleInfo`) uses. Not just the unit-level
//! extractor in `style/surface_tests.rs`. An inline model authoring the same
//! three factors pins the join when the catalogued fixture is absent.

use ifc_lite_core::EntityScanner;
use ifc_lite_processing::prepass::{resolve_geometry_finishes, PrepassSpans};
use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::{process_geometry, MeshData};
use rustc_hash::FxHashMap;

const FIXTURE: &str = "ara3d/AC20-FZK-Haus.ifc";

/// The finish index the WASM prepass ships as `styleFinishes`.
fn geometry_finishes(content: &str) -> FxHashMap<u32, SpecularMaterial> {
    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(content.as_bytes());
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        spans.stash(type_name, id, start, end);
    }
    let mut decoder = ifc_lite_core::EntityDecoder::new(content.as_bytes());
    resolve_geometry_finishes(&spans.styled_items, &mut decoder)
}

/// A mesh's finish, joined exactly as the browser batch path joins it.
fn finish_of(m: &MeshData, finishes: &FxHashMap<u32, SpecularMaterial>) -> SpecularMaterial {
    let item = m.geometry_item_id.unwrap_or_else(|| panic!("mesh {} has no geometry_item_id to join on", m.express_id));
    finishes.get(&item).copied().unwrap_or_else(|| panic!("no finish claimed for item #{item} (mesh {})", m.express_id))
}

fn meshes_named<'a>(meshes: &'a [MeshData], name: &str) -> Vec<&'a MeshData> {
    meshes
        .iter()
        .filter(|m| m.material_name.as_deref() == Some(name))
        .collect()
}

/// Assert a joined finish is a dielectric (no metal evidence) with the
/// authored roughness `1 - SpecularColour`. Rust does not floor it: the
/// renderer's shader owns the single `MIN_SPECULAR_ROUGHNESS` clamp (review of
/// #5582), so 'Glas' at 1.0 must come back as exactly 0.0.
fn assert_dielectric(f: SpecularMaterial, expected_roughness: f32, what: &str) {
    assert_eq!(f.metallic, None, "{what}: a dielectric, no metal evidence");
    let roughness = f
        .roughness
        .unwrap_or_else(|| panic!("{what}: missing roughness"));
    assert!(
        (roughness - expected_roughness).abs() < 1e-6,
        "{what}: expected roughness {expected_roughness} (1 - SpecularColour), got {roughness}"
    );
}

/// `(style name, SpecularColour, roughness = 1 - SpecularColour)` for the
/// three styles below. In `AC20-FZK-Haus.ifc`: 'Glas' (`#22748`), 'Kiefer,
/// glänzend' (glossy pine, `#17448`) and plain 'Kiefer' (unvarnished pine,
/// `#17390`). The two pines differ ONLY in that factor, which is what proves
/// the mapping tracks each style's own value rather than a fixed one.
const STYLES: [(&str, f64, f32); 3] = [
    ("Glas", 1.0, 0.0),
    ("Kiefer, gl\u{e4}nzend", 0.75, 0.25),
    ("Kiefer", 0.1, 0.9),
];

/// An inline model with one tessellated proxy per [`STYLES`] row, each styled
/// by its own `IfcStyledItem` whose rendering authors that scalar
/// `SpecularColour`, `SpecularHighlight` unset and `.NOTDEFINED.` reflectance,
/// as the FZK styles are. Proxy `#(100 + 10 k)`, face set `#(101 + 10 k)`.
fn synthetic_model() -> String {
    let mut data = String::from(
        "#1=IFCPROJECT('0$ScRe4drECQ4DMSqUj5582',$,'P',$,$,$,$,(#2),#3);\n\
         #2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
         #3=IFCUNITASSIGNMENT((#6));\n#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #5=IFCAXIS2PLACEMENT3D(#4,$,$);\n#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n",
    );
    for (k, (name, specular, _)) in STYLES.iter().enumerate() {
        let b = 100 + 10 * k;
        let x = 2.0 * k as f64;
        data.push_str(&format!(
            "#{b}=IFCBUILDINGELEMENTPROXY('1Specular{k}00000000000',$,'P{k}',$,$,#{p},#{s},$,$);\n\
             #{p}=IFCLOCALPLACEMENT($,#5);\n#{s}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{r}));\n\
             #{r}=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#{f}));\n\
             #{f}=IFCTRIANGULATEDFACESET(#{l},$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);\n\
             #{l}=IFCCARTESIANPOINTLIST3D((({x:?},0.,0.),({x1:?},0.,0.),({x:?},1.,0.),({x:?},0.,1.)));\n\
             #{c}=IFCCOLOURRGB($,0.6,0.5,0.4);\n\
             #{re}=IFCSURFACESTYLERENDERING(#{c},$,$,$,$,$,IFCNORMALISEDRATIOMEASURE({specular:?}),$,.NOTDEFINED.);\n\
             #{st}=IFCSURFACESTYLE('{name}',.BOTH.,(#{re}));\n#{si}=IFCSTYLEDITEM(#{f},(#{st}),$);\n",
            f = b + 1,
            p = b + 2,
            s = b + 3,
            r = b + 4,
            l = b + 5,
            c = b + 6,
            re = b + 7,
            st = b + 8,
            si = b + 9,
            x1 = x + 1.0,
        ));
    }
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('issue-5582'),'2;1');\n\
         FILE_NAME('s.ifc','2026-09-25T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// The join on a model this file builds itself, so the mapping and the
/// `geometry_item_id` join are pinned without the catalogued fixture.
#[test]
fn scalar_specular_colour_reaches_each_styled_mesh_as_roughness() {
    let content = synthetic_model();
    let result = process_geometry(content.as_str());
    let finishes = geometry_finishes(&content);
    for (k, (name, _, roughness)) in STYLES.iter().enumerate() {
        let id = 100 + 10 * k as u32;
        let meshes: Vec<_> = result
            .meshes
            .iter()
            .filter(|m| m.express_id == id)
            .collect();
        assert_eq!(meshes.len(), 1, "proxy #{id} ({name}) must mesh once");
        assert_eq!(
            meshes[0].geometry_item_id,
            Some(id + 1),
            "proxy #{id} joins on its face set"
        );
        assert_dielectric(
            finish_of(meshes[0], &finishes),
            *roughness,
            &format!("{name} proxy #{id}"),
        );
    }
}

/// The catalogued model, meshed and joined ONCE for all three styles (the file
/// is 2.5 MB; each style used to re-parse and re-mesh it).
#[test]
fn fzk_haus_styles_carry_their_authored_roughness_and_no_metal() {
    let content = ifc_lite_testkit::fixture_text_or_skip!(FIXTURE);
    let result = process_geometry(content.as_str());
    let finishes = geometry_finishes(&content);
    for (name, _, roughness) in STYLES {
        let named = meshes_named(&result.meshes, name);
        assert!(
            !named.is_empty(),
            "expected at least one mesh styled {name:?} in the fixture"
        );
        for m in named {
            assert_dielectric(
                finish_of(m, &finishes),
                roughness,
                &format!("{name} mesh {}", m.express_id),
            );
        }
    }
}
