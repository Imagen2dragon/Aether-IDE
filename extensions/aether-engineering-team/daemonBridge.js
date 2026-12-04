/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function cliBinaryName(platform = process.platform) {
	return platform === 'win32' ? 'aether-cli.exe' : 'aether-cli';
}

function candidateCliPaths(options = {}) {
	const binary = cliBinaryName(options.platform);
	const candidates = [];
	const pushUnique = candidate => {
		if (typeof candidate === 'string' && candidate.trim() && !candidates.includes(candidate.trim())) {
			candidates.push(candidate.trim());
		}
	};

	pushUnique(options.cliPath);
	pushUnique(process.env.AETHER_CLI_PATH);

	if (options.extensionPath) {
		pushUnique(path.join(options.extensionPath, 'bin', binary));
		pushUnique(path.resolve(options.extensionPath, '..', '..', '..', 'rust', 'target', 'release', binary));
		pushUnique(path.resolve(options.extensionPath, '..', '..', '..', 'rust', 'target', 'debug', binary));
	}

	if (options.execPath) {
		const appDir = path.dirname(options.execPath);
		pushUnique(path.join(appDir, 'bin', binary));
		pushUnique(path.join(appDir, 'resources', 'bin', binary));
	}

	for (const root of options.workspaceRoots || []) {
		pushUnique(path.join(root, 'rust', 'target', 'release', binary));
		pushUnique(path.join(root, 'rust', 'target', 'debug', binary));
		pushUnique(path.join(root, 'bin', binary));
	}

	if (options.platform === 'win32' && process.env.LOCALAPPDATA) {
		pushUnique(path.join(process.env.LOCALAPPDATA, 'Programs', 'AetherIDE', 'bin', binary));
	}

	return candidates;
}

function resolveCliPath(options = {}) {
	const exists = options.existsSync || fs.existsSync;
	for (const candidate of candidateCliPaths(options)) {
		if (exists(candidate)) {
			return candidate;
		}
	}
	return cliBinaryName(options.platform);
}

function buildRpcPayload(action, params) {
	if (!action || typeof action !== 'string') {
		throw new Error('RPC action is required');
	}
	if (params === undefined || params === null) {
		return { action };
	}
	return { action, params };
}

async function callDaemon(action, params, options = {}) {
	const cliPath = resolveCliPath(options);
	const spawnFn = options.spawnFn || spawn;
	const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15000;
	const args = ['rpc', ...(options.spawnDaemon === false ? [] : ['--spawn'])];
	const payload = JSON.stringify(buildRpcPayload(action, params));

	return new Promise(resolve => {
		let stdout = '';
		let stderr = '';
		let settled = false;
		let child;
		let onAbort;
		const cleanup = () => {
			if (onAbort && options.signal) {
				options.signal.removeEventListener('abort', onAbort);
			}
		};
		const finish = result => {
			if (!settled) {
				settled = true;
				cleanup();
				resolve(result);
			}
		};

		if (options.signal?.aborted) {
			finish({ ok: false, unavailable: false, cliPath, error: 'Request aborted' });
			return;
		}

		try {
			child = spawnFn(cliPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
		} catch (error) {
			finish({ ok: false, unavailable: error?.code === 'ENOENT', cliPath, error: error.message });
			return;
		}

		const timer = setTimeout(() => {
			try {
				child.kill();
			} catch {
				// Best-effort process cleanup on timeout.
			}
			finish({ ok: false, unavailable: false, cliPath, error: `Aether daemon RPC "${action}" timed out after ${timeoutMs}ms` });
		}, timeoutMs);

		if (options.signal) {
			onAbort = () => {
				clearTimeout(timer);
				try {
					child.kill();
				} catch {
					// Best-effort process cleanup on abort.
				}
				finish({ ok: false, unavailable: false, cliPath, error: 'Request aborted' });
			};
			options.signal.addEventListener('abort', onAbort, { once: true });
		}

		child.stdout?.on('data', chunk => {
			stdout += String(chunk);
		});
		child.stderr?.on('data', chunk => {
			stderr += String(chunk);
		});
		child.on('error', error => {
			clearTimeout(timer);
			finish({
				ok: false,
				unavailable: error?.code === 'ENOENT',
				cliPath,
				error: error?.code === 'ENOENT' ? `aether-cli not found (${cliPath})` : error.message,
			});
		});
		child.on('close', code => {
			clearTimeout(timer);
			const trimmed = stdout.trim();
			if (trimmed) {
				try {
					const parsed = JSON.parse(trimmed);
					if (parsed && typeof parsed.success === 'boolean') {
						finish(parsed.success
							? { ok: true, cliPath, data: parsed.data ?? {} }
							: { ok: false, unavailable: false, cliPath, error: parsed.error || `RPC "${action}" failed` });
						return;
					}
				} catch {
					// Fall through to raw exit diagnostics if stdout is non-JSON.
				}
			}
			finish({
				ok: false,
				unavailable: false,
				cliPath,
				error: stderr.trim() || trimmed || `aether-cli exited with code ${code}`,
			});
		});

		try {
			child.stdin?.end(payload);
		} catch (error) {
			clearTimeout(timer);
			finish({ ok: false, unavailable: false, cliPath, error: error.message });
		}
	});
}

module.exports = {
	buildRpcPayload,
	candidateCliPaths,
	callDaemon,
	cliBinaryName,
	resolveCliPath,
};
