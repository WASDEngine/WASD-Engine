"""Build one MakeHuman in run_script's private Blender process."""

import json
from pathlib import Path
import sys

import wasd_addons


def main(path, options):
    wasd_addons.enable("mpfb")
    import wasd_mpfb

    result = wasd_mpfb.create(path, **json.loads(options))
    with Path(path).with_name("report.json").open("x", encoding="utf-8") as report:
        json.dump(result, report)


if __name__ == "__main__":
    main(*sys.argv[2:])
