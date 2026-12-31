// SPDX-License-Identifier: MPL-2.0
//! The geometry of a new object or type: what a [`Representation`] can be.

use super::add_types::Extrusion;
use super::types::{ObjectRef, SurfaceColour, TriangleMesh};

#[derive(Debug, Clone)]
#[non_exhaustive]
pub enum Representation {
    /// No `IfcProductDefinitionShape` at all.
    None,
    Extrusion(Extrusion),
    /// Several extruded solids, one item each in a single `Body`
    /// representation, such as a region in several disjoint parts. At least
    /// one. They are not checked for overlap: IFC reads a body as the union
    /// of its items, but a reader summing their volumes counts an overlap
    /// twice.
    Extrusions(Vec<Extrusion>),
    /// A mesh in the object's local coordinates.
    Mesh(TriangleMesh),
    /// Several meshes in the object's local coordinates, each with its own
    /// colour or none: one item each in a single `Body` representation, such
    /// as a window's frame and its glass. At least one. The object's (or
    /// type's) own `style` must be unset. In IFC2X3 the items are breps when
    /// every mesh is closed, else all are surface models, because a
    /// representation holds one kind of item there.
    Meshes(Vec<StyledMesh>),
    /// No geometry of its own: the object instances its type's `Body`
    /// representation maps through `IfcMappedItem`s. The type is the
    /// object's `type_link`: a type in the source that has representation
    /// maps, or a new type with a `representation`. The colour is the
    /// type's.
    Mapped(MappedBody),
    /// Every representation of a product in the source (`Body`, `Axis`,
    /// `FootPrint`, `Box`, ...): the object gets its own
    /// `IfcProductDefinitionShape` and one representation per representation
    /// of that product (same context, identifier and type) listing the
    /// product's own items, so anything attached to an item, such as a style
    /// or an item-level layer, applies to both. Items are positioned relative
    /// to the object placement, so the object shows the same geometry at its
    /// own placement. The colour is the product's. Openings that void the
    /// product, its projections and the layer assignments of its
    /// representations are not carried; an object that needs openings
    /// declares its own.
    SameAs(ObjectRef),
}

/// How an object places its type's mapped representation: `transform`
/// (row-major, file length units) takes the map's coordinates into the
/// object's local frame. A rotation and a translation, no scale. Identity
/// puts the type's geometry at the object's placement, which is where most
/// files keep it.
#[derive(Debug, Clone, Copy)]
#[non_exhaustive]
pub struct MappedBody {
    pub transform: [[f64; 4]; 4],
}

/// One mesh of [`Representation::Meshes`] and the colour it is shown in.
#[derive(Debug, Clone)]
#[non_exhaustive]
pub struct StyledMesh {
    pub mesh: TriangleMesh,
    /// `None` writes the mesh without a style.
    pub style: Option<SurfaceColour>,
}

impl StyledMesh {
    /// `mesh` with no colour.
    pub fn new(mesh: TriangleMesh) -> Self {
        Self { mesh, style: None }
    }

    pub fn with_style(mut self, style: SurfaceColour) -> Self {
        self.style = Some(style);
        self
    }
}

impl Representation {
    /// The extruded solids of an `Extrusion` or `Extrusions`; none for the
    /// other variants.
    pub(crate) fn extrusions(&self) -> &[Extrusion] {
        match self {
            Representation::Extrusion(e) => std::slice::from_ref(e),
            Representation::Extrusions(es) => es,
            Representation::None
            | Representation::Mesh(_)
            | Representation::Meshes(_)
            | Representation::Mapped(_)
            | Representation::SameAs(_) => &[],
        }
    }
}
