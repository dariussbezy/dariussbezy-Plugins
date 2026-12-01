import { api, esc, icon, pluginsById, ready, toast, user } from './app.js'
import { sparkline } from './charts.js'

const plugins = await pluginsById()
await ready

const STATE = { ok: 'Working', info: 'Working, with a note', warn: 'Some problems', bad: 'Not working' }
const SEVERITY = { info: 'Note', warn: 'Partly broken', bad: 'Not working' }
const list = document.getElementById('status-list')
const summary = document.getElementById('status-summary')

async function load() {
	const [health, issues, history] = await Promise.all([
		api('/api/health').catch(() => null),
		api(`/api/issues${user?.owner ? `?t=${Date.now()}` : ''}`).catch(() => ({ issues: [] })),
		api('/api/history').catch(() => null),
	])
	let problems = 0
	for (const row of list.querySelectorAll('[data-status-row]')) {
		const id = row.dataset.statusRow
		const h = health?.plugins[id] ?? { status: 'ok', installs: 0 }
		if (h.status === 'warn' || h.status === 'bad') problems++
		const state = row.querySelector('[data-state]')
		state.className = `status-state st-${h.status}`
		state.innerHTML = `<span class="dot"></span><span>${STATE[h.status]}</span>`
		row.querySelector('.status-installs').textContent = h.installs ? `${h.installs.toLocaleString('en')} using` : ''
		const values = history?.series[id]
		if (values) sparkline(row.querySelector('.spark'), values.slice(-30))
		row.nextElementSibling?.classList.contains('status-issues') && row.nextElementSibling.remove()
		const mine = issues.issues.filter(i => i.plugin === id)
		if (mine.length)
			row.insertAdjacentHTML(
				'afterend',
				`<div class="status-issues">${mine
					.map(
						i => `<p class="issue sev-${i.severity}">${icon(i.severity === 'info' ? 'info' : 'pulse')}<span><b>${SEVERITY[i.severity]}:</b> ${esc(i.text)}${i.post_id ? ` <a href="/feedback/${i.post_id}">Follow it</a>` : ''}</span>${user?.owner ? `<button class="text-button" data-remove-issue="${i.id}">Remove</button>` : ''}</p>`,
					)
					.join('')}</div>`,
			)
	}
	summary.innerHTML = problems
		? `<span class="dot st-warn"></span> ${problems} ${problems === 1 ? 'plugin has' : 'plugins have'} problems right now. The rest work normally.`
		: '<span class="dot st-ok"></span> Every plugin is working normally.'
}

const form = document.getElementById('issue-form')
const error = document.getElementById('i-error')
document.getElementById('issue-toggle')?.addEventListener('click', () => {
	form.hidden = !form.hidden
	const wanted = new URLSearchParams(location.search).get('plugin')
	if (wanted) document.getElementById('i-plugin').value = wanted
})
document.getElementById('issue-cancel')?.addEventListener('click', () => {
	form.hidden = true
})
form?.addEventListener('submit', async event => {
	event.preventDefault()
	error.hidden = true
	try {
		await api('/api/issues', {
			method: 'POST',
			body: {
				plugin: document.getElementById('i-plugin').value,
				severity: document.getElementById('i-severity').value,
				text: document.getElementById('i-text').value,
				post_id: document.getElementById('i-post').value,
			},
		})
		form.reset()
		form.hidden = true
		toast('Known issue added. It shows on the plugin page too.')
		load()
	} catch (problem) {
		error.textContent = problem.message
		error.hidden = false
	}
})
list.addEventListener('click', async event => {
	const remove = event.target.closest('[data-remove-issue]')
	if (!remove) return
	event.preventDefault()
	await api(`/api/issues/${remove.dataset.removeIssue}`, { method: 'DELETE' }).catch(e => toast(e.message, 'error'))
	toast('Removed.')
	load()
})

if (user?.owner && new URLSearchParams(location.search).has('plugin')) document.getElementById('issue-toggle')?.click()
void plugins
load()
