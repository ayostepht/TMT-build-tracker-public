#!/usr/bin/env node
// Coordinator / facilitator guard for Claude Code sessions on one machine.
//
// One main session may claim the coordinator role; every other session is then a
// facilitator and cannot merge pull requests, call the test-copy deployer hooks, reach
// Unraid over SSH, read the deployer token or edit HANDOFF/STATUS/CHANGELOG. With no
// claim, everything is allowed (a session working alone). See CLAUDE.md, "Several
// sessions and the Unraid session" (full rules in the self-hosted repository's CLAUDE.md
// on `edge`, which apply here with `main` in place of `edge`). The state file lives in this
// repository's own main checkout, so each repository has its own claim.
//
// State: <main repository root>/.claude/coordinator.local.json (untracked), shared by every
// worktree: { "sessionId": "...", "thread": "<T3 thread title>", "since": "<ISO time>" }.
//
// Usage (CLI, from a Claude Code session; the PreToolUse hook records the claim, because a
// shell command cannot know its session id):
//   node .claude/hooks/coordinator.mjs claim "<thread title>" [--force]
//   node .claude/hooks/coordinator.mjs release [--force]
//   node .claude/hooks/coordinator.mjs status
// Hook entry points (.claude/settings.json):
//   node .claude/hooks/coordinator.mjs hook pre-tool-use
//   node .claude/hooks/coordinator.mjs hook session-start
//
// No dependencies; Node 22. Fails open on internal errors, except a malformed state file,
// which blocks coordinator-only actions until it is fixed or released with --force.
//
// This is a guardrail against accidents by cooperating sessions, not a security boundary:
// deliberate obfuscation (variables or `$`-expansions that build the command at run time,
// writing through an interpreter, `cd` into docs/dev first) is out of scope.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATE_NAME = 'coordinator.local.json';
const SCRIPT_NAME = 'coordinator.mjs';
const DEPLOYER_HOOK_RE = /\/hooks\/(?:deploy-test|rehearse-test|backup-test|status|logs-test)\b/;
const COORDINATOR_DOC_RE = /(?:^|\/)docs\/dev\/(?:HANDOFF|STATUS|CHANGELOG)\.md$/;
const WRAPPERS = new Set([
	'sudo',
	'env',
	'command',
	'builtin',
	'exec',
	'time',
	'nohup',
	'nice',
	'timeout',
	'xargs',
	'caffeinate'
]);
const SSH_LIKE = new Set(['ssh', 'scp', 'sftp', 'rsync', 'mosh', 'autossh']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

// ---------------------------------------------------------------- state file

/** Path of the shared state file, resolved from the main repository root. */
export function statePath(cwd = process.cwd()) {
	if (process.env.TMT_COORDINATOR_STATE) return process.env.TMT_COORDINATOR_STATE;
	let root;
	try {
		const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
			cwd,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
		root = path.dirname(path.resolve(cwd, common));
	} catch {
		root = process.env.CLAUDE_PROJECT_DIR || cwd;
	}
	return path.join(root, '.claude', STATE_NAME);
}

/**
 * Reads the state file.
 * @returns {{ kind: 'none' } | { kind: 'ok', state: { sessionId: string, thread: string, since: string } } | { kind: 'malformed', error: string }}
 */
export function readState(file) {
	let text;
	try {
		text = fs.readFileSync(file, 'utf8');
	} catch (err) {
		if (err && err.code === 'ENOENT') return { kind: 'none' };
		return { kind: 'malformed', error: `cannot read: ${err && err.code}` };
	}
	try {
		const state = JSON.parse(text);
		if (
			!state ||
			typeof state !== 'object' ||
			typeof state.sessionId !== 'string' ||
			!state.sessionId ||
			typeof state.thread !== 'string'
		) {
			return { kind: 'malformed', error: 'missing sessionId or thread' };
		}
		return { kind: 'ok', state };
	} catch {
		return { kind: 'malformed', error: 'not valid JSON' };
	}
}

function writeState(file, state) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(state, null, '\t') + '\n');
	fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- command parsing

/**
 * Splits a shell command into simple-command segments (arrays of words). Handles quotes,
 * backslashes, `&&`, `||`, `;`, `|`, `&`, newlines and parentheses. The bodies of `$(...)`
 * and backticks (also inside double quotes) and the script of `sh -c "..."` / `eval` are
 * parsed too and added as extra segments. Not a full shell parser: good enough to find
 * the command a segment runs.
 */
export function parseSegments(command, depth = 0) {
	const segments = [];
	const nested = [];
	let words = [];
	let word = '';
	let inWord = false;
	const endWord = () => {
		if (inWord) words.push(word);
		word = '';
		inWord = false;
	};
	const endSegment = () => {
		endWord();
		if (words.length) segments.push(words);
		words = [];
	};
	// Returns the index just past the `)` matching the `$(` that opens at i.
	const readSubst = (i) => {
		let level = 1;
		let j = i;
		let quote = null;
		while (j < command.length && level > 0) {
			const ch = command[j];
			if (quote) {
				if (ch === '\\' && quote === '"') j++;
				else if (ch === quote) quote = null;
			} else if (ch === '\\') j++;
			else if (ch === "'" || ch === '"') quote = ch;
			else if (ch === '(') level++;
			else if (ch === ')') level--;
			j++;
		}
		return j;
	};

	let i = 0;
	while (i < command.length) {
		const ch = command[i];
		if (ch === '\\') {
			if (command[i + 1] === '\n') {
				i += 2;
				continue;
			}
			word += command[i + 1] ?? '';
			inWord = true;
			i += 2;
			continue;
		}
		if (ch === "'") {
			const end = command.indexOf("'", i + 1);
			const stop = end === -1 ? command.length : end;
			word += command.slice(i + 1, stop);
			inWord = true;
			i = stop + 1;
			continue;
		}
		if (ch === '"') {
			inWord = true;
			i++;
			while (i < command.length && command[i] !== '"') {
				if (command[i] === '\\' && i + 1 < command.length) {
					word += command[i + 1];
					i += 2;
				} else if (command[i] === '$' && command[i + 1] === '(') {
					const end = readSubst(i + 2);
					nested.push(command.slice(i + 2, end - 1));
					word += command.slice(i, end);
					i = end;
				} else if (command[i] === '`') {
					const end = command.indexOf('`', i + 1);
					const stop = end === -1 ? command.length : end;
					nested.push(command.slice(i + 1, stop));
					word += command.slice(i, stop + 1);
					i = stop + 1;
				} else {
					word += command[i];
					i++;
				}
			}
			i++;
			continue;
		}
		if (ch === '$' && command[i + 1] === '(') {
			const end = readSubst(i + 2);
			nested.push(command.slice(i + 2, end - 1));
			word += command.slice(i, end);
			inWord = true;
			i = end;
			continue;
		}
		if (ch === '`') {
			const end = command.indexOf('`', i + 1);
			const stop = end === -1 ? command.length : end;
			nested.push(command.slice(i + 1, stop));
			word += command.slice(i, stop + 1);
			inWord = true;
			i = stop + 1;
			continue;
		}
		if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '(' || ch === ')') {
			endSegment();
			i++;
			continue;
		}
		if (ch === ' ' || ch === '\t' || ch === '\r') {
			endWord();
			i++;
			continue;
		}
		word += ch;
		inWord = true;
		i++;
	}
	endSegment();

	if (depth < 4) {
		for (const body of nested) segments.push(...parseSegments(body, depth + 1));
		for (const seg of segments.slice()) {
			const { cmd, args } = commandOf(seg);
			if (SHELLS.has(cmd)) {
				const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
				if (c !== -1 && args[c + 1]) segments.push(...parseSegments(args[c + 1], depth + 1));
			} else if (cmd === 'eval' && args.length) {
				segments.push(...parseSegments(args.join(' '), depth + 1));
			}
		}
	}
	return segments;
}

/** The command a segment runs (basename, wrappers and env assignments skipped) and its args. */
export function commandOf(words) {
	let i = 0;
	while (i < words.length) {
		const w = words[i];
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
			i++;
			continue;
		}
		const base = path.basename(w);
		if (WRAPPERS.has(base)) {
			i++;
			while (
				i < words.length &&
				(words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))
			)
				i++;
			if (base === 'timeout' && i < words.length && /^\d/.test(words[i])) i++;
			continue;
		}
		return { cmd: base, args: words.slice(i + 1) };
	}
	return { cmd: '', args: [] };
}

const positionals = (args) => args.filter((a) => !a.startsWith('-'));

// gh flags that take a separate value (anywhere: gh accepts `-R x` before or after `pr`).
const GH_VALUE_FLAGS = new Set(['-R', '--repo', '--hostname']);
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs']);
const MERGE_API_RE = /pulls\/[^/\s]+\/merge\b|mergePullRequest/;

/** gh's subcommand words, with flags and the values of value-taking flags skipped. */
function ghPositionals(args) {
	const pos = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (GH_VALUE_FLAGS.has(a)) i++;
		else if (!a.startsWith('-')) pos.push(a);
	}
	return pos;
}

function isPrMerge(cmd, args) {
	if (cmd === 'gh') {
		const pos = ghPositionals(args);
		if (pos[0] === 'pr' && pos[1] === 'merge') return true;
		if (pos[0] === 'api') return args.some((a) => MERGE_API_RE.test(a));
		return false;
	}
	if (HTTP_CLIENTS.has(cmd)) return args.some((a) => MERGE_API_RE.test(a));
	return false;
}

const isCoordinatorDoc = (p) => COORDINATOR_DOC_RE.test(String(p).replace(/\\/g, '/'));
const COORDINATOR_DOC_NAME_RE = /^(?:HANDOFF|STATUS|CHANGELOG)\.md$/;
const isDocsDevDir = (p) => /(?:^|\/)docs\/dev\/?$/.test(String(p).replace(/\\/g, '/'));

/** True when a segment writes HANDOFF/STATUS/CHANGELOG via `>`/`>>`, tee, sed -i, cp or mv. */
function writesCoordinatorDoc(words, cmd, args) {
	// Redirection targets: `> f`, `>> f`, `>f`, `2>f`, `1>>f`.
	for (let i = 0; i < words.length; i++) {
		const m = /^\d*>>?(.*)$/.exec(words[i]);
		if (!m) continue;
		const target = m[1] || words[i + 1];
		if (target && isCoordinatorDoc(target)) return true;
	}
	// Command arguments without redirections (`< f`, `> f`, `2>>f`, `<<EOF`) and their targets.
	const plain = [];
	for (let i = 0; i < args.length; i++) {
		const r = /^\d*(?:<<?|>>?)(.*)$/.exec(args[i]);
		if (!r) plain.push(args[i]);
		else if (!r[1]) i++;
	}
	const pos = plain.filter((a) => !a.startsWith('-'));
	if (cmd === 'tee') return pos.some(isCoordinatorDoc);
	if (cmd === 'sed') {
		const inPlace = args.some((a) => /^-[A-Za-z]*i/.test(a) || a.startsWith('--in-place'));
		return inPlace && pos.some(isCoordinatorDoc);
	}
	if (cmd === 'cp' || cmd === 'mv') {
		const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
		const tEq = args.find((a) => a.startsWith('--target-directory='));
		const dest = tEq
			? tEq.slice('--target-directory='.length)
			: t !== -1
				? args[t + 1]
				: pos[pos.length - 1];
		const sources = t !== -1 || tEq ? pos.filter((a) => a !== dest) : pos.slice(0, -1);
		if (!dest) return false;
		if (isCoordinatorDoc(dest)) return true;
		return (
			isDocsDevDir(dest) && sources.some((s) => COORDINATOR_DOC_NAME_RE.test(path.basename(s)))
		);
	}
	return false;
}

function isUnraidSsh(cmd, args) {
	if (!SSH_LIKE.has(cmd)) return false;
	return args.some((a) => /^(?:[^@\s/]+@)?unraid(?::.*)?$/i.test(a));
}

function isTokenRead(cmd, args) {
	if (cmd !== 'security') return false;
	return args.includes('find-generic-password') && args.some((a) => /tmt-deployer/.test(a));
}

/**
 * Finds the first coordinator-only action in a Bash command.
 * @returns {string | null} a short label, or null
 */
export function coordinatorOnlyAction(command) {
	if (typeof command !== 'string' || !command) return null;
	if (DEPLOYER_HOOK_RE.test(command)) return 'a test-copy deployer hook';
	if (/\bsecurity\b[^\n;&|]*\bfind-generic-password\b[^\n;&|]*tmt-deployer/.test(command))
		return 'reading the deployer token';
	for (const seg of parseSegments(command)) {
		const { cmd, args } = commandOf(seg);
		if (isPrMerge(cmd, args)) return 'merging a pull request';
		if (isUnraidSsh(cmd, args)) return 'connecting to Unraid';
		if (isTokenRead(cmd, args)) return 'reading the deployer token';
		if (writesCoordinatorDoc(seg, cmd, args)) return 'editing HANDOFF/STATUS/CHANGELOG';
	}
	return null;
}

/**
 * Recognises `node …/coordinator.mjs claim|release|status …` in a Bash command.
 * @returns {{ action: 'claim' | 'release' | 'status', thread: string | null, force: boolean } | null}
 */
export function parseCoordinatorCommand(command) {
	if (typeof command !== 'string' || !command.includes(SCRIPT_NAME)) return null;
	for (const seg of parseSegments(command)) {
		const { cmd, args } = commandOf(seg);
		if (cmd !== 'node' && !path.basename(cmd).startsWith(SCRIPT_NAME)) continue;
		const rest = cmd === 'node' ? args : [cmd, ...args];
		const s = rest.findIndex((a) => path.basename(a) === SCRIPT_NAME);
		if (s === -1) continue;
		const after = rest.slice(s + 1);
		const force = after.includes('--force');
		const pos = positionals(after);
		const action = pos[0];
		if (action !== 'claim' && action !== 'release' && action !== 'status') continue;
		const thread = action === 'claim' && pos.length > 1 ? pos.slice(1).join(' ') : null;
		return { action, thread, force };
	}
	return null;
}

// ---------------------------------------------------------------- hook logic

export const blockReason = (thread) =>
	`A coordinator is active (thread "${thread}"). This session is a facilitator: send your ` +
	`report or request to that thread with t3_thread_send (find it with t3_thread_search), ` +
	`and let it merge, deploy and edit HANDOFF/STATUS.`;

const malformedReason = (file, error) =>
	`The coordinator state file ${file} is malformed (${error}), so coordinator-only actions ` +
	`are blocked. The coordinator fixes it by claiming again with ` +
	`\`node .claude/hooks/coordinator.mjs claim "<thread title>" --force\`, or clears it with ` +
	`\`node .claude/hooks/coordinator.mjs release --force\` (use --force only on the maintainer's word).`;

const COMPOUND_REASON =
	'Run the coordinator command on its own: `node .claude/hooks/coordinator.mjs ' +
	'claim|release|status …` cannot be chained with other commands (&&, ;, |, $(…)).';

const deny = (reason) => ({
	hookSpecificOutput: {
		hookEventName: 'PreToolUse',
		permissionDecision: 'deny',
		permissionDecisionReason: reason
	}
});

/** Handles a `claim` / `release` command; writes or removes the state file. */
function handleCoordinatorCommand(parsed, input, file, now) {
	const current = readState(file);
	const sessionId = input.session_id;
	if (parsed.action === 'status') return null;
	if (typeof sessionId !== 'string' || !sessionId)
		return deny('Cannot record the coordinator claim: the hook input has no session_id.');
	const holderThread = current.kind === 'ok' ? current.state.thread : null;
	const heldByOther = current.kind === 'ok' && current.state.sessionId !== sessionId;

	if (parsed.action === 'claim') {
		if (!parsed.thread || !parsed.thread.trim())
			return deny('Usage: node .claude/hooks/coordinator.mjs claim "<T3 thread title>" [--force]');
		if (current.kind === 'malformed' && !parsed.force)
			return deny(malformedReason(file, current.error));
		if (heldByOther && !parsed.force)
			return deny(
				`Another session is the coordinator (thread "${holderThread}", since ` +
					`${current.state.since}). Only the maintainer can hand the role over: add --force ` +
					`only when the maintainer said so in this session.`
			);
		const since =
			current.kind === 'ok' && !heldByOther && current.state.since
				? current.state.since
				: now.toISOString();
		writeState(file, { sessionId, thread: parsed.thread.trim(), since });
		return null;
	}

	// release
	if (current.kind === 'none') return null;
	if (!parsed.force && (current.kind === 'malformed' || heldByOther))
		return deny(
			current.kind === 'malformed'
				? malformedReason(file, current.error)
				: `Only the coordinator (thread "${holderThread}") can release the role. Use --force ` +
						`only when the maintainer said so in this session.`
		);
	fs.rmSync(file, { force: true });
	return null;
}

/**
 * PreToolUse decision. Returns the JSON object to print, or null for "no decision".
 * @param {{ session_id?: string, tool_name?: string, tool_input?: any, cwd?: string }} input
 */
export function preToolUse(input, { file, now = new Date() } = {}) {
	const tool = input.tool_name || '';
	const toolInput = input.tool_input || {};
	// Resolved only when needed: most tool calls never touch git or the state file.
	const stateFile = () => file || statePath(input.cwd || process.cwd());

	if (tool === 'Bash') {
		const parsed = parseCoordinatorCommand(toolInput.command);
		if (parsed) {
			// Only a lone coordinator command is handled; anything chained to it would skip
			// the coordinator-only check below.
			if (parseSegments(toolInput.command).length !== 1) return deny(COMPOUND_REASON);
			return handleCoordinatorCommand(parsed, input, stateFile(), now);
		}
	}

	let label = null;
	if (tool === 'Bash') label = coordinatorOnlyAction(toolInput.command);
	else if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') {
		const p = String(toolInput.file_path || '').replace(/\\/g, '/');
		if (COORDINATOR_DOC_RE.test(p)) label = 'editing HANDOFF/STATUS/CHANGELOG';
	} else if (/merge_pull_request$|pull_request_merge$/.test(tool)) {
		label = 'merging a pull request';
	}
	if (!label) return null;

	const resolved = stateFile();
	const current = readState(resolved);
	if (current.kind === 'none') return null;
	if (current.kind === 'malformed') return deny(malformedReason(resolved, current.error));
	if (current.state.sessionId === input.session_id) return null;
	return deny(blockReason(current.state.thread));
}

/** SessionStart output, or null when there is nothing to say. */
export function sessionStart(input, { file } = {}) {
	const stateFile = file || statePath(input.cwd || process.cwd());
	const current = readState(stateFile);
	let text = null;
	if (current.kind === 'malformed') {
		text =
			`The coordinator state file is malformed (${current.error}); coordinator-only actions ` +
			`(merging, deploying, editing HANDOFF/STATUS) are blocked until the coordinator claims ` +
			`again with --force or releases it.`;
	} else if (current.kind === 'ok') {
		const { thread, since, sessionId } = current.state;
		text =
			sessionId === input.session_id
				? `You are the coordinator (thread "${thread}").`
				: `Coordinator active: thread "${thread}" (since ${since}). You are a facilitator for one ` +
					`task: before merging, deploying or editing HANDOFF/STATUS, check in with that thread ` +
					`(t3_thread_search by title, then t3_thread_send with your task, repo and branch). ` +
					`The coordinator merges every pull request.`;
	}
	if (!text) return null;
	return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}

// ---------------------------------------------------------------- entry points

function readStdin() {
	try {
		return fs.readFileSync(0, 'utf8');
	} catch {
		return '';
	}
}

function runHook(kind) {
	try {
		const input = JSON.parse(readStdin() || '{}');
		const out = kind === 'session-start' ? sessionStart(input) : preToolUse(input);
		if (out) process.stdout.write(JSON.stringify(out) + '\n');
	} catch (err) {
		// Fail open: an internal error must not block the session.
		process.stderr.write(`coordinator hook: ${err && err.message}\n`);
	}
	process.exit(0);
}

function runCli(argv) {
	const [action] = argv;
	const file = statePath();
	const current = readState(file);
	const describe = () => {
		if (current.kind === 'none') return 'No coordinator is active (no state file).';
		if (current.kind === 'malformed') return `State file ${file} is malformed: ${current.error}.`;
		const { thread, since, sessionId } = current.state;
		return `Coordinator: thread "${thread}", since ${since}, session ${sessionId.slice(0, 8)}…`;
	};
	if (action === 'status') {
		console.log(describe());
		console.log(`State file: ${file}`);
		return 0;
	}
	if (action === 'claim' || action === 'release') {
		// The PreToolUse hook has already written or removed the file by now.
		console.log(describe());
		if (action === 'claim' && current.kind !== 'ok') {
			console.error(
				'The claim is recorded by the PreToolUse hook in .claude/settings.json; run this ' +
					'command through Claude Code with the project hooks active.'
			);
			return 1;
		}
		return 0;
	}
	console.error(
		'Usage: node .claude/hooks/coordinator.mjs claim "<thread title>" [--force] | release [--force] | status'
	);
	return 2;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const argv = process.argv.slice(2);
	if (argv[0] === 'hook') runHook(argv[1]);
	else process.exit(runCli(argv));
}
