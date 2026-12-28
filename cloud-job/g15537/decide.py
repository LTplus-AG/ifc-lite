import re, sys
lines = re.findall(r"\(route-([a-z-]+), ([^)]+)\) (MOVED.*|has no pin.*|is pinned.*)", open(sys.argv[1]).read())
for r, c, rest in lines: print(f"  route-{r} {c} {rest}")
routes = {r for r, c, _ in lines}; cases = {c for r, c, _ in lines}
need = {"stream", "parquet-stream", "parse", "parquet", "parquet-optimized"}
ok = cases == {"signal_IFC4X3_ADD2"} and need <= routes and open(sys.argv[2]).read() == "1"
print("moved routes:", sorted(routes)); print("moved cases:", sorted(cases)); print("geometry routes not moved:", sorted(need - routes))
print("REPIN" if ok else "STOP")
