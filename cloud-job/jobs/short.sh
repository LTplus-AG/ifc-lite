#!/bin/bash
# The result of m8x in under 1,900 characters: name, exit code, test counts. A name with "without-" must not be 0.
cd ~/job || exit 1
{ grep -aE '^(HEAD|STOP|COMMAND|SETUP .* rc=[1-9])' clean.txt | cut -c1-90 | awk '!s[$0]++'
  grep -a '^RESULT' cmd.txt | awk '/fell:/{n++; if(n>1) next} !/fell:/{n=0} {print}' \
    | sed -E 's/^RESULT +//; s/ exit=/ /; s/ \(must not be 0\)//; s/Test Files [^T]*Tests/T/; s/ \([0-9]+\)//g; s/test result: ([a-zA-Z]+)\. ([0-9]+) passed; ([0-9]+) failed; ([0-9]+) ignored[^;]*;[^;]*;[^;]*;?( finished in [0-9.]+s)?/\2p\3f\4i/g; s/ passed/p/g; s/ failed/f/g; s/ skipped/s/g; s/merged-step, //; s/c6_data_model_synthetic/c6/; s/fell: +(FAIL|×) +/fell: /; s/. (tests|pass|fail|skipped) ([0-9]+)/ \1 \2/g' | cut -c1-125
} | head -c 1900
