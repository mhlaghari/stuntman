"""Host compatibility checks; no live models, credentials, or APIs required."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]


def run(*args, cwd=None, env=None, input=None):
    return subprocess.run([str(a) for a in args], cwd=cwd, env=env, input=input,
                          text=True, capture_output=True, timeout=20)


class CompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='stuntman tests ')
        self.addCleanup(self.temp.cleanup)
        self.isol = tempfile.TemporaryDirectory(prefix='stuntman isol ')
        self.addCleanup(self.isol.cleanup)
        self.project = Path(self.temp.name)
        self.env = os.environ.copy()
        self.env.pop('STUNTMAN_HOST', None)
        # Isolate roster discovery: shadow every worker CLI with a failing
        # fake (no live `models` calls) and point Codex at an empty cache dir.
        fakebin = Path(self.isol.name) / 'fakebin'
        fakebin.mkdir(parents=True, exist_ok=True)
        for name in ('claude', 'opencode', 'codex', 'agy', 'muse'):
            fake = fakebin / name
            fake.write_text('#!/bin/sh\nexit 1\n')
            fake.chmod(0o755)
        codex_home = Path(self.isol.name) / 'codex-home'
        codex_home.mkdir(parents=True, exist_ok=True)
        self.env['PATH'] = str(fakebin) + os.pathsep + self.env.get('PATH', '')
        self.env['CODEX_HOME'] = str(codex_home)

    def scaffold(self, *args):
        result = run(ROOT / 'bin/scaffold', *args, self.project, env=self.env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def test_legacy_installer_replaces_helper_links_without_changing_targets(self):
        home = self.project / 'home'
        helper_dir = home / '.local/bin'
        helper_dir.mkdir(parents=True)
        target = self.project / 'old-checkout-stunt'
        target.write_text('existing source must survive\n')
        (helper_dir / 'stunt').symlink_to(target)
        result = run(ROOT / 'install.sh', '--claude', env=self.env | {'HOME': str(home)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(target.read_text(), 'existing source must survive\n')
        self.assertFalse((helper_dir / 'stunt').is_symlink())
        self.assertEqual((helper_dir / 'stunt').read_bytes(), (ROOT / 'bin/stunt').read_bytes())
        self.assertEqual((helper_dir / 'stuntman_roster.py').read_bytes(),
                         (ROOT / 'bin/stuntman_roster.py').read_bytes())
        self.assertTrue((helper_dir / 'stuntman_floor.py').is_file())
        self.assertTrue((home / '.claude/skills/floor/board/assets/vexel-laghari.webp').is_file())

    def test_default_remains_claude(self):
        self.scaffold()
        self.assertTrue((self.project / 'CLAUDE.md').is_file())
        self.assertFalse((self.project / 'AGENTS.md').exists())

    def test_codex_scaffold_preserves_existing_contract_and_docs(self):
        (self.project / 'AGENTS.md').write_text('User rules\n')
        (self.project / 'HANDOFF.md').write_text('Existing work\n')
        self.scaffold('--host', 'codex')
        first = {p.name: p.read_bytes() for p in self.project.iterdir()}
        self.scaffold('--host', 'codex')
        self.assertEqual(first, {p.name: p.read_bytes() for p in self.project.iterdir()})
        self.assertTrue((self.project / 'AGENTS.md').read_text().startswith('User rules\n'))
        self.assertEqual((self.project / 'HANDOFF.md').read_text(), 'Existing work\n')
        self.assertFalse((self.project / 'CLAUDE.md').exists())

    def test_both_hosts_can_share_the_same_memory(self):
        self.scaffold('--host', 'both')
        for name in ('AGENTS.md', 'CLAUDE.md'):
            self.assertIn('HANDOFF.md', (self.project / name).read_text())
        self.assertEqual(len(list(self.project.glob('HANDOFF.md'))), 1)

    def test_invalid_host_writes_nothing(self):
        for helper in ('scaffold', 'wiki'):
            result = run(ROOT / 'bin' / helper, '--host', 'bogus', self.project)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(list(self.project.iterdir()), [])

    def test_explicit_host_overrides_environment(self):
        self.env['STUNTMAN_HOST'] = 'claude'
        self.scaffold('--host', 'codex')
        self.assertTrue((self.project / 'AGENTS.md').exists())
        self.assertFalse((self.project / 'CLAUDE.md').exists())

    def test_legacy_marker_is_not_duplicated(self):
        original = '<!-- stuntman:handoff:start -->\nExisting contract\n'
        (self.project / 'AGENTS.md').write_text(original)
        self.scaffold('--host', 'codex')
        text = (self.project / 'AGENTS.md').read_text()
        self.assertTrue(text.startswith(original))
        self.assertEqual(text.count('<!-- stuntman:handoff:start -->'), 1)
        self.assertEqual(text.count('<!-- stuntman:agents:start -->'), 1)
        self.assertEqual(text.count('<!-- stuntman:agents:end -->'), 1)

    def test_reply_style_block_is_written_once_per_contract(self):
        self.scaffold('--host', 'both')
        self.scaffold('--host', 'both')
        for name in ('AGENTS.md', 'CLAUDE.md'):
            text = (self.project / name).read_text()
            self.assertEqual(text.count('<!-- stuntman:style:start -->'), 1)
            self.assertEqual(text.count('<!-- stuntman:style:end -->'), 1)

    def test_already_scaffolded_project_gains_reply_style(self):
        original = ('<!-- stuntman:scaffold:start -->\nExisting contract\n'
                    '<!-- stuntman:scaffold:end -->\n')
        (self.project / 'CLAUDE.md').write_text(original)
        self.scaffold()
        text = (self.project / 'CLAUDE.md').read_text()
        self.assertTrue(text.startswith(original))
        self.assertIn('## How to reply', text)

    def test_edited_reply_style_block_is_preserved(self):
        emptied = '<!-- stuntman:style:start -->\n<!-- stuntman:style:end -->\n'
        (self.project / 'CLAUDE.md').write_text(emptied)
        self.scaffold()
        text = (self.project / 'CLAUDE.md').read_text()
        self.assertTrue(text.startswith(emptied))
        self.assertNotIn('## How to reply', text)

    def test_new_stubs_carry_commands_boundaries_and_verification(self):
        self.scaffold()
        spec = (self.project / 'SPEC.md').read_text()
        for heading in ('## Commands', '## Boundaries', '## Success criteria'):
            self.assertIn(heading, spec)
        for tier in ('**Always:**', '**Ask first:**', '**Never:**'):
            self.assertIn(tier, spec)
        self.assertIn('## Verified', (self.project / 'HANDOFF.md').read_text())

    def test_wiki_supports_both_hosts_and_is_idempotent(self):
        for host, names in [('codex', ['AGENTS.md']), ('claude', ['CLAUDE.md']),
                            ('both', ['AGENTS.md', 'CLAUDE.md'])]:
            with self.subTest(host=host):
                args = (ROOT / 'bin/wiki', '--host', host, self.project, host + '-vault')
                result = run(*args)
                self.assertEqual(result.returncode, 0, result.stderr)
                vault = self.project / (host + '-vault')
                for name in names:
                    self.assertTrue((vault / name).is_file())
                if host != 'both':
                    other = 'CLAUDE.md' if host == 'codex' else 'AGENTS.md'
                    self.assertFalse((vault / other).exists())
                (vault / 'wiki/hot.md').write_text('Keep my notes\n')
                self.assertEqual(run(*args).returncode, 0)
                self.assertEqual((vault / 'wiki/hot.md').read_text(), 'Keep my notes\n')

    def quota(self):
        result = run(ROOT / 'bin/codex-window', '--sessions-dir', self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def write_snapshot(self, name='rollout-one.jsonl', primary=None, secondary=None, age=0):
        event = {'type': 'event_msg', 'timestamp': datetime.fromtimestamp(time.time() - age, timezone.utc).isoformat(),
                 'payload': {'type': 'token_count', 'rate_limits': {'primary': primary, 'secondary': secondary}}}
        (self.project / name).write_text(json.dumps(event) + '\n')

    def test_quota_without_snapshot_is_unknown(self):
        result = self.quota()
        self.assertFalse(result['available'])
        self.assertFalse(result['live'])

    def test_quota_handles_empty_new_session_and_truncated_events(self):
        self.write_snapshot(primary={'used_percent': 75, 'resets_at': int(time.time()) + 600, 'window_minutes': 300})
        with (self.project / 'rollout-one.jsonl').open('a') as stream:
            stream.write('{"rate_limits":\n')
        new = self.project / 'rollout-new.jsonl'
        new.write_text('{"type":"session_meta"}\n')
        os.utime(new, (time.time() + 5, time.time() + 5))
        result = self.quota()
        self.assertTrue(result['available'])
        self.assertEqual(result['windows'][0]['used_percent'], 75)
        self.assertFalse(result['blocked'])

    def test_weekly_cap_remains_binding_after_short_reset(self):
        self.write_snapshot(primary={'used_percent': 100, 'resets_at': int(time.time()) - 60},
                            secondary={'used_percent': 100, 'resets_at': int(time.time()) + 86400, 'window_minutes': 10080})
        result = self.quota()
        self.assertTrue(result['blocked'])
        self.assertTrue(result['windows'][0]['expired'])
        self.assertEqual(result['windows'][0]['used_percent'], 100)  # not fabricated zero use
        self.assertFalse(result['windows'][1]['expired'])

    def test_stale_snapshot_is_explicit(self):
        self.write_snapshot(primary={'used_percent': 10, 'resets_at': int(time.time()) + 600}, age=7200)
        self.assertTrue(self.quota()['stale'])

    def test_missing_primary_and_unknown_reset_are_supported(self):
        self.write_snapshot(secondary={'used_percent': 100})
        result = self.quota()
        self.assertTrue(result['blocked'])
        self.assertIsNone(result['windows'][0]['resets_at'])

    def usages_tools(self, home):
        # A copy beside fake `window` and real `codex-window`, so no live probe
        # runs and Codex is read from this test's HOME.
        tools = self.project / 'tools'
        tools.mkdir()
        for name in ('usages', 'codex-window'):
            (tools / name).write_bytes((ROOT / f'bin/{name}').read_bytes())
            (tools / name).chmod(0o755)
        (tools / 'window').write_text('#!/bin/sh\necho "{}"\n')
        (tools / 'window').chmod(0o755)
        env = self.env | {'HOME': str(home)}
        env.pop('CODEX_HOME', None)
        return tools, env

    def test_usages_reports_codex_plan_without_weekly_window(self):
        home = self.project / 'home'
        sessions = home / '.codex/sessions/2026/10/08'
        sessions.mkdir(parents=True)
        snapshot = {'timestamp': datetime.now(timezone.utc).isoformat(),
                    'type': 'event_msg',
                    'payload': {'type': 'token_count',
                                'rate_limits': {'plan_type': 'prolite', 'secondary': None,
                                                'primary': {'used_percent': 12.0,
                                                            'resets_at': int(time.time()) + 3600}}}}
        (sessions / 'rollout-test.jsonl').write_text(json.dumps(snapshot) + '\n')
        tools, env = self.usages_tools(home)
        board = run(tools / 'usages', env=env)
        self.assertNotIn('Traceback', board.stdout + board.stderr)
        self.assertIn('wk n/a', board.stdout)
        self.assertIn('muse      n/a', board.stdout)
        line = run(tools / 'usages', '--statusline', env=env)
        self.assertEqual(line.stdout.strip(), 'CX 12%/5h')

    def test_usages_shows_unknown_after_a_reset(self):
        home = self.project / 'home'
        sessions = home / '.codex/sessions/2026/10/08'
        sessions.mkdir(parents=True)
        snapshot = {'timestamp': datetime.now(timezone.utc).isoformat(),
                    'type': 'event_msg',
                    'payload': {'type': 'token_count',
                                'rate_limits': {'plan_type': 'prolite', 'secondary': None,
                                                'primary': {'used_percent': 80.0,
                                                            'resets_at': int(time.time()) - 60}}}}
        (sessions / 'rollout-test.jsonl').write_text(json.dumps(snapshot) + '\n')
        tools, env = self.usages_tools(home)
        board = run(tools / 'usages', env=env)
        self.assertIn('usage unknown', board.stdout)
        self.assertNotIn('~0%', board.stdout)
        line = run(tools / 'usages', '--statusline', env=env)
        self.assertEqual(line.stdout.strip(), 'CX ?/5h')

    def test_usages_finds_snapshot_in_an_older_file(self):
        home = self.project / 'home'
        sessions = home / '.codex/sessions/2026/10/08'
        sessions.mkdir(parents=True)
        newer = sessions / 'rollout-newer.jsonl'
        older = sessions / 'rollout-older.jsonl'
        newer.write_text(json.dumps({'type': 'session_meta'}) + '\n')
        snapshot = {'timestamp': datetime.now(timezone.utc).isoformat(),
                    'type': 'event_msg',
                    'payload': {'type': 'token_count',
                                'rate_limits': {'plan_type': 'prolite', 'secondary': None,
                                                'primary': {'used_percent': 33.0,
                                                            'resets_at': int(time.time()) + 3600}}}}
        older.write_text(json.dumps(snapshot) + '\n')
        base = time.time()
        os.utime(older, (base - 100, base - 100))
        os.utime(newer, (base, base))
        tools, env = self.usages_tools(home)
        line = run(tools / 'usages', '--statusline', env=env)
        self.assertEqual(line.stdout.strip(), 'CX 33%/5h')

    def test_codex_installer_uses_plugin_cli_and_propagates_failure(self):
        fakebin = self.project / 'bin'
        fakebin.mkdir()
        fake = fakebin / 'codex'
        log = self.project / 'calls.jsonl'
        fake.write_text('#!/usr/bin/env python3\nimport json,os,sys\n'
                        'with open(os.environ["STUNTMAN_TEST_LOG"],"a") as f: f.write(json.dumps(sys.argv[1:])+"\\n")\n'
                        'if sys.argv[1:3] == ["plugin","add"]: sys.exit(int(os.environ.get("STUNTMAN_TEST_FAIL", "0")))\n')
        fake.chmod(0o755)
        env = self.env | {'PATH': str(fakebin) + os.pathsep + self.env['PATH'], 'STUNTMAN_TEST_LOG': str(log)}
        result = run(ROOT / 'install.sh', '--codex', env=env, cwd=self.project)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual(calls, [['plugin', '--help'], ['plugin', 'marketplace', 'add', str(ROOT)],
                                 ['plugin', 'add', 'stuntman@stuntman']])
        result = run(ROOT / 'install.sh', '--codex', env=env | {'STUNTMAN_TEST_FAIL': '3'})
        self.assertEqual(result.returncode, 3)
        self.assertNotIn('Stuntman installed', result.stdout)

    def test_stop_hook_handles_codex_input_and_space_in_plugin_path(self):
        # A disposable Git repository exercises real status output, never the user's repository.
        for args in [('init', '-q'), ('config', 'user.name', 'Stuntman Test'),
                     ('config', 'user.email', 'test@example.invalid')]:
            self.assertEqual(run('git', *args, cwd=self.project).returncode, 0)
        (self.project / 'HANDOFF.md').write_text('Initial handoff\n')
        (self.project / 'AGENTS.md').write_text('Project rules\n')
        self.assertEqual(run('git', 'add', '.', cwd=self.project).returncode, 0)
        self.assertEqual(run('git', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
                             'commit', '-qm', 'Fixture baseline', cwd=self.project).returncode, 0)
        (self.project / 'code.py').write_text('print(1)\n')
        config = json.loads((ROOT / 'hooks/hooks.json').read_text())
        command = config['hooks']['Stop'][0]['hooks'][0]['command']
        plugin_path = self.project / 'plugin bundle with spaces'
        plugin_path.symlink_to(ROOT, target_is_directory=True)
        env = self.env | {'CLAUDE_PLUGIN_ROOT': str(plugin_path), 'PLUGIN_DATA': str(self.project / 'data'),
                          'STUNTMAN_VAULT': str(self.project / 'absent-vault')}
        payload = {'cwd': str(self.project), 'hook_event_name': 'Stop', 'turn_id': 'test', 'stop_hook_active': False}
        result = run('bash', '-c', command, env=env, input=json.dumps(payload))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['decision'], 'block')
        payload['stop_hook_active'] = True
        self.assertEqual(run('bash', '-c', command, env=env, input=json.dumps(payload)).stdout, '')
        payload['stop_hook_active'] = False
        (self.project / 'HANDOFF.md').write_text('Updated handoff\n')
        self.assertEqual(run('bash', '-c', command, env=env, input=json.dumps(payload)).stdout, '')

    def test_manifest_versions_agree(self):
        claude = json.loads((ROOT / '.claude-plugin/plugin.json').read_text())
        codex = json.loads((ROOT / '.codex-plugin/plugin.json').read_text())
        self.assertRegex(claude['version'], r'^\d+\.\d+\.\d+$')
        self.assertEqual(codex['version'].split('+')[0], claude['version'])

    def test_hooks_ignore_non_scaffolded_projects(self):
        result = run(ROOT / 'hooks/handoff-guard.sh', input=json.dumps({'cwd': str(self.project)}))
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, '')

    def test_scaffold_adds_capabilities_block_and_stub_once(self):
        self.scaffold()
        self.scaffold()
        text = (self.project / 'CLAUDE.md').read_text()
        self.assertEqual(text.count('<!-- stuntman:capabilities:start -->'), 1)
        self.assertIn('Check what exists before you say it is missing', text)
        stub = (self.project / 'CAPABILITIES.md').read_text()
        self.assertIn('| Capability | App | State | Proof', stub)

    def test_already_scaffolded_project_gains_capabilities_block(self):
        original = ('<!-- stuntman:scaffold:start -->\nExisting contract\n'
                    '<!-- stuntman:scaffold:end -->\n')
        (self.project / 'CLAUDE.md').write_text(original)
        self.scaffold()
        text = (self.project / 'CLAUDE.md').read_text()
        self.assertTrue(text.startswith(original))
        self.assertIn('stuntman:capabilities:start', text)

    def test_existing_capabilities_file_is_left_untouched(self):
        (self.project / 'CAPABILITIES.md').write_text('mine\n')
        self.scaffold()
        self.assertEqual((self.project / 'CAPABILITIES.md').read_text(), 'mine\n')

    def test_capcheck_passes_clean_and_fails_on_missing_path_stale_row_and_big_handoff(self):
        capcheck = ROOT / 'bin/capcheck'
        self.assertEqual(run(capcheck, self.project).returncode, 0)  # no file: silent
        (self.project / 'src').mkdir()
        (self.project / 'src/real.rs').write_text('')
        today = datetime.now().strftime('%Y-%m-%d')
        header = '| Capability | App | State | Proof | Blocked on | Checked |\n|---|---|---|---|---|---|\n'
        (self.project / 'CAPABILITIES.md').write_text(
            header + f'| A | app | built | `src/real.rs`, `real.rs` | none | {today} |\n')
        self.assertEqual(run(capcheck, self.project).returncode, 0)
        (self.project / 'CAPABILITIES.md').write_text(
            header + f'| A | app | built | `src/gone.rs` | none | {today} |\n'
                     f'| B | app | built | `nowhere.rs` | none | {today} |\n'
                     '| C | app | built | `src/real.rs` | none | 2020-01-01 |\n')
        result = run(capcheck, self.project)
        self.assertEqual(result.returncode, 1)
        self.assertIn('src/gone.rs', result.stdout)
        self.assertIn('nowhere.rs', result.stdout)
        self.assertIn('checked', result.stdout)
        (self.project / 'CAPABILITIES.md').write_text(
            header + f'| A | app | built | `src/real.rs` | none | {today} |\n')
        (self.project / 'HANDOFF.md').write_text('x' * 9000)
        result = run(capcheck, self.project)
        self.assertEqual(result.returncode, 1)
        self.assertIn('HANDOFF.md is 9000 bytes', result.stdout)

    def test_capabilities_hook_prints_file_only_where_it_exists(self):
        hook = ROOT / 'hooks/capabilities-inject.sh'
        payload = json.dumps({'cwd': str(self.project)})
        self.assertEqual(run('bash', hook, input=payload).stdout, '')
        (self.project / 'CAPABILITIES.md').write_text('| row |\n')
        out = run('bash', hook, input=payload)
        self.assertEqual(out.returncode, 0)
        self.assertIn('| row |', out.stdout)
        registered = json.loads((ROOT / 'hooks/hooks.json').read_text())['hooks']['SessionStart']
        self.assertTrue(any('capabilities-inject.sh' in h['command']
                            for entry in registered for h in entry['hooks']))


if __name__ == '__main__':
    unittest.main()
