# Installing and hosting retained engines (moved)

This maintainer guide moved to [docs/contributing/retained-installation.md](../contributing/retained-installation.md).

<a id="installing-and-hosting-retained-engines-draft"></a>

Sections that moved:

<a id="build-and-stage"></a>
[Build and stage](../contributing/retained-installation.md#build-and-stage)

<a id="source-availability-and-notices"></a>
[Source availability and notices](../contributing/retained-installation.md#source-availability-and-notices)

<a id="url-layout-and-headers"></a>
[URL layout and headers](../contributing/retained-installation.md#url-layout-and-headers)

<a id="verify-the-installed-copy"></a>
[Verify the installed copy](../contributing/retained-installation.md#verify-the-installed-copy)

## Production on ifclite.com (opt-in setting)

See [Production on ifclite.com (opt-in setting)](../contributing/retained-installation.md#production-on-ifclitecom-opt-in-setting).

## Exports from the retained viewer

A model the viewer holds from the retained kernel (`?kernel=retained`) exports the geometry on screen or refuses.

- **GLB** takes the meshes the viewer holds, GPU-instanced occurrences included; it never re-meshes the file with the
  exact engine. It is refused while the retained model is incomplete (any product refused or cancelled) or
  shape-only. A visible-only GLB can still omit products hidden by the viewer's visibility filters. (The GLB writer gives every material the same
  default metallic/roughness, on both kernels.)
- **USD, Rhino (3DM), Cesium ion and the energy models (HBJSON, DFJSON)** rebuild their geometry from the file with
  the exact engine (Cesium ion uploads the model's STEP for Cesium to re-mesh). While any loaded model is retained
  their commands are disabled with a reason; reload the model with the exact kernel to use them.
- **KMZ and the IFC5 output** are built from the held meshes and, like GLB, are refused while the retained model is
  incomplete or shape-only. IFC4 STEP export and IFC5 changes-only and geometry-disabled exports remain available.
- **Unsectioned IFC (STEP), CSV and JSON** need no geometry kernel and work unchanged. Sectioned STEP export
  rebuilds exact tessellation, including its outside test, and is refused when an exported model is retained.
  The IFC ribbon still opens the dialog with section planes visible: keep **Export Visible Only** off for
  unsectioned STEP, or choose geometry-disabled IFC5. Reload with the exact kernel to export a section.
