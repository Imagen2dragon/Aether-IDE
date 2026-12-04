/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
(() => {
	const host = acquireVsCodeApi();
	const form = document.getElementById('task');
	const add = document.getElementById('add');
	const role = document.getElementById('role');
	const title = document.getElementById('title');
	const notes = document.getElementById('notes');
	const board = document.getElementById('board');
	const status = document.getElementById('status');
	let creating = false;

	function element(tag, text, className) {
		const node = document.createElement(tag);
		node.textContent = text;
		if (className) {
			node.className = className;
		}
		return node;
	}

	function renderCard(card, stages, canRunRust) {
		const article = element('article', '', 'card');
		article.append(element('h3', card.title), element('p', card.role, 'specialist'));
		if (card.notes) {
			article.append(element('p', card.notes, 'task-notes'));
		}
		if (card.daemonTaskId) {
			article.append(element('p', `Rust Task ${card.daemonTaskId.slice(0, 14)}… · ${card.daemonStatus || 'Pending'} (${card.daemonSteps || 0} steps)`, 'daemon-meta'));
		}
		const stage = element('select', '', 'stage');
		stage.setAttribute('aria-label', `Stage for ${card.title}`);
		stage.dataset.taskId = card.id;
		stage.replaceChildren(...stages.map(value => new Option(value, value)));
		stage.value = card.stage;
		stage.addEventListener('change', () => host.postMessage({ type: 'move', id: card.id, stage: stage.value }));
		const draft = element('button', 'Prepare Draft', 'draft');
		draft.setAttribute('aria-label', `Prepare draft for ${card.title}`);
		draft.addEventListener('click', () => host.postMessage({ type: 'draft', id: card.id }));
		const actions = element('div', '', 'card-actions');
		actions.append(stage, draft);
		if (!card.daemonTaskId) {
			const runRust = element('button', 'Run in Rust Agent', 'rust-action');
			runRust.disabled = !canRunRust;
			runRust.title = canRunRust ? 'Execute task in Rust AgentOrchestrator' : 'Trust workspace to run Rust agents';
			runRust.addEventListener('click', () => host.postMessage({ type: 'daemonRun', id: card.id }));
			actions.append(runRust);
		} else {
			const refreshRust = element('button', 'Refresh Status', 'rust-action');
			refreshRust.addEventListener('click', () => host.postMessage({ type: 'daemonRefresh', id: card.id }));
			actions.append(refreshRust);
			if (card.daemonStatus === 'WaitingForApproval') {
				const approveRust = element('button', 'Approve Step', 'rust-action');
				approveRust.addEventListener('click', () => host.postMessage({ type: 'daemonApprove', id: card.id }));
				actions.append(approveRust);
			}
			if (card.daemonStatus !== 'Completed' && card.daemonStatus !== 'Cancelled' && card.daemonStatus !== 'Failed') {
				const cancelRust = element('button', 'Cancel Rust Task', 'remove');
				cancelRust.addEventListener('click', () => host.postMessage({ type: 'daemonCancel', id: card.id }));
				actions.append(cancelRust);
			}
		}
		const remove = element('button', 'Remove', 'remove');
		remove.setAttribute('aria-label', `Remove ${card.title}`);
		remove.addEventListener('click', () => host.postMessage({ type: 'remove', id: card.id }));
		actions.append(remove);
		article.append(actions);
		return article;
	}

	form.addEventListener('submit', event => {
		event.preventDefault();
		if (add.disabled || !title.value.trim()) {
			return;
		}
		creating = true;
		add.disabled = true;
		host.postMessage({ type: 'create', title: title.value, role: role.value, notes: notes.value });
	});
	window.addEventListener('message', ({ data }) => {
		if (data.type === 'error') {
			creating = false;
			add.disabled = !role.value;
			status.textContent = data.message;
			return;
		}
		if (data.type !== 'state') {
			return;
		}
		const focusedId = document.activeElement?.dataset.taskId;
		const selectedRole = role.value;
		role.replaceChildren(...data.roles.map(name => new Option(name, name)));
		if (data.roles.includes(selectedRole)) {
			role.value = selectedRole;
		}
		add.disabled = !data.hasWorkspace || !data.roles.length;
		status.textContent = !data.hasWorkspace ? 'Open a folder or workspace to create tasks.' :
			!data.roles.length ? 'Specialists could not be loaded.' : '';
		board.replaceChildren(...data.stages.map(name => {
			const lane = element('section', '', 'lane');
			const cards = data.cards.filter(card => card.stage === name);
			lane.append(element('h2', `${name} (${cards.length})`), ...cards.map(card => renderCard(card, data.stages, Boolean(data.hasWorkspace && data.isTrusted))));
			return lane;
		}));
		if (focusedId) {
			[...board.querySelectorAll('select.stage')].find(select => select.dataset.taskId === focusedId)?.focus();
		}
		if (creating) {
			creating = false;
			title.value = '';
			notes.value = '';
			title.focus();
			status.textContent = 'Task added to Plan.';
		}
	});
	host.postMessage({ type: 'ready' });
})();
