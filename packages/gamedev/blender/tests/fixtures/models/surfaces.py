import sys

from wasd_model import *
from wasd_model.materials import KINDS

# A box of every kind of material(), or, with arguments, one box of the kind that the first names, worn as the second
# says and clean: sys.argv is this script, '--', and the arguments of the spec.
asked = sys.argv[2:]
options(atlas=256, ao=0)
if asked:
    box('Box', (0.5, 0.5, 0.5), at=(0, 0, 0.25), mat=material(asked[0], wear=float(asked[1]), dirt=0))
else:
    for i, kind in enumerate(KINDS):
        box(kind, (0.1, 0.1, 0.1), at=(0.15 * (i % 5), 0.15 * (i // 5), 0.05), mat=material(kind))
