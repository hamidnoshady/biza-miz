"""Offline workflow fixtures: python3 scripts/tests/staging-candidate-workflow.py.

Requires PyYAML, Bash, Git, and jq. GitHub and Docker calls are mocked.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
TEXT = (ROOT / '.github/workflows/staging-candidate.yml').read_text()
WORKFLOW = yaml.safe_load(TEXT)
JOBS = WORKFLOW['jobs']
RESOLVE, GATE = JOBS['resolve']['steps']
HANDOFF, _, VERIFY, PUBLISH = JOBS['publish']['steps']
REPO = 'hamidnoshady/biza-miz'
BRANCH = 'arena/staging-1715-1718'
MAIN, SHA, TREE = 'a' * 40, 'b' * 40, 'c' * 40
IMAGE_ID, INDEX, CHILD = ('sha256:' + char * 64 for char in 'def')
API = 'repos/' + REPO

MOCK = '''
import json, os, sys
from pathlib import Path

name = Path(sys.argv[0]).name
args = sys.argv[1:]
key = ' '.join(args)
with open(os.environ['MOCK_CALLS'], 'a') as calls:
    print(name, key, file=calls)
with open(os.environ['MOCK_RESPONSES']) as fixture:
    responses = json.load(fixture)[name]
if key not in responses:
    sys.exit('unexpected ' + name + ' call: ' + key)
value = responses[key]
if value is not None:
    print(value if isinstance(value, str) else json.dumps(value))
'''


class WorkflowFixtures(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.temp = Path(temporary.name)
        for name in ('gh', 'docker'):
            executable = self.temp / name
            executable.write_text(f'#!{sys.executable}\n{MOCK}')
            executable.chmod(0o700)
        self.env = dict(os.environ, PATH=f'{self.temp}:{os.environ["PATH"]}',
                        GITHUB_REPOSITORY=REPO, GITHUB_SHA=MAIN,
                        GITHUB_RUN_ID='42', GITHUB_RUN_ATTEMPT='1', GITHUB_ACTOR='fixture',
                        GH_TOKEN='fixture', RUNNER_TEMP=str(self.temp),
                        GITHUB_OUTPUT=str(self.temp / 'outputs'),
                        GITHUB_STEP_SUMMARY=str(self.temp / 'summary'),
                        MOCK_CALLS=str(self.temp / 'calls'),
                        MOCK_RESPONSES=str(self.temp / 'responses'))

    def run_step(self, step, *, gh=None, docker=None, env=None, ok=True):
        Path(self.env['MOCK_RESPONSES']).write_text(json.dumps({'gh': gh or {}, 'docker': docker or {}}))
        for path in ('outputs', 'summary', 'calls'):
            (self.temp / path).write_text('')
        result = subprocess.run(['bash', '-e', '-o', 'pipefail', '-c', step['run']],
                                cwd=ROOT, env=self.env | (env or {}), text=True,
                                capture_output=True, timeout=15)
        calls = (self.temp / 'calls').read_text()
        self.assertNotIn('unexpected ', result.stderr, result.stderr)
        self.assertEqual(result.returncode == 0, ok, result.stderr + result.stdout)
        return dict(line.split('=', 1) for line in (self.temp / 'outputs').read_text().splitlines()), calls

    def resolve(self, *, files=(), branch=BRANCH, expected=True, api_ref=None,
                api_tree=TREE, compare=True, **inputs):
        sha = SHA if branch != 'main' else MAIN
        env = dict(CANDIDATE_SHA=sha, REVIEWED_SHA='', BRANCH=branch, EXPECTED_TREE='',
                   MODE='fast', REQUIRE_DESKTOP='false') | inputs
        ref = {'ref': f'refs/heads/{branch}', 'object': {'type': 'commit', 'sha': sha}}
        gh = {f'api {API}/git/ref/heads/{branch}': ref if api_ref is None else api_ref,
              f'api {API}/git/commits/{sha}': {'sha': sha, 'tree': {'sha': api_tree}}}
        cmp = {'files': [f if isinstance(f, dict) else {'filename': f} for f in files]}
        gh[f'api {API}/compare/{MAIN}...{sha}?per_page=1'] = cmp if compare else {}
        return self.run_step(RESOLVE, gh=gh, env=env, ok=expected)

    def test_workflow_structure_and_shell_syntax(self):
        # YAML 1.1 loaders may read `on` as a boolean key.
        inputs = WORKFLOW.get('on', WORKFLOW.get(True))['workflow_dispatch']['inputs']
        self.assertEqual(inputs['mode']['default'], 'gated')
        self.assertEqual(inputs['candidate_branch']['default'], BRANCH)
        self.assertEqual(WORKFLOW['permissions'], {})
        self.assertEqual(JOBS['build']['needs'], 'resolve')
        self.assertEqual(JOBS['build']['permissions'], {'contents': 'read'})
        self.assertIs(JOBS['build']['steps'][0]['with']['persist-credentials'], False)
        self.assertEqual(JOBS['fast_desktop']['needs'], ['resolve', 'build'])
        self.assertEqual(JOBS['fast_desktop']['steps'][0]['run'], GATE['run'])
        self.assertEqual(set(JOBS['publish']['needs']), {'resolve', 'build', 'fast_desktop'})
        self.assertEqual(JOBS['publish']['permissions'], {'packages': 'write'})
        self.assertTrue(all('uses' not in s or 'download-artifact' in s['uses'] for s in JOBS['publish']['steps']))
        self.assertIn("steps.candidate.outputs.mode == 'gated'", GATE['if'])
        self.assertIn("needs.fast_desktop.result == 'success'", JOBS['publish']['if'])
        self.assertIn("needs.resolve.outputs.desktop == 'false'", JOBS['publish']['if'])
        for job in JOBS.values():
            for step in job['steps']:
                if 'run' in step:
                    run = step['run']
                    self.assertNotRegex(run, r'\$\{\{\s*inputs\b')
                    subprocess.run(['bash', '-n'], input=run, text=True, check=True)
        self.assertIn('git rev-parse HEAD^{tree}', JOBS['build']['steps'][1]['run'])

    def test_validation_rejects_bad_inputs_and_fork_refs(self):
        cases = (
            {'CANDIDATE_SHA': ''}, {'CANDIDATE_SHA': 'g' * 40}, {'CANDIDATE_SHA': SHA[:-1]},
            {'CANDIDATE_SHA': SHA + '\n'}, {'CANDIDATE_SHA': '$(' + 'false)'},
            {'REVIEWED_SHA': MAIN}, {'branch': 'ci/unsafe'}, {'branch': 'refs/pull/42/head'},
            {'branch': 'fork:feat/web'}, {'branch': 'fix/../web'}, {'branch': 'feat/a?foo=bar'},
            {'GITHUB_REPOSITORY': 'someone/biza-miz'}, {'MODE': 'production'},
            {'REQUIRE_DESKTOP': '1'}, {'EXPECTED_TREE': 'bad'}, {'EXPECTED_TREE': MAIN},
            {'api_ref': {'ref': f'refs/heads/{BRANCH}', 'object': {'type': 'commit', 'sha': MAIN}}},
            {'api_ref': {'ref': f'refs/heads/{BRANCH}', 'object': {'type': 'tag', 'sha': SHA}}},
            {'api_tree': None}, {'compare': False},
        )
        for case in cases:
            with self.subTest(case=case):
                out, _ = self.resolve(expected=False, **case)
                self.assertEqual(out, {})

    def test_legacy_and_new_inputs_use_only_staging_tags(self):
        out, calls = self.resolve(CANDIDATE_SHA='', REVIEWED_SHA=SHA, MODE='gated')
        self.assertEqual(out['tag'], f'candidate-{SHA}')
        self.assertEqual(out['tree'], TREE)
        self.assertIn(f'/git/ref/heads/{BRANCH}', calls)
        out, _ = self.resolve(branch='fix/web', CANDIDATE_SHA=SHA.upper(), EXPECTED_TREE=TREE.upper())
        self.assertEqual(out['tag'], f'staging-fast-{SHA}')
        self.assertEqual(out['source'], SHA)
        out, calls = self.resolve(branch='main', MODE='gated')
        self.assertNotIn('/compare/', calls)
        self.assertEqual(out['desktop'], 'false')

    def test_desktop_gate_covers_packaging_and_posture_inputs_in_both_modes(self):
        paths = (
            'scripts/verify-windows-signatures.ps1',
            'scripts/verify-packaged-electron-runtime.ps1',
            'scripts/build-desktop-runtime.mjs',
            'scripts/record-desktop-release.mjs',
            'scripts/report-desktop-size.mjs',
            'src/lib/chromium-executable.ts',
            'src/lib/deployment-posture.ts',
            '.github/workflows/build-desktop-installer.yml',
            'migrations/9999_fixture.sql',
        )
        for mode in ('fast', 'gated'):
            for path in paths:
                with self.subTest(mode=mode, path=path):
                    out, _ = self.resolve(files=[path], MODE=mode)
                    self.assertEqual(out['desktop'], 'true')

    def test_desktop_diff_considers_scope_renames_and_truncation(self):
        cases = (
            (['src/app/home/page.tsx'], {}, 'false'),
            (['src/lib/native/runtime.test.ts', 'docs/desktop/setup.md', 'src/app/foo.spec.tsx',
              'src/lib/deployment-posture.test.ts', 'scripts/tests/desktop-release.test.mjs'], {}, 'false'),
            (['src/lib/desktop-runtime-posture.test.ts'], {}, 'true'),
            (['electron/main.js'], {}, 'true'),
            (['src-tauri/src/main.rs'], {}, 'true'),
            (['packages/shared/platform.ts'], {}, 'true'),
            (['package-lock.json'], {}, 'true'),
            ([{'filename': 'src/app/home.tsx', 'previous_filename': 'src/lib/native/runtime.ts'}], {}, 'true'),
            ([f'docs/{i}.md' for i in range(300)], {}, 'true'),
            ([], {'REQUIRE_DESKTOP': 'true'}, 'true'),
        )
        for files, opts, expected in cases:
            with self.subTest(files=files[:2], opts=opts):
                out, _ = self.resolve(files=files, **opts)
                self.assertEqual(out['desktop'], expected)

    def gate(self, mode, desktop, *, branch=BRANCH, fork=False, baseline=False, expected=True):
        gh = {}
        names = ('test', 'verify-shippables', 'build-desktop-installer')
        required = ('all checks passed', 'production container', 'packaged Windows end-to-end')
        for run, (name, job) in enumerate(zip(names, required), 1):
            query = f'api {API}/actions/workflows/{name}.yml/runs'
            suffix = f'&branch={branch}&head_sha={SHA}&per_page=1'
            manual = branch.startswith(('fix/', 'feat/')) and name == 'test'
            event = 'workflow_dispatch' if manual else 'push'
            record = dict(id=run, run_attempt=1, status='completed', conclusion='success',
                          event=event, head_sha=SHA, head_branch=branch, repository={'full_name': REPO},
                          head_repository={'full_name': 'fork/biza-miz' if fork else REPO})
            for kind in ('push', 'workflow_dispatch'):
                gh[f'{query}?event={kind}{suffix}'] = {'workflow_runs': [record] if kind == event else []}
            job_record = dict(name=job, id=run * 100, status='completed', conclusion='success',
                              head_sha=SHA, head_branch=branch, run_id=run, run_attempt=1)
            job_records = [job_record]
            if name == 'build-desktop-installer':
                job_records.append({'name': 'commit and tag the desktop version', 'conclusion': 'skipped'})
            if manual:
                job_records.append(dict(name='visuals', conclusion='success', steps=[
                    {'name': 'Visual regression', 'conclusion': 'skipped' if baseline else 'success'},
                    {'name': 'Record visual baselines (manual, opt-in)',
                     'conclusion': 'success' if baseline else 'skipped'},
                ]))
            gh[f'api {API}/actions/runs/{run}/attempts/1/jobs?per_page=100'] = {
                'total_count': len(job_records), 'jobs': job_records,
            }
        _, calls = self.run_step(GATE, gh=gh, env=dict(MODE=mode, DESKTOP=desktop, SOURCE=SHA, BRANCH=branch), ok=expected)
        return calls

    def test_gated_uses_exact_green_runs_and_fast_checks_only_desktop_if_needed(self):
        calls = self.gate('gated', 'false')
        self.assertIn('/test.yml/runs?', calls)
        self.assertIn('/verify-shippables.yml/runs?', calls)
        self.assertNotIn('/build-desktop-installer.yml/runs?', calls)
        self.assertIn('/build-desktop-installer.yml/runs?', self.gate('gated', 'true'))
        self.assertEqual(self.gate('fast', 'false'), '')
        calls = self.gate('fast', 'true')
        self.assertIn('/build-desktop-installer.yml/runs?', calls)
        self.assertNotIn('/test.yml/runs?', calls)
        self.assertNotIn('/verify-shippables.yml/runs?', calls)
        self.gate('gated', 'false', fork=True, expected=False)
        self.gate('gated', 'false', branch='feat/web')
        self.gate('gated', 'false', branch='feat/web', baseline=True, expected=False)

    def test_handoff_rejects_other_tags_and_bad_hashes(self):
        env = dict(SOURCE=SHA, TREE=TREE, MODE='fast', STAGING_TAG=f'staging-fast-{SHA}',
                   ARTIFACT_ID='123', ARCHIVE_SHA='a' * 64, IMAGE_ID=IMAGE_ID)
        self.run_step(HANDOFF, env=env)
        self.run_step(HANDOFF, env=env | {'MODE': 'gated'}, ok=False)
        for changes in ({'STAGING_TAG': 'latest'}, {'STAGING_TAG': f'candidate-{SHA}'},
                        {'ARCHIVE_SHA': 'bad'}, {'IMAGE_ID': 'bad'}, {'ARTIFACT_ID': '0'}):
            with self.subTest(changes=changes):
                self.run_step(HANDOFF, env=env | changes, ok=False)
        self.assertIn('sha256sum --check --status', VERIFY['run'])
        self.assertIn('io.bizamiz.stage.mode', VERIFY['run'])

    def test_publish_distinguishes_index_digest_from_config_digest(self):
        image = WORKFLOW['env']['IMAGE']
        tag = f'staging-fast-{SHA}'
        env = dict(IMAGE=image, IMAGE_ID=IMAGE_ID, SOURCE=SHA, TREE=TREE, MODE='fast', STAGING_TAG=tag)
        labels = {'org.opencontainers.image.revision': SHA, 'io.bizamiz.stage.tree': TREE,
                  'io.bizamiz.stage.run': '42:1', 'io.bizamiz.stage.mode': 'fast'}
        index = {'manifests': [{'digest': CHILD, 'platform': {'os': 'linux', 'architecture': 'amd64'}},
                               {'digest': INDEX, 'platform': {'os': 'unknown', 'architecture': 'unknown'}}]}
        cases = (
            (IMAGE_ID, index, INDEX, CHILD, True),  # #1721: index id differs from child config id.
            (INDEX, index, INDEX, CHILD, False),
            (IMAGE_ID, index, 'bad', CHILD, False),
            (INDEX, {'config': {'digest': IMAGE_ID}}, None, INDEX, True),
            (INDEX, {'config': {'digest': CHILD}}, None, INDEX, False),
        )
        for digest, manifest, config, ref, expected in cases:
            with self.subTest(digest=digest, manifest=manifest, config=config):
                docker = {
                    'login ghcr.io -u fixture --password-stdin': None, 'logout ghcr.io': None,
                    f'push {image}:{tag}': f'{tag}: digest: {digest} size: 1',
                    f'buildx imagetools inspect --raw {image}@{digest}': manifest,
                    f'buildx imagetools inspect --raw {image}@{CHILD}': {'config': {'digest': config}},
                    f'buildx imagetools inspect --format {{{{json .Image}}}} {image}@{ref}': {
                        'os': 'linux', 'architecture': 'amd64', 'config': {'Labels': labels},
                    },
                }
                _, calls = self.run_step(PUBLISH, docker=docker, env=env, ok=expected)
                self.assertEqual(re.findall(r'^docker push (.*)$', calls, re.M), [f'{image}:{tag}'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
