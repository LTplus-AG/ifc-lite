#!/bin/bash
# Installs the IfcOpenShell reference into ~/ifcos (own venv) and proves that it loads. numpy 2.0.2 has wheels up to Python 3.12.
set -eu
for p in python3.12 python3.11 python3.10 python3; do command -v $p > /dev/null || continue
  rm -rf ~/ifcos; $p -m venv ~/ifcos || { python3 -m pip install -q --user virtualenv && python3 -m virtualenv -q -p $p ~/ifcos; } || continue
  ~/ifcos/bin/python -m pip install -q -r tools/ifcopenshell_reference/requirements.lock && break; done
~/ifcos/bin/python -c 'import sys, ifcopenshell, ifcopenshell.validate, pytest; print("[# IfcOpenShell", ifcopenshell.version, "on Python", sys.version.split()[0])'
