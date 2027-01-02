// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{CityError, CityFeature, CityModel, Diagnostic};

#[derive(Debug, Clone)]
pub struct Limits {
    pub max_bytes: usize,
    pub max_nesting: usize,
    pub max_values: usize,
    pub max_xml_nodes: usize,
    pub max_vertices: usize,
    pub max_objects: usize,
    pub max_references: usize,
    pub max_surfaces: usize,
    pub max_polygon_vertices: usize,
    pub max_output_vertices: usize,
    pub max_output_indices: usize,
    pub max_output_metadata_bytes: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            max_bytes: 64 * 1024 * 1024,
            max_nesting: 64,
            max_values: 12_000_000,
            max_xml_nodes: 500_000,
            max_vertices: 2_000_000,
            max_objects: 200_000,
            max_references: 8_000_000,
            max_surfaces: 500_000,
            max_polygon_vertices: 20_000,
            max_output_vertices: 4_000_000,
            max_output_indices: 12_000_000,
            max_output_metadata_bytes: 64 * 1024 * 1024,
        }
    }
}
#[derive(Debug, Clone, Default)]
pub struct ParseOptions {
    /// Exact LoD to select. None selects the highest numeric LoD per object.
    pub preferred_lod: Option<String>,
    pub limits: Limits,
}

pub(crate) fn check(value: usize, max: usize, name: &str) -> Result<(), CityError> {
    if value > max {
        Err(CityError::Limit(name.into()))
    } else {
        Ok(())
    }
}

/// Bound lexical expansion before serde allocates an owned JSON tree. Strings
/// are scanned without interpreting escapes; serde performs syntax validation.
pub(crate) fn preflight(bytes: &[u8], limits: &Limits) -> Result<(), CityError> {
    check(bytes.len(), limits.max_bytes, "input bytes")?;
    let (mut depth, mut values) = (0usize, 0usize);
    let (mut string, mut escaped, mut atom) = (false, false, false);
    for &b in bytes {
        if string {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                string = false;
            }
            continue;
        }
        match b {
            b'"' => {
                string = true;
                atom = false;
                values += 1;
            }
            b'[' | b'{' => {
                depth += 1;
                values += 1;
                atom = false;
            }
            b']' | b'}' => {
                depth = depth.saturating_sub(1);
                atom = false;
            }
            b',' | b':' | b' ' | b'\n' | b'\r' | b'\t' => atom = false,
            _ if !atom => {
                atom = true;
                values += 1;
            }
            _ => {}
        }
        check(depth, limits.max_nesting.min(100), "JSON nesting")?;
        check(values, limits.max_values, "JSON values")?;
    }
    Ok(())
}

pub(crate) struct Budget<'a> {
    pub limits: &'a Limits,
    pub references: usize,
    pub surfaces: usize,
    pub vertices: usize,
    pub indices: usize,
    /// Problems that a reader counted instead of listing them.
    pub unlisted: usize,
    /// Notes that a reader recorded among the diagnostics. They are no problems.
    pub noted: usize,
    metadata_bytes: usize,
    source_vertices: usize,
}
impl<'a> Budget<'a> {
    pub fn new(limits: &'a Limits) -> Self {
        Self {
            limits,
            references: 0,
            surfaces: 0,
            vertices: 0,
            indices: 0,
            unlisted: 0,
            noted: 0,
            metadata_bytes: 0,
            source_vertices: 0,
        }
    }
    pub fn source_vertices(&mut self, n: usize) -> Result<(), CityError> {
        self.source_vertices = self.source_vertices.saturating_add(n);
        check(
            self.source_vertices,
            self.limits.max_vertices,
            "source vertex expansion",
        )
    }
    pub fn references(&mut self, n: usize) -> Result<(), CityError> {
        self.references = self.references.saturating_add(n);
        check(self.references, self.limits.max_references, "references")
    }
    /// Charge the length of a source text.
    pub fn source_text(&mut self, text: &str) -> Result<(), CityError> {
        self.references(text.len() / 256)
    }
    pub fn surface(&mut self) -> Result<(), CityError> {
        self.surfaces = self.surfaces.saturating_add(1);
        check(self.surfaces, self.limits.max_surfaces, "surface expansion")
    }
    /// Account repeated semantic payloads before cloning them into mesh parts.
    pub fn metadata(&mut self, value: &serde_json::Value) -> Result<(), CityError> {
        let mut stack = vec![value];
        while let Some(value) = stack.pop() {
            let size = match value {
                serde_json::Value::String(s) => s.len().saturating_add(2),
                serde_json::Value::Array(a) => {
                    stack.extend(a);
                    a.len().saturating_add(2)
                }
                serde_json::Value::Object(o) => {
                    stack.extend(o.values());
                    o.keys()
                        .fold(2usize, |n, k| n.saturating_add(k.len()).saturating_add(4))
                }
                _ => 32,
            };
            self.text(size)?;
        }
        Ok(())
    }
    /// Charge everything that a finished feature says about itself and its parts.
    pub fn feature(&mut self, feature: &CityFeature) -> Result<(), CityError> {
        let links = feature.parents.iter().chain(&feature.children).map(String::len).sum::<usize>();
        self.text(feature.id.len() + feature.object_type.len() + links)?;
        self.metadata(&feature.attributes)?;
        for part in &feature.mesh.parts {
            self.text(part.name.len() + part.lod.as_ref().map_or(0, String::len))?;
            if let Some(semantic) = &part.semantic {
                self.metadata(semantic)?;
            }
        }
        Ok(())
    }
    /// Charge text copied into the result: metadata, repeated ids, diagnostics.
    pub fn text(&mut self, bytes: usize) -> Result<(), CityError> {
        self.metadata_bytes = self.metadata_bytes.saturating_add(bytes);
        check(
            self.metadata_bytes,
            self.limits.max_output_metadata_bytes,
            "output metadata bytes",
        )
    }
    /// The one way to record a problem: a note that also marks the model incomplete.
    pub fn diagnose(
        &mut self,
        out: &mut CityModel,
        id: Option<&str>,
        code: &str,
        message: impl Into<String>,
    ) -> Result<(), CityError> {
        self.note(out, id, code, message)?;
        out.complete = false;
        Ok(())
    }
    /// Record a decision that leaves the model complete. Charges the copied text,
    /// which a source can repeat once per surface.
    pub fn note(
        &mut self,
        out: &mut CityModel,
        id: Option<&str>,
        code: &str,
        message: impl Into<String>,
    ) -> Result<(), CityError> {
        let message = message.into();
        self.text(code.len() + id.map_or(0, str::len) + message.len())?;
        out.diagnostics.push(Diagnostic {
            code: code.into(),
            object_id: id.map(str::to_owned),
            message,
        });
        Ok(())
    }
    pub fn output(&mut self, vertices: usize, indices: usize) -> Result<(), CityError> {
        self.vertices = self.vertices.saturating_add(vertices);
        self.indices = self.indices.saturating_add(indices);
        check(
            self.vertices,
            self.limits.max_output_vertices,
            "output vertices",
        )?;
        check(
            self.indices,
            self.limits.max_output_indices,
            "output indices",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CityMesh, CityMeshPart};
    use serde_json::json;

    /// #14197: grids and seams left out the type, the part name and its meaning.
    #[test]
    fn every_text_of_a_feature_is_charged() {
        let fits = |long: usize| {
            let text = |field: usize| if field == long { "x".repeat(1000) } else { "x".into() };
            let feature = CityFeature {
                id: text(0),
                object_type: text(1),
                parents: vec![text(2)],
                children: vec![text(3)],
                attributes: json!({"a": text(4)}),
                origin: [0.0; 3],
                mesh: CityMesh {
                    parts: vec![CityMeshPart {
                        name: text(5),
                        first_index: 0,
                        index_count: 0,
                        geometry_index: 0,
                        surface_index: 0,
                        boundary_path: Vec::new(),
                        lod: Some(text(6)),
                        semantic: Some(json!({"type": text(7)})),
                    }],
                    ..CityMesh::default()
                },
            };
            let limits = Limits { max_output_metadata_bytes: 999, ..Limits::default() };
            Budget::new(&limits).feature(&feature).is_ok()
        };
        for field in 0..8 {
            assert!(!fits(field), "field {field}");
        }
        assert!(fits(8));
    }
}
