import { api, esc, loginUrl, ready, statusName, user } from './app.js'

const form = document.getElementById('compose')
const error = document.getElementById('form-error')
const pluginSelect = document.getElementById('f-plugin')
const title = document.getElementById('f-title')
const similar = document.getElementById('similar')
const bodyLabel = document.getElementById('body-label')
const body = document.getElementById('f-body')
await ready

const DRAFT = 'feedback-draft'
const LABELS = {
	suggestion: ['Describe it', 'What should it do, and why would it help you?'],
	bug: ['What happens?', 'What you did, what you expected, and what happened instead. The steps to make it happen again help the most.'],
	conflict: ['What breaks?', 'What goes wrong when both plugins are on, and what still works when one of them is off.'],
}

if (!user) {
	// Posting works without an account; signing in stays on offer.
	document.getElementById('signin-needed').hidden = false
	for (const link of document.querySelectorAll('[data-login]')) link.href = loginUrl()
	for (const field of document.querySelectorAll('.guest-only')) field.hidden = false
}

function setType(type) {
	form.dataset.type = type
	bodyLabel.textContent = LABELS[type][0]
	body.placeholder = LABELS[type][1]
	for (const option of pluginSelect.querySelectorAll('[data-for]')) {
		option.hidden = option.dataset.for !== type
		option.disabled = option.hidden
	}
	if (pluginSelect.selectedOptions[0]?.disabled) pluginSelect.value = pluginSelect.querySelector('option:not([data-for])').value
	if (type !== 'suggestion' && !pluginSelect.value) pluginSelect.selectedIndex = 2
}

const params = new URLSearchParams(location.search)
let draft = {}
try {
	draft = JSON.parse(sessionStorage.getItem(DRAFT) ?? '{}')
} catch {}
const startType = ['suggestion', 'bug', 'conflict'].includes(params.get('type')) ? params.get('type') : (draft.type ?? 'suggestion')
form.querySelector(`input[name="type"][value="${startType}"]`).checked = true
setType(startType)
if (params.has('plugin')) pluginSelect.value = params.get('plugin')
for (const [name, value] of Object.entries(draft)) {
	const field = form.elements[name]
	if (field && name !== 'type' && !(name === 'plugin' && params.has('plugin'))) field.value = value
}
// A link (for example from a plugin's settings) can fill in the report: ?version=&discord=&platform=&device=
const PREFILL = { version: 'pluginVersion', discord: 'discordVersion', platform: 'platform', device: 'device', title: 'title' }
for (const [param, name] of Object.entries(PREFILL))
	if (params.get(param) && form.elements[name]) form.elements[name].value = params.get(param).slice(0, 120)

form.addEventListener('change', event => {
	if (event.target.name === 'type') setType(event.target.value)
})

function values() {
	const data = Object.fromEntries(new FormData(form))
	return data
}
form.addEventListener('input', () => {
	try {
		sessionStorage.setItem(DRAFT, JSON.stringify(values()))
	} catch {}
})

let timer
title.addEventListener('input', () => {
	clearTimeout(timer)
	const text = title.value.trim()
	if (text.length < 5) {
		similar.hidden = true
		return
	}
	timer = setTimeout(async () => {
		try {
			const { posts } = await api(`/api/similar?q=${encodeURIComponent(text)}`)
			similar.hidden = !posts.length
			similar.querySelector('ul').innerHTML = posts
				.map(p => `<li><a href="/feedback/${p.id}" target="_blank">${esc(p.title)}</a> <span class="muted">· ${esc(statusName(p.status, p.type))} · ${p.score} votes</span></li>`)
				.join('')
		} catch {}
	}, 450)
})

form.addEventListener('submit', async event => {
	event.preventDefault()
	error.hidden = true
	const data = values()
	const button = document.getElementById('submit')
	button.disabled = true
	button.textContent = 'Posting…'
	try {
		const { id } = await api('/api/posts', { method: 'POST', body: data })
		try {
			sessionStorage.removeItem(DRAFT)
		} catch {}
		location.assign(`/feedback/${id}?posted=1`)
	} catch (problem) {
		error.textContent = problem.message
		error.hidden = false
		button.disabled = false
		button.textContent = 'Post'
	}
})
