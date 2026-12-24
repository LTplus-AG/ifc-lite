# ifc-history, then the package suites with IfcOpenShell, so that the conformance tests do not skip
J=$(cd "$(dirname "$0")" && pwd); H=$HOME/job
bash "$J/l2-history.sh"
python3 -m venv $H/venv && $H/venv/bin/pip install -q -r tools/ifcopenshell_reference/requirements.lock > $H/pip.log 2>&1
echo "RESULT ifcopenshell exit=$? $($H/venv/bin/python -c 'import ifcopenshell;print(ifcopenshell.version)' 2>&1 | tail -1)"
export IFCOPENSHELL_PYTHON=$H/venv/bin/python
for p in export create mutations parser sdk sandbox cli mcp; do
  pnpm --filter @ifc-lite/$p exec vitest run > $H/s-$p.log 2>&1; rc=$?; sed -E 's/\x1b\[[0-9;]*m//g' $H/s-$p.log > $H/c-$p.log
  echo "RESULT suite-$p exit=$rc $(grep -aE '^ *(Test Files|Tests) ' $H/c-$p.log | tr -s ' ' | tr '\n' ' ')"
  grep -a SKIPPED $H/c-$p.log | cut -c1-180 | sort -u | sed 's/^/RESULT skip: /' | head -8
  [ $rc = 0 ] || grep -aE -A25 '^ *FAIL ' $H/c-$p.log | cut -c1-220 | head -80
done
