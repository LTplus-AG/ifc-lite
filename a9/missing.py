# writes a file with 1,000,000 references to distinct records that do not exist
import sys
with open(sys.argv[1],'w') as f:
    f.write("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);\n#2=IFCWALL('w',$,'W',$,$,$,$,$,$);\n")
    for i in range(10000):
        refs=','.join(f'#{10_000_000+i*100+k}' for k in range(100))
        f.write(f"#{10+i}=IFCPROPERTYSET('s{i}',$,'Pset_{i}',$,({refs}));\n")
    f.write("ENDSEC;\nEND-ISO-10303-21;\n")
