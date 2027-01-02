# SPDX-License-Identifier: MPL-2.0
"""Use only in a disposable factory-startup background Blender process."""
import sys
from pathlib import Path

import addon_utils
import bpy

if not bpy.app.background or "--factory-startup" not in sys.argv or "--" not in sys.argv:
    raise RuntimeError("Use the isolated background command in author/README.md")
src, dest = map(Path, sys.argv[sys.argv.index("--") + 1:])
if dest.exists() or src.suffix != ".ifc" or dest.suffix != ".ifc":
    raise ValueError("Use an IFC input and a new IFC output path")
if not addon_utils.enable("bl_ext.blender_org.bonsai", default_set=True):
    raise RuntimeError("Bonsai extension unavailable")
import bonsai.tool as tool

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
loaded = bpy.ops.bim.load_project(filepath=str(src), should_start_fresh_session=False,
                                  is_advanced=False, skip_recent=True)
model = tool.Ifc.get()
if loaded != {"FINISHED"} or not model or tool.Project.get_project_props().is_loading:
    raise RuntimeError("Project load did not complete")
elements = model.by_type("IfcElement")
if len(elements) != 3 or any(tool.Ifc.get_object(e) is None for e in elements):
    raise RuntimeError("Expected three linked elements")
saved = bpy.ops.bim.save_project(filepath=str(dest), should_save_as=True, skip_recent=True)
if saved != {"FINISHED"} or not dest.is_file():
    raise RuntimeError("Project save did not complete")
print("Saved", dest.name, "with three linked elements")
