"""How ``py/wasd_blender_worker.py`` ends its process: a script run with the script's exit code, a worker with code 0
after its ``shutdown`` reply, and both, where Python has Windows' ``_winapi``, by terminating their own process, which
leaves out Blender's cleanup; and how it starts the export watch and tells it of each end. It runs the worker file
against stand-ins for Blender's modules, and on other systems once more with a stand-in for ``_winapi``, so any Python 3
runs it:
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

# A stand-in for the export watch, which notes its calls, and of each end in a worker how many lines the server got
# before it, and through whose function an operator goes, as through the real one's.
WATCH = textwrap.dedent('''
    import builtins

    class Watch:
        def __init__(self, options):
            self.options = options
            builtins.operator = self.operator

        def note(self, text):
            with open(self.options['log'], 'a', encoding='utf-8') as file:
                file.write(text + '\\n')

        def operator(self):
            raise RuntimeError('the operator failed')

        def install(self):
            self.note('install')

        def begin(self):
            self.note('begin')

        def finish(self):
            before = ''
            if self.options['replies']:
                with open(self.options['replies'], encoding='utf-8') as file:
                    before = f' after {len(file.readlines())}'
            self.note('finish' + before)
''')


class Exits(unittest.TestCase):
    def launch(self, windows, replies='', script='', requests='', args=(), watch=''):
        """The finished process of the worker file, in script mode when ``script`` names a file, with the options of an
        export watch in ``watch``."""
        environment = {name: value for name, value in os.environ.items() if not name.startswith('WASD_')}
        if script:
            environment['WASD_BLENDER_SCRIPT'] = script
        if watch:
            environment['WASD_EXPORT_WATCH'] = watch
        return subprocess.run(
            [sys.executable, '-I', '-B', '-u', '-c', LAUNCHER, WORKER, replies, '1' if windows else '0', *args],
            input=requests, capture_output=True, text=True, env=environment, timeout=60, check=False,
        )

    def run_script(self, windows, text, args=(), watch=''):
        with tempfile.TemporaryDirectory() as folder:
            script = os.path.join(folder, 'model.py')
            with open(script, 'w', encoding='utf-8') as file:
                file.write(textwrap.dedent(text))
            return self.launch(windows, script=script, args=args, watch=watch)

    def watched(self, folder, replies=''):
        """The options of a stand-in for the export watch in ``folder``, and what it notes once it was called."""
        script, log = os.path.join(folder, 'wasd_export_watch.py'), os.path.join(folder, 'log')
        with open(script, 'w', encoding='utf-8') as file:
            file.write(WATCH)

        def noted():
            with open(log, encoding='utf-8') as file:
                return file.read().splitlines()
        return json.dumps({'script': script, 'log': log, 'replies': replies}), noted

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

    def test_a_script_run_starts_the_export_watch_and_ends_with_it_however_the_script_ends(self):
        for text, code in (('', 0), ('raise SystemExit(7)', 7), ('operator()', 1)):
            with self.subTest(code=code), tempfile.TemporaryDirectory() as folder:
                watch, noted = self.watched(folder)
                result = self.run_script(False, f'import os\nprint("WASD_EXPORT_WATCH" in os.environ)\n{text}', watch=watch)
                self.assert_ended(result, False, code, ['False'])
                self.assertEqual(noted(), ['install', 'finish'])
                # A failure inside an operator shows the script's line and no frame of the watch.
                self.assertEqual('RuntimeError: the operator failed' in result.stderr, code == 1)
                self.assertNotIn('wasd_export_watch', result.stderr)

    def test_a_worker_tells_the_export_watch_when_each_request_begins_and_of_its_end_before_it_replies(self):
        with tempfile.TemporaryDirectory() as folder:
            replies = os.path.join(folder, 'replies.jsonl')
            watch, noted = self.watched(folder, replies)
            # A request that fails may have exported something before; an unknown one ran nothing.
            requests = ''.join(json.dumps({'id': k, 'method': method}) + '\n' for k, method in enumerate(('open_blend', 'none', 'shutdown')))
            self.assert_ended(self.launch(False, replies=replies, requests=requests, watch=watch), False, 0, [])
            with open(replies, encoding='utf-8') as file:
                self.assertEqual([json.loads(line).get('ok') for line in file], [None, False, False, True])
            self.assertEqual(noted(), ['install', 'begin', 'finish after 1', 'begin', 'finish after 3'])

    def test_everything_else_works_when_the_export_watch_cannot_start(self):
        for watch in ('{', '{}', json.dumps({'script': os.path.join(tempfile.gettempdir(), 'no-such-watch.py')})):
            with self.subTest(watch=watch):
                self.assert_ended(self.run_script(False, 'print("made")', watch=watch), False, 0, ['made'])


if __name__ == '__main__':
    unittest.main()
