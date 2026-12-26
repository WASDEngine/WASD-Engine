"""How ``py/wasd_blender_worker.py`` ends its process: a script run with the script's exit code, a worker with code 0
after its ``shutdown`` reply, and both, where Python has Windows' ``_winapi``, by terminating their own process, which
leaves out Blender's cleanup. It runs the worker file against stand-ins for Blender's modules, and on other systems
once more with a stand-in for ``_winapi``, so any Python 3 runs it:
``python3 -B -m unittest discover --start-directory packages/gamedev/blender/tests --pattern 'test_*.py'``."""

import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest

WORKER = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'py', 'wasd_blender_worker.py'))

# Runs the worker file, whose path is the first argument, as the main program. The second argument is the file that gets
# the replies on descriptor 3, or empty; the third is 1 for a stand-in of _winapi, which ends the process as Windows does.
LAUNCHER = textwrap.dedent('''
    import os
    import runpy
    import sys
    import types
    from unittest.mock import MagicMock

    worker, replies, windows = sys.argv[1:4]
    bpy = MagicMock()
    bpy.app.version = (5, 3, 1)
    bpy.context.preferences.edit.undo_steps = 32
    sys.modules['bpy'] = bpy
    for name in ('addon_utils', 'bmesh', 'idprop', 'mathutils'):
        sys.modules[name] = MagicMock()
    if windows == '1':
        def terminate(process, code):
            os.write(1, f'terminated {process} with {code}\\n'.encode())
            os._exit(code)

        winapi = types.ModuleType('_winapi')
        winapi.GetCurrentProcess = lambda: 'itself'
        winapi.TerminateProcess = terminate
        sys.modules['_winapi'] = winapi
    if replies:
        os.dup2(os.open(replies, os.O_WRONLY | os.O_CREAT | os.O_TRUNC), 3)
    sys.argv = [worker, *sys.argv[4:]]
    runpy.run_path(worker, run_name='__main__')
''')

# A module that a script run or a worker imports only on Windows, so there the real one stands in for the stand-in.
STAND_INS = (False,) if os.name == 'nt' else (False, True)


class Exits(unittest.TestCase):
    def launch(self, windows, replies='', script='', requests='', args=()):
        """The finished process of the worker file, in script mode when ``script`` names a file."""
        environment = {name: value for name, value in os.environ.items() if not name.startswith('WASD_')}
        if script:
            environment['WASD_BLENDER_SCRIPT'] = script
        return subprocess.run(
            [sys.executable, '-I', '-B', '-u', '-c', LAUNCHER, WORKER, replies, '1' if windows else '0', *args],
            input=requests, capture_output=True, text=True, env=environment, timeout=60, check=False,
        )

    def run_script(self, windows, text, args=()):
        with tempfile.TemporaryDirectory() as folder:
            script = os.path.join(folder, 'model.py')
            with open(script, 'w', encoding='utf-8') as file:
                file.write(textwrap.dedent(text))
            return self.launch(windows, script=script, args=args)

    def assert_ended(self, result, windows, code, printed):
        self.assertEqual(result.returncode, code, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [*printed, *([f'terminated itself with {code}'] if windows else [])])

    def test_a_script_run_ends_with_the_code_of_its_script(self):
        cases = (
            ('import sys\nprint("made", sys.argv[2])', 0),
            ('import sys\nprint("made", sys.argv[2])\nsys.exit(7)', 7),
            ('import sys\nprint("made", sys.argv[2])\nraise ValueError("no such part")', 1),
        )
        for windows in STAND_INS:
            for text, code in cases:
                with self.subTest(windows=windows, code=code):
                    result = self.run_script(windows, text, args=('--', 'gate'))
                    self.assert_ended(result, windows, code, ['made gate'])
                    self.assertEqual('ValueError: no such part' in result.stderr, code == 1)

    def test_a_worker_ends_with_code_0_once_it_replied_to_shutdown(self):
        for windows in STAND_INS:
            with self.subTest(windows=windows), tempfile.TemporaryDirectory() as folder:
                replies = os.path.join(folder, 'replies.jsonl')
                result = self.launch(windows, replies=replies, requests='{"id": 1, "method": "shutdown", "params": {}}\n')
                self.assert_ended(result, windows, 0, [])
                with open(replies, encoding='utf-8') as file:
                    ready, reply = [json.loads(line) for line in file]
                self.assertEqual((ready['ready'], ready['version']), (True, '5.3.1'))
                self.assertEqual((reply['id'], reply['ok']), (1, True))

    def test_a_worker_ends_with_code_0_once_its_input_closed(self):
        for windows in STAND_INS:
            with self.subTest(windows=windows), tempfile.TemporaryDirectory() as folder:
                self.assert_ended(self.launch(windows, replies=os.path.join(folder, 'replies.jsonl')), windows, 0, [])


if __name__ == '__main__':
    unittest.main()
