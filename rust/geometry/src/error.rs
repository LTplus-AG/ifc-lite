// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use thiserror::Error;

/// Result type for geometry operations
pub type Result<T> = std::result::Result<T, Error>;

/// Errors that can occur during geometry processing
#[derive(Error, Debug)]
pub enum Error {
    #[error(transparent)]
    ProgramStopped(#[from] crate::resource::ProgramStop),

    #[error("Triangulation failed: {0}")]
    TriangulationError(String),

    #[error("Invalid profile: {0}")]
    InvalidProfile(String),

    #[error("Invalid extrusion parameters: {0}")]
    InvalidExtrusion(String),

    #[error("Empty mesh: {0}")]
    EmptyMesh(String),

    #[error("Geometry processing error: {0}")]
    GeometryError(String),

    #[error("Core parser error: {0}")]
    CoreError(#[from] ifc_lite_core::Error),
}

impl Error {
    pub(crate) fn is_meshless(&self) -> bool {
        matches!(self, Self::EmptyMesh(_))
    }

    /// Create a geometry processing error
    #[cold]
    #[inline(never)]
    pub fn geometry(msg: impl Into<String>) -> Self {
        Self::GeometryError(msg.into())
    }

    /// Create a formatted geometry error through one out-of-line cold site so
    /// callers do not inline `alloc::fmt::format` and `String` construction.
    #[cold]
    #[inline(never)]
    pub(crate) fn geometry_fmt(args: std::fmt::Arguments<'_>) -> Self {
        Self::GeometryError(std::fmt::format(args))
    }
}

#[cfg(test)]
mod tests {
    use super::Error;

    #[test]
    fn geometry_fmt_matches_geometry_format() {
        let id = 42u32;
        let expected = Error::geometry(format!("bad entity #{id}: invalid"));
        let actual = Error::geometry_fmt(format_args!("bad entity #{id}: invalid"));
        assert_eq!(actual.to_string(), expected.to_string());
    }
}
