/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
const { randomUUID } = require('node:crypto');
const vscode = require('vscode');
const { callDaemon } = require('./daemonBridge.js');

const storageKey = 'aether.team.cards';
const stages = ['Plan', 'Implement', 'Verify', 'Review'];

function mapSpecialistToDaemonRole(roleName) {
	const lower = String(roleName || '').toLowerCase();
	if (lower.includes('architect')) return 'architect';
	if (lower.includes('frontend')) return 'frontend';
	if (lower.includes('backend')) return 'backend';
	if (lower.includes('database')) return 'database';
	if (lower.includes('mobile')) return 'mobile';
	if (lower.includes('system') || lower.includes('rust')) return 'systems';
	if (lower.includes('debug')) return 'debugging';
	if (lower.includes('test')) return 'testing';
	if (lower.includes('security')) return 'security';
	if (lower.includes('review')) return 'reviewer';
	if (lower.includes('devops')) return 'devops';
	if (lower.includes('research')) return 'researcher';
	if (lower.includes('doc')) return 'documentation';
	if (lower.includes('perf')) return 'performance';
	return 'architect';
}

async function readRoles(extension) {
	const roles = new Map();
	for (const entry of extension.packageJSON.contributes.chatAgents) {
		if (!/^\.\/agents\/[a-z]+\.agent\.md$/.test(entry.path)) {
			continue;
		}
		const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extension.extensionUri, entry.path));
		const match = new TextDecoder().decode(bytes).match(/^---\r?\nname: Aether (.+)\r?\ndescription: (.+)\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
		if (match) {
			roles.set(match[1].trim(), { description: match[2].trim(), instructions: match[3].trim() });
		}
	}
	return roles;
}

function activate(context) {
	const output = vscode.window.createOutputChannel('Aether Project Brain');
	context.subscriptions.push(output);

	const daemonRequest = (action, params, extra = {}) => callDaemon(action, params, {
		cliPath: vscode.workspace.getConfiguration('aether').get('cliPath') || undefined,
		extensionPath: context.extensionPath,
		execPath: process.execPath,
		workspaceRoots: (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.fsPath),
		...extra,
	});

	const requireTrustedWorkspace = () => {
		const folder = vscode.workspace.workspaceFolders?.[0];
		if (!folder) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Open a workspace folder first.'));
			return undefined;
		}
		if (!vscode.workspace.isTrusted) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Trust this workspace before running the Aether Rust daemon on it.'));
			return undefined;
		}
		return folder.uri.fsPath;
	};

	const roleDefinitions = readRoles(context.extension).catch(error => {
		console.error('Unable to load Aether specialist definitions', error);
		return new Map();
	});
	let panel;
	let updates = Promise.resolve();
	const load = () => context.workspaceState.get(storageKey, []);
	const draft = (role, text = '') => vscode.commands.executeCommand('aether.assistant.prepareDraft', { role, text });

	context.subscriptions.push(vscode.commands.registerCommand('aether.brain.indexWorkspace', async () => {
		const root = requireTrustedWorkspace();
		if (!root) {
			return;
		}
		output.show(true);
		output.appendLine(`[Project Brain] Indexing workspace: ${root}`);
		const idxRes = await daemonRequest('IndexWorkspace', { workspace_path: root });
		if (!idxRes.ok) {
			output.appendLine(`[Project Brain] Index failed: ${idxRes.error}`);
			void vscode.window.showErrorMessage(vscode.l10n.t('Aether Project Brain index failed: {0}', idxRes.error));
			return;
		}
		const graphRes = await daemonRequest('QueryProjectGraph', { workspace_path: root });
		const files = idxRes.data?.files_scanned ?? 0;
		const symbols = idxRes.data?.total_symbols ?? 0;
		const nodes = graphRes.ok && Array.isArray(graphRes.data?.nodes) ? graphRes.data.nodes.length : 0;
		const edges = graphRes.ok && Array.isArray(graphRes.data?.edges) ? graphRes.data.edges.length : 0;
		output.appendLine(`[Project Brain] Indexed ${files} file(s), ${symbols} symbol(s), ${nodes} graph node(s), ${edges} edge(s).`);
		void vscode.window.showInformationMessage(vscode.l10n.t('Aether indexed {0} file(s) and {1} symbol(s).', files, symbols));
	}));

	context.subscriptions.push(vscode.commands.registerCommand('aether.brain.impactRadar', async () => {
		const root = requireTrustedWorkspace();
		if (!root) {
			return;
		}
		const filePath = vscode.window.activeTextEditor?.document?.uri?.fsPath;
		if (!filePath) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Open a file in the editor to run Change Impact Radar.'));
			return;
		}
		output.show(true);
		output.appendLine(`[Impact Radar] Analyzing: ${filePath}`);
		await daemonRequest('QueryProjectGraph', { workspace_path: root });
		const impactRes = await daemonRequest('AnalyzeChangeImpact', { file_path: filePath });
		if (!impactRes.ok) {
			output.appendLine(`[Impact Radar] Failed: ${impactRes.error}`);
			void vscode.window.showErrorMessage(vscode.l10n.t('Change Impact Radar failed: {0}', impactRes.error));
			return;
		}
		output.appendLine(JSON.stringify(impactRes.data, null, 2));
		const impacted = Array.isArray(impactRes.data?.impacted_nodes) ? impactRes.data.impacted_nodes.length : 0;
		void vscode.window.showInformationMessage(vscode.l10n.t('Change Impact Radar found {0} potentially affected node(s). See Aether Project Brain output.', impacted));
	}));

	context.subscriptions.push(vscode.commands.registerCommand('aether.doctor.run', async () => {
		output.show(true);
		output.appendLine('[Environment Doctor] Checking local toolchains via Rust core...');
		const res = await daemonRequest('RunDoctorCheck');
		if (!res.ok) {
			output.appendLine(`[Environment Doctor] Failed: ${res.error}`);
			void vscode.window.showErrorMessage(vscode.l10n.t('Aether Doctor failed: {0}', res.error));
			return;
		}
		for (const item of res.data?.diagnostics || []) {
			output.appendLine(`- [${item.status}] ${item.name}: ${item.details}`);
			if (item.remediation) {
				output.appendLine(`  Fix: ${item.remediation}`);
			}
		}
		void vscode.window.showInformationMessage(res.data?.all_healthy
			? vscode.l10n.t('Aether Environment Doctor: all toolchains healthy.')
			: vscode.l10n.t('Aether Environment Doctor found warnings. See Aether Project Brain output.'));
	}));

	context.subscriptions.push(vscode.window.registerTreeDataProvider('aether.team.specialists', {
		getChildren: async () => [{ board: true }, ...[...(await roleDefinitions)].map(([role, definition]) => ({ role, ...definition }))],
		getTreeItem: entry => {
			const label = entry.board ? vscode.l10n.t('Open Engineering Board') : entry.role;
			const item = new vscode.TreeItem(label);
			item.iconPath = new vscode.ThemeIcon(entry.board ? 'tasklist' : 'person');
			item.tooltip = entry.description;
			item.command = entry.board
				? { command: 'aether.team.open', title: label }
				: { command: 'aether.assistant.prepareDraft', title: label, arguments: [{ role: entry.role }] };
			return item;
		}
	}));

	context.subscriptions.push(vscode.commands.registerCommand('aether.team.open', () => {
		if (panel) {
			panel.reveal();
			return;
		}
		const current = panel = vscode.window.createWebviewPanel('aether.engineeringBoard', vscode.l10n.t('Engineering Board'), vscode.ViewColumn.Active, {
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [context.extensionUri]
		});
		const sendState = async () => current.webview.postMessage({
			type: 'state', cards: load(), stages, roles: [...(await roleDefinitions).keys()], hasWorkspace: Boolean(vscode.workspace.workspaceFolders?.length), isTrusted: vscode.workspace.isTrusted
		});
		const subscriptions = [vscode.workspace.onDidChangeWorkspaceFolders(() => void sendState())];
		subscriptions.push(current.webview.onDidReceiveMessage(message => {
			updates = updates.then(async () => {
				if (panel !== current || !message) {
					return;
				}
				if (message.type === 'ready') {
					await sendState();
					return;
				}
				if (!vscode.workspace.workspaceFolders?.length) {
					return;
				}
				const cards = load();
				const card = cards.find(item => item.id === message.id);
				switch (message.type) {
					case 'create': {
						const title = typeof message.title === 'string' ? message.title.trim() : '';
						const notes = typeof message.notes === 'string' ? message.notes.trim() : '';
						if (cards.length >= 100 || !title || title.length > 100 || notes.length > 1000 || !(await roleDefinitions).has(message.role)) {
							throw new Error(vscode.l10n.t('Could not add the task. Confirm its fields and keep the board under 100 tasks.'));
						}
						await context.workspaceState.update(storageKey, [...cards, { id: randomUUID(), title, notes, role: message.role, stage: stages[0] }]);
						break;
					}
					case 'move':
						if (card && stages.includes(message.stage)) {
							await context.workspaceState.update(storageKey, cards.map(item => item === card ? { ...item, stage: message.stage } : item));
						}
						break;
					case 'draft':
						if (card) {
							await draft(card.role, [card.title, card.notes].filter(Boolean).join('\n\n'));
						}
						break;
					case 'remove':
						if (card) {
							const remove = vscode.l10n.t('Remove Task');
							const picked = await vscode.window.showWarningMessage(vscode.l10n.t('Remove “{0}” from the board?', card.title), { modal: true }, remove);
							if (picked === remove) {
								await context.workspaceState.update(storageKey, cards.filter(item => item !== card));
							}
						}
						break;
					case 'daemonRun': {
						if (!card) {
							break;
						}
						if (!vscode.workspace.isTrusted) {
							throw new Error(vscode.l10n.t('Trust this workspace before running Rust agents.'));
						}
						const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
						const res = await daemonRequest('CreateAgentTask', {
							role: mapSpecialistToDaemonRole(card.role),
							objective: [card.title, card.notes].filter(Boolean).join('\n\n'),
							autonomy_mode: 'assist',
							workspace_path: workspacePath,
						});
						if (!res.ok) {
							throw new Error(res.error);
						}
						const task = res.data || {};
						await context.workspaceState.update(storageKey, cards.map(item => item === card ? {
							...item,
							daemonTaskId: task.task_id,
							daemonStatus: task.status,
							daemonSteps: Array.isArray(task.steps) ? task.steps.length : 0,
						} : item));
						break;
					}
					case 'daemonRefresh':
					case 'daemonApprove':
					case 'daemonCancel': {
						if (!card?.daemonTaskId) {
							break;
						}
						const action = message.type === 'daemonRefresh'
							? 'GetAgentTask'
							: message.type === 'daemonApprove'
								? 'ApproveAgentStep'
								: 'CancelAgentTask';
						const params = action === 'ApproveAgentStep'
							? { task_id: card.daemonTaskId, step_id: String(Math.max(0, (card.daemonSteps || 1) - 1)) }
							: { task_id: card.daemonTaskId };
						const res = await daemonRequest(action, params);
						if (!res.ok) {
							throw new Error(res.error);
						}
						const task = res.data || {};
						await context.workspaceState.update(storageKey, cards.map(item => item === card ? {
							...item,
							daemonStatus: task.status || item.daemonStatus,
							daemonSteps: Array.isArray(task.steps) ? task.steps.length : item.daemonSteps,
						} : item));
						break;
					}
				}
				await sendState();
			}).catch(error => {
				void current.webview.postMessage({ type: 'error', message: error.message });
			});
		}));
		current.onDidDispose(() => {
			panel = undefined;
			subscriptions.forEach(subscription => subscription.dispose());
		});
		const resource = name => current.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, name));
		current.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${current.webview.cspSource}; script-src ${current.webview.cspSource}">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${resource('board.css')}">
<title>Engineering Board</title></head><body><main>
<header><h1>Engineering Board</h1><p>Track tasks in this workspace. Prepare a draft to ask a specialist in Aether Assistant.</p></header>
<form id="task"><label>Task<input id="title" maxlength="100" required></label><label>Specialist<select id="role" required></select></label>
<label class="notes">Task notes<textarea id="notes" maxlength="1000" rows="2"></textarea></label><button id="add" type="submit" disabled>Add Task</button></form>
<p id="status" role="status"></p><div id="board" aria-label="Task stages"></div>
</main><script src="${resource('board.js')}"></script></body></html>`;
	}));
	return { roles: roleDefinitions, daemonRequest };
}

module.exports = { activate };
