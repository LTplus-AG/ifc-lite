# Totals of one branch from the lines of l5-red.sh
/^RC [0-9]+ [^ ]+\.test\.(tsx?|mjs) .*tests [0-9]+ pass/ { f=$3; sub(/.*\//,"",f); for(i=4;i<NF;i++){ if($i=="tests") t=$(i+1); if($i=="fail") b=$(i+1) } F++; T+=t; B+=b; if($2==0) g=g " " f; else r++; next }
/^RC [0-9]+ packages\/|^RC [0-9]+ apps\/viewer-embed/ { P=P " | " $3 " exit " $2 ":"; for(i=4;i<=NF;i++) P=P " " $i; next }
/^RC   red / { f=$4; sub(/:$/,"",f); n=$0; sub(/^RC   red [^ ]+ /,"",n); if (n ~ /^src\/[^ ]*\.test\.tsx?$/) l=l " " f; next }
/^RC (MISSING|FILES|COPY)/ { x=x " !! " $0 }
END { printf "RC SUM files %d, red %d; tests %d, red %d; not loadable on main:%s; green:%s%s%s\n", F, r, T, B, (l=="" ? " none" : l), (g=="" ? " none" : g), P, x }
