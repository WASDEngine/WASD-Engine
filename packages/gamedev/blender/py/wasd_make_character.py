"""Build one character from its sheets, or look at its first sheet alone, in run_script's private Blender process.

The argument after ``--`` is the path of a spec JSON: ``mode`` is ``check`` or ``build``, ``library`` the folder that
holds the wasd_character package, and the rest is what ``wasd_character.build`` takes. The files go into the spec's
folder, ``report.json`` last: the report of the build, or only ``problems``, with the reason for each sheet that has to
be drawn again."""

import json
import os
import sys


def main(path):
    with open(path, encoding='utf-8') as f:
        spec = json.load(f)
    sys.path.insert(0, spec['library'])
    from wasd_character.build import build, check, write_json
    from wasd_character.drawings import DrawingProblems
    folder = os.path.dirname(os.path.abspath(path))
    try:
        report = check(spec) if spec['mode'] == 'check' else build(spec, folder)
    except DrawingProblems as found:
        report = {'problems': found.reasons}
    write_json(os.path.join(folder, 'report.json'), report)


if __name__ == '__main__':
    main(*sys.argv[2:])
