/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const {
	buildRpcPayload,
	candidateCliPaths,
	callDaemon,
	resolveCliPath,
} = require('./daemonBridge.js');

test('buildRpcPayload formats unit and parameterized IpcRequest variants', () => {
	assert.deepEqual(buildRpcPayload('Ping'), { action: 'Ping' });
	assert.deepEqual(buildRpcPayload('AnalyzeChangeImpact', { file_path: 'src/main.rs' }), {
		action: 'AnalyzeChangeImpact',
		params: { file_path: 'src/main.rs' },
	});
	assert.throws(() => buildRpcPayload(''), /RPC action is required/);
});

test('resolveCliPath checks configured and workspace candidates before PATH fallback', () => {
	const workspaceRoot = path.join('C:', 'repo');
	const expected = path.join(workspaceRoot, 'rust', 'target', 'debug', 'aether-cli.exe');
	const candidates = candidateCliPaths({ platform: 'win32', workspaceRoots: [workspaceRoot] });
	assert.ok(candidates.includes(expected));
	assert.equal(
		resolveCliPath({ platform: 'win32', workspaceRoots: [workspaceRoot], existsSync: p => p === expected }),
		expected,
	);
	assert.equal(
		resolveCliPath({ platform: 'win32', workspaceRoots: [workspaceRoot], existsSync: () => false }),
		'aether-cli.exe',
	);
});

test('callDaemon parses JSON RPC responses and handles missing binary cleanly', async () => {
	const successSpawn = (bin, args) => {
		assert.deepEqual(args, ['rpc', '--spawn']);
		const child = new EventEmitter();
		child.stdout = new EventEmitter();
		child.stderr = new EventEmitter();
		let written = '';
		child.stdin = {
			end(chunk) {
				written = chunk;
				queueMicrotask(() => {
					assert.deepEqual(JSON.parse(written), { action: 'ListModels' });
					child.stdout.emit('data', JSON.stringify({ success: true, data: { models: [{ id: 'ollama/llama3' }] } }));
					child.emit('close', 0);
				});
			},
		};
		return child;
	};

	const okRes = await callDaemon('ListModels', undefined, {
		cliPath: 'custom-aether-cli',
		existsSync: p => p === 'custom-aether-cli',
		spawnFn: successSpawn,
	});
	assert.equal(okRes.ok, true);
	assert.equal(okRes.data.models[0].id, 'ollama/llama3');

	const missingSpawn = () => {
		const child = new EventEmitter();
		child.stdout = new EventEmitter();
		child.stderr = new EventEmitter();
		child.stdin = { end() {} };
		queueMicrotask(() => child.emit('error', Object.assign(new Error('not found'), { code: 'ENOENT' })));
		return child;
	};

	const errRes = await callDaemon('Ping', undefined, { existsSync: () => false, spawnFn: missingSpawn });
	assert.equal(errRes.ok, false);
	assert.equal(errRes.unavailable, true);

	const abortController = new AbortController();
	abortController.abort();
	const abortedRes = await callDaemon('Ping', undefined, { signal: abortController.signal });
	assert.equal(abortedRes.ok, false);
	assert.match(abortedRes.error, /aborted/i);
});
