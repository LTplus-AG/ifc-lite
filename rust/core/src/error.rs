// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use thiserror::Error;

/// Result type for IFC-Lite core operations
pub type Result<T> = std::result::Result<T, Error>;

/// Errors that can occur during IFC parsing
#[derive(Error, Debug)]
pub enum Error {
    #[error("Parse error at position {position}: {message}")]
    ParseError { position: usize, message: String },

    #[error("Invalid entity reference: #{0}")]
    InvalidEntityRef(u32),

    #[error("Invalid IFC type: {0}")]
    InvalidIfcType(String),

    #[error("Unexpected token at position {position}: expected {expected}, got {got}")]
    UnexpectedToken {
        position: usize,
        expected: String,
        got: String,
    },

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("UTF-8 error: {0}")]
    Utf8(#[from] std::str::Utf8Error),

    /// The record holds a `REAL` literal the double range cannot represent
    /// (`1.E400`), refused by input admission (#7678). A lossless decode
    /// reads the same record for the data model.
    #[error("Entity #{0} holds a REAL outside the double range; refused by input admission")]
    UnrepresentableReal(u32),

    /// A point or direction record that is not an `IfcCartesianPoint` /
    /// `IfcDirection` holding 2 or 3 finite numbers, or an optional reference
    /// slot holding anything but `$`, `*` or `#n`, refused as geometry input
    /// (F3b, D3). Counted with the unrepresentable reals in
    /// `EntityDecoder::refused_records`.
    #[error("Entity #{0} is malformed geometry input; refused")]
    MalformedRecord(u32),

    /// The record holds more attributes or values than one STEP record may
    /// (`limits::MAX_STEP_RECORD_ATTRIBUTES`, `limits::MAX_STEP_RECORD_TOKENS`),
    /// refused before the rest of it is built (#13610). Counted with the
    /// unrepresentable reals in `EntityDecoder::refused_records`.
    #[error("Entity #{id} holds more than {limit}, the most one STEP record may hold; refused")]
    RecordTooWide { id: u32, limit: RecordWidthLimit },

    /// A declared conversion-based length unit whose factor (the
    /// `IFCMEASUREWITHUNIT` `factor`) is not a positive finite number, so no
    /// metre scale is right for the model (#7678, CORE-15). `overflowed`: the
    /// factor read as `+inf` (`1.E400`), which main used as the scale. Also a
    /// factor given in a unit that cannot be followed to metres: one that is
    /// missing or no length, or a chain that loops or is too long (#15458).
    #[error("Length unit factor #{factor} gives no positive finite size in metres; geometry refused")]
    UnusableUnitFactor { factor: u32, overflowed: bool },
}

/// Which bound an [`Error::RecordTooWide`] record passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordWidthLimit {
    Attributes,
    Tokens,
}

impl std::fmt::Display for RecordWidthLimit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Attributes => write!(f, "{} attributes", crate::limits::MAX_STEP_RECORD_ATTRIBUTES),
            Self::Tokens => write!(f, "{} values", crate::limits::MAX_STEP_RECORD_TOKENS),
        }
    }
}

impl Error {
    /// The record input admission refused, when that is why the decode failed:
    /// an unrepresentable REAL or a record too wide to build. Every consumer
    /// that separates a refusal from a malformed record asks here.
    pub fn refused_record(&self) -> Option<u32> {
        match self {
            Self::UnrepresentableReal(id) | Self::RecordTooWide { id, .. } => Some(*id),
            _ => None,
        }
    }

    #[cold]
    #[inline(never)]
    pub fn parse(position: usize, message: impl Into<String>) -> Self {
        Self::ParseError {
            position,
            message: message.into(),
        }
    }

    #[cold]
    #[inline(never)]
    pub fn unexpected(
        position: usize,
        expected: impl Into<String>,
        got: impl Into<String>,
    ) -> Self {
        Self::UnexpectedToken {
            position,
            expected: expected.into(),
            got: got.into(),
        }
    }
}
