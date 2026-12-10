#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Count physical TypeScript lines in the tracked viewer source at a Git revision."""

import argparse
import json
import subprocess
import tarfile
from pathlib import PurePosixPath


def is_application_source(path):
    return (
        path.suffix in {".ts", ".tsx"}
        and not path.name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx"))
        and not {"test", "tests", "__tests__", "__mocks__", "e2e"}.intersection(path.parts)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", nargs="?", default="HEAD")
    args = parser.parse_args()
    revision = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", f"{args.revision}^{{commit}}"],
        text=True,
    ).strip()

    files = 0
    lines = 0
    with subprocess.Popen(
        ["git", "archive", revision, "apps/viewer/src"], stdout=subprocess.PIPE
    ) as archive:
        with tarfile.open(fileobj=archive.stdout, mode="r|") as tree:
            for entry in tree:
                if entry.isfile() and is_application_source(PurePosixPath(entry.name)):
                    with tree.extractfile(entry) as source:
                        contents = source.read()
                    files += 1
                    lines += contents.count(b"\n") + bool(contents and not contents.endswith(b"\n"))
        if archive.wait():
            raise SystemExit("git archive failed")

    print(json.dumps({"commit": revision, "files": files, "lines": lines}))


if __name__ == "__main__":
    main()
