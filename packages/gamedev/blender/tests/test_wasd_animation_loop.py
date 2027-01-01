"""``py/wasd_animation_loop.py`` in the Blender runtime: which clip a loop shows and how much of it, its frames and how
long they last, that they follow a model that moves far, the bones that stand for a file without a mesh, the fewer
frames of a slow computer, and a file that has nothing to play. ``fixtures/loops.py`` renders them all at once. It runs
only where the runtime is, in ``runtime/<platform>-<arch>/`` beside this folder or at the path in
``WASD_BLENDER_PYTHON``, and is skipped elsewhere:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from test_wasd_build_model import LIBRARY, PYTHON  # noqa: E402


def middle(box):
    """The middle of a frame's box, from the left and from above."""
    return (box[0] + box[2]) / 2, (box[1] + box[3]) / 2


@unittest.skipUnless(PYTHON, 'the Blender runtime is not here')
class AnimationLoopTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.mkdtemp(prefix='wasd_animation_loop_test_')
        cls.addClassCleanup(shutil.rmtree, folder, True)
        done = subprocess.run([PYTHON, '-I', '-B', os.path.join(HERE, 'fixtures', 'loops.py'), folder,
                               os.path.join(LIBRARY, 'wasd_animation_loop.py')],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=300)
        if done.returncode:
            raise AssertionError(done.stdout.decode('utf-8', 'replace')[-3000:])
        with open(os.path.join(folder, 'loops.json'), encoding='utf-8') as file:
            cls.loops = json.load(file)

    def heights(self, name):
        """How high the middle of what each frame of a loop shows is, from the frame's lower edge."""
        return [1 - middle(box)[1] for box in self.loops[name]['frames']]

    def test_it_shows_the_clip_that_moves_the_most_from_its_start_to_its_end(self):
        loop = self.loops['liveliest']
        self.assertAlmostEqual(loop['seconds'], 1, places=3)
        # 20 frames a second, and one more for the end, which looks like the start.
        self.assertEqual(len(loop['frames']), 21)
        self.assertEqual(loop['frames'][0], loop['frames'][-1])
        heights = self.heights('liveliest')
        self.assertEqual(max(heights), heights[10])
        self.assertGreater(heights[10] - heights[0], 0.4)

    def test_the_frames_show_all_of_the_movement_and_nothing_that_a_game_never_shows(self):
        boxes = self.loops['liveliest']['frames']
        around = [min(box[0] for box in boxes), min(box[1] for box in boxes), max(box[2] for box in boxes), max(box[3] for box in boxes)]
        # Framed closely, and without the floor for collisions, which is seven times as wide as the jump is high.
        self.assertGreater(around[3] - around[1], 0.8)
        self.assertLess(around[2] - around[0], 0.5)
        self.assertTrue(all(0 < side < 1 for side in around), around)

    def test_only_the_clips_that_were_made_here_count(self):
        loop = self.loops['made here']
        self.assertAlmostEqual(loop['seconds'], 2, places=3)
        self.assertEqual(len(loop['frames']), 5)

    def test_the_last_frame_shows_where_a_clip_ends_that_does_not_repeat(self):
        heights = self.heights('one way')
        self.assertEqual(heights, sorted(heights))
        self.assertGreater(heights[-1] - heights[0], 0.4)

    def test_of_a_long_clip_it_shows_the_three_seconds_in_which_the_most_moves(self):
        self.assertEqual(self.loops['long']['seconds'], 3)
        heights = self.heights('long')
        # What takes two of them is in the middle.
        self.assertEqual(heights, heights[::-1])
        self.assertEqual(heights[:2], [min(heights)] * 2)
        self.assertGreater(heights[6] - heights[0], 0.4)

    def test_the_frames_follow_a_model_that_moves_far(self):
        # It gains speed and loses it again, and stays large and in the middle all the same.
        for box in self.loops['far']['frames']:
            self.assertGreater(box[3] - box[1], 0.8)
            self.assertLess(max(abs(side - 0.5) for side in middle(box)), 0.02)

    def test_a_file_without_a_mesh_shows_its_bones(self):
        straight, _bending, bent, *_back = self.loops['bones']['frames']
        self.assertGreater(straight[3] - straight[1], 0.7)
        self.assertGreater(bent[1] - straight[1], 0.1)

    def test_a_slow_computer_renders_six_frames_from_the_start_to_the_end(self):
        heights = self.heights('slow')
        self.assertEqual(len(heights), 6)
        self.assertAlmostEqual(heights[-1], self.heights('one way')[-1], delta=0.02)
        self.assertAlmostEqual(self.loops['slow']['seconds'], 1, places=3)

    def test_a_file_that_plays_nothing_fails_and_leaves_no_files(self):
        self.assertEqual(self.loops['still'], {'error': 'ValueError: the file holds no animation', 'files': [False, False]})


if __name__ == '__main__':
    unittest.main()
