// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Human-readable divergence reporting for [`MeshManifest`] comparisons.

use super::{MeshManifest, MeshManifestEntry};

/// `None` if the manifests match; otherwise a human-readable report that
/// identifies WHICH mesh diverged (index, express id, per-mesh hash), not just
/// the top-level mismatch.
pub fn diff_report(expected: &MeshManifest, actual: &MeshManifest) -> Option<String> {
    if expected == actual {
        return None;
    }
    let mut lines = Vec::new();
    if expected.hash != actual.hash {
        lines.push(format!("hash: expected {} got {}", expected.hash, actual.hash));
    }
    if expected.mesh_count != actual.mesh_count {
        lines.push(format!(
            "mesh_count: expected {} got {}",
            expected.mesh_count, actual.mesh_count
        ));
    }
    if expected.vertex_count != actual.vertex_count {
        lines.push(format!(
            "vertex_count: expected {} got {}",
            expected.vertex_count, actual.vertex_count
        ));
    }
    if expected.triangle_count != actual.triangle_count {
        lines.push(format!(
            "triangle_count: expected {} got {}",
            expected.triangle_count, actual.triangle_count
        ));
    }
    if expected.voids_hash != actual.voids_hash {
        lines.push(format!(
            "voids_hash: expected {} got {}",
            expected.voids_hash, actual.voids_hash
        ));
    }
    if expected.void_host_count != actual.void_host_count {
        lines.push(format!(
            "void_host_count: expected {} got {}",
            expected.void_host_count, actual.void_host_count
        ));
    }
    if expected.material_colors_hash != actual.material_colors_hash {
        lines.push(format!(
            "material_colors_hash: expected {} got {}",
            expected.material_colors_hash, actual.material_colors_hash
        ));
    }
    if expected.material_element_count != actual.material_element_count {
        lines.push(format!(
            "material_element_count: expected {} got {}",
            expected.material_element_count, actual.material_element_count
        ));
    }
    if expected.styles_hash != actual.styles_hash {
        lines.push(format!(
            "styles_hash: expected {} got {}",
            expected.styles_hash, actual.styles_hash
        ));
    }
    if expected.style_entry_count != actual.style_entry_count {
        lines.push(format!(
            "style_entry_count: expected {} got {}",
            expected.style_entry_count, actual.style_entry_count
        ));
    }
    let fmt = |m: &MeshManifestEntry| {
        format!(
            "#{} class {} v{} t{} pos={} nrm={} io={}",
            m.express_id,
            m.geometry_class,
            m.vertex_count,
            m.triangle_count,
            m.positions_hash,
            m.normals_hash,
            m.indices_origin_hash,
        )
    };
    let common = expected.meshes.len().min(actual.meshes.len());
    for i in 0..common {
        let (e, a) = (&expected.meshes[i], &actual.meshes[i]);
        if e != a {
            let mut which = Vec::new();
            if e.express_id != a.express_id {
                which.push("express_id");
            }
            if e.geometry_class != a.geometry_class {
                which.push("geometry_class");
            }
            if e.vertex_count != a.vertex_count {
                which.push("vertex_count");
            }
            if e.triangle_count != a.triangle_count {
                which.push("triangle_count");
            }
            if e.positions_hash != a.positions_hash {
                which.push("positions");
            }
            if e.normals_hash != a.normals_hash {
                which.push("normals");
            }
            if e.indices_origin_hash != a.indices_origin_hash {
                which.push("indices/origin");
            }
            lines.push(format!(
                "mesh[{i}]: differs in [{}]: expected {} got {}",
                which.join("+"),
                fmt(e),
                fmt(a)
            ));
        }
    }
    for (i, e) in expected.meshes.iter().enumerate().skip(common) {
        lines.push(format!("mesh[{i}]: expected {} got NOTHING", fmt(e)));
    }
    for (i, a) in actual.meshes.iter().enumerate().skip(common) {
        lines.push(format!("mesh[{i}]: expected NOTHING got {}", fmt(a)));
    }
    Some(lines.join("\n"))
}
