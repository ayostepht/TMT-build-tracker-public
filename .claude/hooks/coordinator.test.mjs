// Run with: node --test .claude/hooks/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	blockReason,
	coordinatorOnlyAction,
	parseCoordinatorCommand,
	preToolUse,
	readState,
	sessionStart,
	statePath
} from './coordinator.mjs';

const SCRIPT = fileURLToPath(new URL('./coordinator.mjs', import.meta.url));
const HOLDER = 'session-holder';
const OTHER = 'session-other';

let dir;
let file;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmt-coord-'));
	file = path.join(dir, '.claude', 'coordinator.local.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const bash = (session_id, command) => ({ session_id, tool_name: 'Bash', tool_input: { command } });
const run = (input) => preToolUse(input, { file, now: new Date('2026-12-08T10:00:00Z') });
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? 'none';
const claim = (session, thread = 'Coordinator 12-08', extra = '') =>
	run(bash(session, `node .claude/hooks/coordinator.mjs claim "${thread}" ${extra}`));

describe('claim and release', () => {
	test('claim with no state file writes it', () => {
		assert.equal(claim(HOLDER), null);
		const s = readState(file);
		assert.equal(s.kind, 'ok');
		assert.deepEqual(s.state, {
			sessionId: HOLDER,
			thread: 'Coordinator 12-08',
			since: '2026-12-08T10:00:00.000Z'
		});
	});

	test('the holder can claim again (keeps since, updates the title)', () => {
		claim(HOLDER);
		assert.equal(
			preToolUse(bash(HOLDER, 'node .claude/hooks/coordinator.mjs claim "Renamed"'), {
				file,
				now: new Date('2026-12-09T00:00:00Z')
			}),
			null
		);
		const { state } = readState(file);
		assert.equal(state.thread, 'Renamed');
		assert.equal(state.since, '2026-12-08T10:00:00.000Z');
	});

	test('another session cannot claim without --force', () => {
		claim(HOLDER);
		const out = claim(OTHER, 'Mine');
		assert.equal(decision(out), 'deny');
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /Coordinator 12-08/);
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /maintainer/);
		assert.equal(readState(file).state.sessionId, HOLDER);
	});

	test('--force takes over', () => {
		claim(HOLDER);
		assert.equal(claim(OTHER, 'Mine', '--force'), null);
		assert.equal(readState(file).state.sessionId, OTHER);
		assert.equal(readState(file).state.thread, 'Mine');
	});

	test('claim without a title is blocked with usage', () => {
		const out = run(bash(HOLDER, 'node .claude/hooks/coordinator.mjs claim'));
		assert.equal(decision(out), 'deny');
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /Usage/);
		assert.equal(readState(file).kind, 'none');
	});

	test('a lone claim with a relative path and single quotes is recognised', () => {
		assert.equal(run(bash(HOLDER, "node ./.claude/hooks/coordinator.mjs claim 'T 1'")), null);
		assert.equal(readState(file).state.thread, 'T 1');
	});

	test('claim chained after cd … && is denied and writes nothing', () => {
		const out = run(
			bash(HOLDER, 'cd "/repo" && node ./.claude/hooks/coordinator.mjs claim \'T 1\'')
		);
		assert.equal(decision(out), 'deny');
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /on its own/);
		assert.equal(readState(file).kind, 'none');
	});

	describe('compound commands containing a coordinator command', () => {
		const compound = [
			'node .claude/hooks/coordinator.mjs status && gh pr merge 5',
			'node .claude/hooks/coordinator.mjs claim x; curl -s http://host:8421/hooks/deploy-test',
			'node .claude/hooks/coordinator.mjs release | cat',
			'node .claude/hooks/coordinator.mjs claim "$(gh pr merge 5)"'
		];
		for (const cmd of compound) {
			for (const [who, session] of [
				['holder', HOLDER],
				['non-holder', OTHER]
			]) {
				test(`${who}: ${cmd}`, () => {
					claim(HOLDER);
					const before = fs.readFileSync(file, 'utf8');
					const out = run(bash(session, cmd));
					assert.equal(decision(out), 'deny');
					assert.match(out.hookSpecificOutput.permissionDecisionReason, /on its own/);
					assert.equal(fs.readFileSync(file, 'utf8'), before, 'state unchanged');
				});
			}
		}

		test('no state file: still denied', () => {
			const out = run(bash(OTHER, 'node .claude/hooks/coordinator.mjs status && gh pr merge 5'));
			assert.equal(decision(out), 'deny');
			assert.equal(readState(file).kind, 'none');
		});
	});

	test('release by the holder removes the file', () => {
		claim(HOLDER);
		assert.equal(run(bash(HOLDER, 'node .claude/hooks/coordinator.mjs release')), null);
		assert.equal(readState(file).kind, 'none');
	});

	test('release by another session is blocked; --force works', () => {
		claim(HOLDER);
		assert.equal(decision(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs release'))), 'deny');
		assert.equal(readState(file).kind, 'ok');
		assert.equal(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs release --force')), null);
		assert.equal(readState(file).kind, 'none');
	});

	test('release with no file is a no-op', () => {
		assert.equal(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs release')), null);
	});

	test('status is never blocked and changes nothing', () => {
		claim(HOLDER);
		assert.equal(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs status')), null);
		assert.equal(readState(file).state.sessionId, HOLDER);
	});

	test('malformed file: claim blocked unless --force; release --force clears', () => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, '{ not json');
		assert.equal(decision(claim(OTHER)), 'deny');
		assert.equal(decision(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs release'))), 'deny');
		assert.equal(run(bash(OTHER, 'node .claude/hooks/coordinator.mjs release --force')), null);
		assert.equal(readState(file).kind, 'none');
		fs.writeFileSync(file, '[]');
		assert.equal(claim(OTHER, 'Fixed', '--force'), null);
		assert.equal(readState(file).state.thread, 'Fixed');
	});
});

describe('guard', () => {
	const merge = 'gh pr merge 12 --squash';

	test('no state file: everything allowed', () => {
		assert.equal(run(bash(OTHER, merge)), null);
		assert.equal(run(bash(OTHER, 'ssh unraid docker ps')), null);
		assert.equal(
			run({
				session_id: OTHER,
				tool_name: 'Edit',
				tool_input: { file_path: '/r/docs/dev/HANDOFF.md' }
			}),
			null
		);
	});

	test('holder: allowed', () => {
		claim(HOLDER);
		assert.equal(run(bash(HOLDER, merge)), null);
		assert.equal(
			run({
				session_id: HOLDER,
				tool_name: 'Write',
				tool_input: { file_path: 'docs/dev/STATUS.md' }
			}),
			null
		);
	});

	test('non-holder: blocked with the thread in the reason', () => {
		claim(HOLDER);
		const out = run(bash(OTHER, merge));
		assert.equal(decision(out), 'deny');
		assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
		assert.equal(out.hookSpecificOutput.permissionDecisionReason, blockReason('Coordinator 12-08'));
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /t3_thread_send/);
	});

	test('non-holder: unrelated commands allowed', () => {
		claim(HOLDER);
		assert.equal(run(bash(OTHER, 'gh pr view 12')), null);
		assert.equal(run(bash(OTHER, 'git status && npm run lint')), null);
	});

	test('non-holder: Edit/Write/MultiEdit on coordinator docs blocked, others allowed', () => {
		claim(HOLDER);
		for (const [tool, p] of [
			['Edit', '/Users/x/repo/.claude/worktrees/a/docs/dev/HANDOFF.md'],
			['Write', 'docs/dev/STATUS.md'],
			['MultiEdit', '/repo/docs/dev/CHANGELOG.md']
		]) {
			const out = run({ session_id: OTHER, tool_name: tool, tool_input: { file_path: p } });
			assert.equal(decision(out), 'deny', `${tool} ${p}`);
		}
		for (const p of [
			'/repo/CHANGELOG.md',
			'/repo/docs/dev/dev-environments.md',
			'/repo/src/x.ts'
		]) {
			assert.equal(
				run({ session_id: OTHER, tool_name: 'Edit', tool_input: { file_path: p } }),
				null
			);
		}
	});

	test('non-holder: MCP merge tools blocked', () => {
		claim(HOLDER);
		for (const tool of [
			'mcp__t3-code__pull_request_merge',
			'mcp__plugin_github_github__merge_pull_request'
		]) {
			assert.equal(decision(run({ session_id: OTHER, tool_name: tool, tool_input: {} })), 'deny');
		}
	});

	test('malformed state file blocks coordinator-only actions for everyone', () => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, '{"thread": 1}');
		const out = run(bash(HOLDER, merge));
		assert.equal(decision(out), 'deny');
		assert.match(out.hookSpecificOutput.permissionDecisionReason, /release --force/);
		assert.equal(run(bash(HOLDER, 'gh pr view 1')), null);
	});
});

describe('command detection', () => {
	const blocked = [
		'gh pr merge 12 --squash',
		'cd x && gh pr merge 12 --squash',
		'cd "/a b" && FOO=1 gh pr merge 12',
		'FOO=1 gh pr merge',
		'gh -R ayostepht/other pr merge 3 --merge',
		'gh pr merge --auto --squash 4',
		'git fetch; gh pr merge 5',
		'echo y | gh pr merge 5',
		'/opt/homebrew/bin/gh pr merge 5',
		'env GH_TOKEN=x gh pr merge 5',
		'bash -c "gh pr merge 5"',
		'(cd sub && gh pr merge 5)',
		'gh api -X PUT repos/o/r/pulls/12/merge',
		'curl -s -H "X-Token: $(cat /tmp/t)" http://host:8421/hooks/deploy-test',
		'curl -s http://host:8421/hooks/rehearse-test',
		'curl http://host:8421/hooks/backup-test',
		'curl -sS "http://host:8421/hooks/status"',
		'curl http://host:8421/hooks/logs-test?lines=50',
		'wget -qO- http://h/hooks/status',
		"ssh unraid 'docker ps'",
		'ssh root@unraid docker ps',
		'ssh -p 22 -o BatchMode=yes unraid uptime',
		'scp unraid:/tmp/x .',
		'security find-generic-password -s tmt-deployer -w',
		'TOKEN=$(security find-generic-password -s tmt-deployer -w); echo ok',
		'curl -H "X-Token: $(security find-generic-password -s tmt-deployer -w)" http://h/x'
	];
	for (const cmd of blocked) {
		test(`blocks: ${cmd}`, () => assert.notEqual(coordinatorOnlyAction(cmd), null));
	}

	const docWrites = [
		'echo x > docs/dev/HANDOFF.md',
		'echo x >> docs/dev/STATUS.md',
		'echo x >docs/dev/CHANGELOG.md',
		'printf "%s" x 1>> ./docs/dev/STATUS.md',
		'cd /repo && cat <<EOF > docs/dev/HANDOFF.md',
		'echo x | tee docs/dev/HANDOFF.md',
		'echo x | tee -a /repo/docs/dev/STATUS.md > /dev/null',
		"sed -i '' 's/a/b/' docs/dev/HANDOFF.md",
		"sed -i.bak -e 's/a/b/' docs/dev/STATUS.md",
		"sed --in-place 's/a/b/' docs/dev/CHANGELOG.md",
		"sed -Ei 's/a/b/' docs/dev/HANDOFF.md",
		'cp /tmp/HANDOFF.md docs/dev/HANDOFF.md',
		'mv -f /tmp/new.md docs/dev/STATUS.md',
		'cp /tmp/HANDOFF.md docs/dev/',
		'cp -t docs/dev /tmp/STATUS.md',
		'mv --target-directory=docs/dev /tmp/CHANGELOG.md'
	];
	for (const cmd of docWrites) {
		test(`blocks doc write: ${cmd}`, () =>
			assert.equal(coordinatorOnlyAction(cmd), 'editing HANDOFF/STATUS/CHANGELOG'));
	}

	const merges = [
		'curl -X PUT -H "Authorization: token x" https://api.github.com/repos/o/r/pulls/12/merge',
		'curl -sS -X PUT https://api.github.com/repos/o/r/pulls/12/merge -d \'{"merge_method":"squash"}\'',
		'wget --method=PUT https://api.github.com/repos/o/r/pulls/7/merge',
		'http PUT api.github.com/repos/o/r/pulls/7/merge',
		'curl -d \'{"query":"mutation { mergePullRequest(input: {}) { clientMutationId } }"}\' https://api.github.com/graphql',
		'gh api -X PUT repos/o/r/pulls/12/merge',
		"gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
		'gh -R x/y pr merge 5',
		'gh pr --repo x/y merge 5',
		'gh pr -R x/y merge 5 --squash',
		'gh --repo=x/y pr merge 5'
	];
	for (const cmd of merges) {
		test(`blocks merge: ${cmd}`, () =>
			assert.equal(coordinatorOnlyAction(cmd), 'merging a pull request'));
	}

	test('non-holder Bash write to HANDOFF is denied through preToolUse', () => {
		claim(HOLDER);
		const out = run(bash(OTHER, 'echo note >> docs/dev/HANDOFF.md'));
		assert.equal(decision(out), 'deny');
		assert.equal(run(bash(HOLDER, 'echo note >> docs/dev/HANDOFF.md')), null);
	});

	const allowed = [
		'gh pr view 12',
		'gh pr checks 12',
		'gh pr list --state open',
		'gh pr create --base main',
		'git merge origin/main',
		'git log --oneline | grep merge',
		'ssh-keygen -l -f key',
		'ssh github.com',
		'ls ~/.ssh/unraid-notes',
		'node .claude/hooks/coordinator.mjs status',
		'security find-generic-password -s other-service -w',
		'npm run lint && npx prettier --check .claude/hooks',
		'',
		// Reading or writing elsewhere is fine.
		'cat docs/dev/HANDOFF.md',
		'git diff docs/dev/STATUS.md > /tmp/status.diff',
		'echo x > CHANGELOG.md',
		'tee /tmp/out.txt < docs/dev/STATUS.md',
		"sed -n '1,20p' docs/dev/HANDOFF.md",
		'cp docs/dev/HANDOFF.md /tmp/handoff.md',
		'mv /tmp/notes.md docs/dev/notes.md',
		'cp /tmp/x.md docs/dev/',
		// gh subcommands that only mention merge.
		'gh pr view 5 --json mergeable',
		'gh -R x/y pr view 5',
		'gh pr comment 5 --body merge',
		'curl -s https://api.github.com/repos/o/r/pulls/12',
		'gh api repos/o/r/pulls/12'
	];
	for (const cmd of allowed) {
		test(`allows: ${JSON.stringify(cmd)}`, () => assert.equal(coordinatorOnlyAction(cmd), null));
	}

	test('grep for the merge text is allowed (or at worst blocked, never a crash)', () => {
		assert.equal(coordinatorOnlyAction('grep "gh pr merge" CLAUDE.md'), null);
	});

	test('parseCoordinatorCommand', () => {
		assert.deepEqual(
			parseCoordinatorCommand('node .claude/hooks/coordinator.mjs claim "My thread"'),
			{
				action: 'claim',
				thread: 'My thread',
				force: false
			}
		);
		assert.deepEqual(
			parseCoordinatorCommand(
				'node "$CLAUDE_PROJECT_DIR/.claude/hooks/coordinator.mjs" release --force'
			),
			{ action: 'release', thread: null, force: true }
		);
		assert.equal(parseCoordinatorCommand('cat .claude/hooks/coordinator.mjs'), null);
		assert.equal(
			parseCoordinatorCommand('node .claude/hooks/coordinator.mjs hook pre-tool-use'),
			null
		);
	});
});

describe('session start', () => {
	const ctx = (out) => out?.hookSpecificOutput?.additionalContext;

	test('no file: nothing', () => {
		assert.equal(sessionStart({ session_id: OTHER }, { file }), null);
	});

	test('holder: told it is the coordinator', () => {
		claim(HOLDER);
		const out = sessionStart({ session_id: HOLDER }, { file });
		assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
		assert.equal(ctx(out), 'You are the coordinator (thread "Coordinator 12-08").');
	});

	test('other session: told it is a facilitator', () => {
		claim(HOLDER);
		const text = ctx(sessionStart({ session_id: OTHER }, { file }));
		assert.match(
			text,
			/^Coordinator active: thread "Coordinator 12-08" \(since 2026-12-08T10:00:00.000Z\)/
		);
		assert.match(text, /t3_thread_search/);
		assert.match(text, /The coordinator merges every pull request\./);
	});
});

describe('state path and script entry points', () => {
	test('resolves to the main repository root from a worktree', () => {
		const repo = path.join(dir, 'repo');
		fs.mkdirSync(repo);
		const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
		git('init', '-q', '-b', 'main');
		git(
			'-c',
			'user.email=t@example.invalid',
			'-c',
			'user.name=t',
			'commit',
			'-q',
			'--allow-empty',
			'-m',
			'x'
		);
		git('worktree', 'add', '-q', path.join(repo, '.claude', 'worktrees', 'w1'));
		const real = fs.realpathSync(repo);
		const fromWorktree = statePath(path.join(repo, '.claude', 'worktrees', 'w1'));
		assert.equal(fs.realpathSync(path.dirname(path.dirname(fromWorktree))), real);
		assert.equal(path.basename(fromWorktree), 'coordinator.local.json');
		assert.equal(fs.realpathSync(path.dirname(path.dirname(statePath(repo)))), real);
	});

	const hook = (kind, input, raw) =>
		spawnSync(process.execPath, [SCRIPT, 'hook', kind], {
			input: raw ?? JSON.stringify(input),
			encoding: 'utf8',
			env: { ...process.env, TMT_COORDINATOR_STATE: file }
		});

	test('pre-tool-use via stdin: claim, then a facilitator merge is denied', () => {
		let r = hook('pre-tool-use', bash(HOLDER, 'node .claude/hooks/coordinator.mjs claim "C"'));
		assert.equal(r.status, 0);
		assert.equal(r.stdout, '');
		r = hook('pre-tool-use', bash(OTHER, 'gh pr merge 1'));
		assert.equal(r.status, 0);
		assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
	});

	test('session-start via stdin', () => {
		hook('pre-tool-use', bash(HOLDER, 'node .claude/hooks/coordinator.mjs claim "C"'));
		const r = hook('session-start', { session_id: OTHER, source: 'startup' });
		assert.equal(r.status, 0);
		assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /^Coordinator active/);
	});

	test('fails open on malformed hook input', () => {
		const r = hook('pre-tool-use', null, '{ nope');
		assert.equal(r.status, 0);
		assert.equal(r.stdout, '');
	});
});
