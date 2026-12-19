// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{CityError, CityModel, Diagnostic};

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
    /// Charge text copied into the result: metadata, repeated ids, diagnostics.
    pub fn text(&mut self, bytes: usize) -> Result<(), CityError> {
        self.metadata_bytes = self.metadata_bytes.saturating_add(bytes);
        check(
            self.metadata_bytes,
            self.limits.max_output_metadata_bytes,
            "output metadata bytes",
        )
    }
    /// The one way to record a problem: marks the model incomplete and charges
    /// the copied text, which a source can repeat once per refused surface.
    pub fn diagnose(
        &mut self,
        out: &mut CityModel,
        id: Option<&str>,
        code: &str,
        message: impl Into<String>,
    ) -> Result<(), CityError> {
        let message = message.into();
        self.text(code.len() + id.map_or(0, str::len) + message.len())?;
        out.complete = false;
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
