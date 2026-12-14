"""The relay runner, with a fake worker; no models."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SHIFTS = Path(__file__).resolve().parents[1] / 'bin' / 'shifts'

# Behaviour is chosen by marker files the test writes into the folder.
WORKER = r'''
import json, pathlib, sys, time
prompt = sys.argv[-1]
here = pathlib.Path('.')
if 'Write tasks.json' in prompt:
    here.joinpath('tasks.json').write_text(json.dumps([{"id": "T1", "title": "a", "do": "d", "done_when": "w"}]))
    sys.exit(0)
task = prompt.split('Your task ')[1].split(':')[0]
with open('calls.log', 'a') as log:
    log.write(task + (' retry' if 'did not pass' in prompt else '') + '\n')
calls = here.joinpath('calls.log').read_text().count(task)
if here.joinpath('slow').exists() and calls == 1:
    time.sleep(30)
if here.joinpath('drop-tasks').exists():
    here.joinpath('tasks.json').write_text('[]')
if not (here.joinpath('forget').exists() and calls == 1):
    here.joinpath('HANDOFF.md').write_text(f'## Done\n{task} {calls}\n')
if here.joinpath('break-' + task).exists() and calls == 1:
    here.joinpath('broken').write_text('x')
else:
    here.joinpath('broken').unlink(missing_ok=True)
'''


class ShiftsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='shifts ')
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        (self.dir / 'worker.py').write_text(WORKER)
        (self.dir / 'BRIEF.md').write_text('brief')
        (self.dir / 'tasks.json').write_text(json.dumps(
            [{"id": i, "title": i, "do": "d", "done_when": "w"} for i in ('T1', 'T2')]))

    def go(self, mode='run', *extra):
        worker = f'"{sys.executable}" worker.py'
        return subprocess.run([sys.executable, str(SHIFTS), mode, str(self.dir), '--worker', worker,
                               '--check', 'test ! -e broken || { echo it is broken; exit 1; }', *extra],
                              capture_output=True, text=True, timeout=60)

    def calls(self):
        return (self.dir / 'calls.log').read_text().split('\n')[:-1]

    def test_one_shift_per_task_then_all_pass(self):
        result = self.go()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.calls(), ['T1', 'T2'])
        self.assertIn('T2 T2', (self.dir / 'SHIFTS.md').read_text())

    def test_failed_check_goes_to_a_new_shift_with_findings(self):
        (self.dir / 'break-T1').touch()
        self.assertEqual(self.go().returncode, 0)
        self.assertEqual(self.calls(), ['T1', 'T1 retry', 'T2'])

    def test_a_shift_that_leaves_no_handoff_does_not_pass(self):
        (self.dir / 'forget').touch()
        self.assertEqual(self.go().returncode, 0)
        self.assertEqual(self.calls()[:2], ['T1', 'T1 retry'])

    def test_stops_and_resumes_at_the_failed_task(self):
        (self.dir / 'break-T2').touch()
        self.assertEqual(self.go('run', '--tries', '1').returncode, 1)
        self.assertEqual(self.go().returncode, 0)
        self.assertEqual(self.calls(), ['T1', 'T2', 'T2'])

    def test_a_worker_cannot_drop_tasks(self):
        (self.dir / 'drop-tasks').touch()
        self.assertEqual(self.go().returncode, 0)
        self.assertEqual(self.calls(), ['T1', 'T2'])

    def test_a_slow_shift_is_stopped_and_replaced(self):
        (self.dir / 'slow').touch()
        self.assertEqual(self.go('run', '--minutes', '0.03').returncode, 0)
        self.assertEqual(self.calls()[:2], ['T1', 'T1 retry'])

    def test_plan_writes_tasks(self):
        (self.dir / 'tasks.json').unlink()
        result = self.go('plan')
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn('T1', result.stdout)


if __name__ == '__main__':
    unittest.main()
