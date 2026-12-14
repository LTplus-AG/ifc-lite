// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Dynamic attribute values decoded from STEP records, with typed-wrapper
//! unwrapping and batch coordinate/index readers.

use crate::parser::Token;

/// IFC entity attribute value
#[derive(Debug, Clone)]
pub enum AttributeValue {
    /// Entity reference
    EntityRef(u32),
    /// String value
    String(String),
    /// Integer value
    Integer(i64),
    /// Float value
    Float(f64),
    /// STEP binary literal `"0FF"`: the raw content between the quotes
    /// (unused-bits digit, then hex), undecoded. Decode it with
    /// [`crate::step_encoding::decode_step_binary`].
    Binary(String),
    /// Enum value
    Enum(String),
    /// List of values
    List(Vec<AttributeValue>),
    /// A typed parameter, `IFCLABEL('x')` or `IFCPARAMETERVALUE(0.5)`: the
    /// upper-case type name and its value. A genuine two-item list is a
    /// [`AttributeValue::List`], never this. One argument is `value`; none
    /// is `Null`; several (not valid for an IFC defined type) are a `List`.
    /// Read it with [`Self::as_typed`], [`Self::unwrap_typed`] and
    /// [`Self::typed_value`]; `as_float`, `as_int`, `as_string` and
    /// `as_enum` see through it.
    Typed { name: Box<str>, value: Box<AttributeValue> },
    /// Null/undefined
    Null,
    /// Derived value (*)
    Derived,
}

impl AttributeValue {
    /// Convert from Token
    ///
    /// A [`Token::UnrepresentableReal`] converts to the signed infinity it
    /// overflowed to, the value it decoded to before #7678. The decoder uses
    /// [`Self::from_token_noting`] instead, to learn that the record held one.
    pub fn from_token(token: &Token) -> Self {
        Self::from_token_noting(token, &mut false)
    }

    /// [`Self::from_token`] that sets `unrepresentable` when any value in the
    /// token is a [`Token::UnrepresentableReal`], so the decoder can apply the
    /// input-admission rule without a second walk (#7678).
    pub(crate) fn from_token_noting(token: &Token, unrepresentable: &mut bool) -> Self {
        Self::try_from_token_noting(token, unrepresentable)
            .expect("infallible token conversion allocation")
    }

    /// Fallible form used at the untrusted record boundary. Every vector whose
    /// size comes from STEP input is reserved before recursive conversion, so
    /// allocator pressure becomes a parse refusal instead of an abort.
    pub(crate) fn try_from_token_noting(
        token: &Token,
        unrepresentable: &mut bool,
    ) -> std::result::Result<Self, std::collections::TryReserveError> {
        match token {
            Token::EntityRef(id) => Ok(AttributeValue::EntityRef(*id)),
            // The one literal funnel: un-double `''`, THEN decode the
            // backslash escapes (see `decode_step_literal`). The tokenizer
            // hands over the raw inner bytes, and `quick_metadata.rs`-style
            // raw-byte readers never build a Token, so nothing double-collapses
            // (#2323, CORE-16).
            Token::String(s) => Ok(AttributeValue::String(
                crate::step_encoding::decode_step_literal_inner(s).into_owned(),
            )),
            Token::Binary(hex) => {
                Ok(AttributeValue::Binary(String::from_utf8_lossy(hex).into_owned()))
            }
            Token::Integer(i) => Ok(AttributeValue::Integer(*i)),
            Token::Float(f) => Ok(AttributeValue::Float(*f)),
            Token::UnrepresentableReal(raw) => {
                *unrepresentable = true;
                let negative = raw.first() == Some(&b'-');
                Ok(AttributeValue::Float(if negative { f64::NEG_INFINITY } else { f64::INFINITY }))
            }
            Token::Enum(e) => Ok(AttributeValue::Enum(String::from_utf8_lossy(e).into_owned())),
            Token::List(items) => {
                let mut values = Vec::new();
                values.try_reserve_exact(items.len())?;
                for item in items {
                    values.push(Self::try_from_token_noting(item, unrepresentable)?);
                }
                Ok(AttributeValue::List(values))
            }
            Token::TypedValue(type_name, args) => {
                // The name is a STEP keyword, so its case is not significant
                // (ISO 10303-21). Fold it to the EXPRESS spelling here, once, so
                // every consumer can match uppercase literals and every exporter
                // emits the canonical name (#4707). Still one allocation: an
                // uppercase name is borrowed until `into_owned`.
                let name = String::from_utf8_lossy(type_name);
                let value = match args.len() {
                    0 => AttributeValue::Null,
                    1 => Self::try_from_token_noting(&args[0], unrepresentable)?,
                    _ => {
                        let mut values = Vec::new();
                        values.try_reserve_exact(args.len())?;
                        for arg in args {
                            values.push(Self::try_from_token_noting(arg, unrepresentable)?);
                        }
                        AttributeValue::List(values)
                    }
                };
                Ok(AttributeValue::Typed {
                    name: crate::schema_helpers::normalise_uppercase(&name).into_owned().into_boxed_str(),
                    value: Box::new(value),
                })
            }
            Token::Null => Ok(AttributeValue::Null),
            Token::Derived => Ok(AttributeValue::Derived),
        }
    }

    /// Get as entity reference
    #[inline]
    pub fn as_entity_ref(&self) -> Option<u32> {
        match self {
            AttributeValue::EntityRef(id) => Some(*id),
            _ => None,
        }
    }

    /// Get as string, seeing through a typed wrapper (`IFCLABEL('x')`).
    #[inline]
    pub fn as_string(&self) -> Option<&str> {
        match self {
            AttributeValue::String(s) => Some(s),
            AttributeValue::Typed { value, .. } => value.as_string(),
            _ => None,
        }
    }

    /// The raw hex of a binary literal (`"0FF"` gives `0FF`), undecoded.
    /// `None` for every other value, a string included.
    #[inline]
    pub fn as_binary_hex(&self) -> Option<&str> {
        match self {
            AttributeValue::Binary(hex) => Some(hex),
            _ => None,
        }
    }

    /// Get as enum value (strips the dots from .ENUM.), seeing through a
    /// typed wrapper (`IFCBOOLEAN(.T.)`).
    #[inline]
    pub fn as_enum(&self) -> Option<&str> {
        match self {
            AttributeValue::Enum(s) => Some(s),
            AttributeValue::Typed { value, .. } => value.as_enum(),
            _ => None,
        }
    }

    /// Get as float, reading an integer too and seeing through a typed
    /// wrapper like `IFCNORMALISEDRATIOMEASURE(0.5)`.
    #[inline]
    pub fn as_float(&self) -> Option<f64> {
        match self {
            AttributeValue::Float(f) => Some(*f),
            AttributeValue::Integer(i) => Some(*i as f64),
            AttributeValue::Typed { value, .. } => value.as_float(),
            _ => None,
        }
    }

    /// Get as integer (more efficient than as_float for indices), seeing
    /// through a typed wrapper (`IFCINTEGER(5)`). A REAL reads only when it
    /// is integral and in range (`3.` is 3; `3.7`, NaN and infinity are
    /// `None`, where this used to truncate them).
    #[inline]
    pub fn as_int(&self) -> Option<i64> {
        match self {
            AttributeValue::Integer(i) => Some(*i),
            // `i64::MAX as f64` is 2^63, which does not fit, hence `<`.
            AttributeValue::Float(f)
                if f.fract() == 0.0 && *f >= i64::MIN as f64 && *f < i64::MAX as f64 =>
            {
                Some(*f as i64)
            }
            AttributeValue::Typed { value, .. } => value.as_int(),
            _ => None,
        }
    }

    /// Get as list
    #[inline]
    pub fn as_list(&self) -> Option<&[AttributeValue]> {
        match self {
            AttributeValue::List(items) => Some(items),
            _ => None,
        }
    }

    /// The members of an attribute that holds entity references: a list's
    /// items, or a bare reference as a one-element slice.
    ///
    /// `IfcPropertySetDefinitionSet` is the one defined type in the bundled
    /// schemas that aggregates entities, and it appears only inside
    /// `IfcPropertySetDefinitionSelect` (`IfcRelDefinesByProperties.
    /// RelatingPropertyDefinition`). ISO 10303-21 writes a defined type inside
    /// a SELECT as a typed parameter, `IFCPROPERTYSETDEFINITIONSET((#1,#2))`,
    /// which decodes to `[String(name), List(set)]`; that yields the set.
    /// Exporters also write the set bare, `(#1,#2)`, which is the list case.
    ///
    /// Callers choose their own policy for non-reference members: `get_refs`
    /// skips them, a strict reader can reject them.
    pub fn as_ref_members(&self) -> Option<&[AttributeValue]> {
        match self {
            AttributeValue::EntityRef(_) => Some(std::slice::from_ref(self)),
            AttributeValue::List(items) => Some(items),
            AttributeValue::Typed { name, value } => match &**value {
                AttributeValue::List(set) if &**name == "IFCPROPERTYSETDEFINITIONSET" => Some(set),
                // `IFCPROPERTYSETDEFINITIONSET(#1)`: a wrapper round one reference.
                AttributeValue::EntityRef(_) => Some(std::slice::from_ref(&**value)),
                _ => None,
            },
            _ => None,
        }
    }

    /// Check if null/derived
    #[inline]
    pub fn is_null(&self) -> bool {
        matches!(self, AttributeValue::Null | AttributeValue::Derived)
    }

    /// Batch parse 3D coordinates from a list of coordinate triples
    /// Returns flattened f32 array: [x0, y0, z0, x1, y1, z1, ...]
    /// Optimized for large coordinate lists
    #[inline]
    pub fn parse_coordinate_list_3d(coord_list: &[AttributeValue]) -> Vec<f32> {
        let mut result = Vec::with_capacity(coord_list.len() * 3);

        for coord_attr in coord_list {
            if let Some(coord) = coord_attr.as_list() {
                // Fast path: extract x, y, z directly via iterator
                let mut coords = coord.iter();
                let x = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0) as f32;
                let y = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0) as f32;
                let z = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0) as f32;

                result.push(x);
                result.push(y);
                result.push(z);
            }
        }

        result
    }

    /// Batch parse 2D coordinates from a list of coordinate pairs
    /// Returns flattened f32 array: [x0, y0, x1, y1, ...]
    #[inline]
    pub fn parse_coordinate_list_2d(coord_list: &[AttributeValue]) -> Vec<f32> {
        let mut result = Vec::with_capacity(coord_list.len() * 2);

        for coord_attr in coord_list {
            if let Some(coord) = coord_attr.as_list() {
                let mut coords = coord.iter();
                let x = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0) as f32;
                let y = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0) as f32;

                result.push(x);
                result.push(y);
            }
        }

        result
    }

    /// This value as a 0-based index under the one IFC index rule, shared
    /// with [`crate::parse_indices_direct`]: an INTEGER in `1..=u32::MAX`.
    /// `None` for `0`, a negative or oversized INTEGER, and any other value,
    /// a REAL included (`IfcPositiveInteger` is an INTEGER; #7689).
    #[inline]
    pub fn as_ifc_index(&self) -> Option<u32> {
        match self {
            AttributeValue::Integer(i) => crate::fast_parse::ifc_index_to_zero_based(*i),
            _ => None,
        }
    }

    /// Batch parse triangle indices from a `CoordIndex` list of index
    /// triples into flat 0-based corners, three per face (#7689).
    ///
    /// A value that fails [`Self::as_ifc_index`] reads as
    /// [`crate::INVALID_INDEX`], and a face that is not a list of exactly
    /// three values reads as three of them, so every face keeps its slot
    /// and none shifts the faces after it. Consumers drop any triangle with
    /// a corner `>= vertex_count`. `parse_indices_direct` reads raw bytes
    /// under the same rule.
    #[inline]
    pub fn parse_index_list(face_list: &[AttributeValue]) -> Vec<u32> {
        let mut result = Vec::with_capacity(face_list.len() * 3);
        for face_attr in face_list {
            match face_attr.as_list() {
                Some([a, b, c]) => result.extend(
                    [a, b, c].map(|v| v.as_ifc_index().unwrap_or(crate::INVALID_INDEX)),
                ),
                _ => result.extend([crate::INVALID_INDEX; 3]),
            }
        }
        result
    }

    /// Batch parse coordinate list with f64 precision
    /// Returns Vec of (x, y, z) tuples
    #[inline]
    pub fn parse_coordinate_list_3d_f64(coord_list: &[AttributeValue]) -> Vec<(f64, f64, f64)> {
        coord_list
            .iter()
            .filter_map(|coord_attr| {
                let coord = coord_attr.as_list()?;
                let mut coords = coord.iter();
                let x = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0);
                let y = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0);
                let z = coords.next().and_then(AttributeValue::as_float).unwrap_or(0.0);
                Some((x, y, z))
            })
            .collect()
    }
}
