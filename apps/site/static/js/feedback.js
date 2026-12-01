import { api, pluginsById, postCard, ready, user, wireVotes } from './app.js'

const list = document.getElementById('posts')
const more = document.getElementById('more')
const tabs = [...document.querySelectorAll('[role="tab"]')]
const fields = {
	q: document.getElementById('q'),
	plugin: document.getElementById('plugin'),
	status: document.getElementById('status'),
	sort: document.getElementById('sort'),
	mine: document.getElementById('mine'),
}
const plugins = await pluginsById()
await ready

const state = { type: '', q: '', plugin: '', status: 'active', sort: 'top', mine: false, page: 0 }
const params = new URLSearchParams(location.search)
for (const key of ['type', 'q', 'plugin', 'status', 'sort']) if (params.has(key)) state[key] = params.get(key)
state.mine = params.get('mine') === '1'

if (user) document.getElementById('mine-wrap').hidden = false
fields.q.value = state.q
fields.plugin.value = state.plugin
fields.status.value = state.status
fields.sort.value = state.sort
fields.mine.checked = state.mine
for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.type === state.type))

function query() {
	const q = new URLSearchParams()
	if (state.type) q.set('type', state.type)
	if (state.q) q.set('q', state.q)
	if (state.plugin) q.set('plugin', state.plugin)
	if (state.status) q.set('status', state.status)
	if (state.sort !== 'top') q.set('sort', state.sort)
	if (state.mine) q.set('mine', '1')
	return q
}

function emptyText() {
	if (state.q) return 'Nothing matches that search. Try other words, or post it yourself.'
	if (state.mine) return 'You have not posted anything yet.'
	return 'Nothing here yet. Be the first to post.'
}

let request = 0
async function load(append = false) {
	const mine = ++request
	if (!append) {
		state.page = 0
		const shown = query()
		shown.delete('status')
		if (state.status !== 'active') shown.set('status', state.status)
		history.replaceState(null, '', shown.size ? `?${shown}` : location.pathname)
	}
	const q = query()
	q.set('page', String(state.page))
	more.disabled = true
	try {
		const data = await api(`/api/posts?${q}`)
		if (mine !== request) return
		const html = data.posts.map(post => postCard(post, { plugins, voted: data.voted.includes(post.id), ownerId: data.ownerId, people: data.people })).join('')
		if (append) list.insertAdjacentHTML('beforeend', html)
		else list.innerHTML = html || `<p class="empty">${emptyText()} <a href="/feedback/new${state.type ? `?type=${state.type}` : ''}">New post</a></p>`
		more.hidden = !data.more
	} catch (error) {
		if (!append) list.innerHTML = `<p class="empty">${error.message}</p>`
	}
	more.disabled = false
}

for (const tab of tabs)
	tab.addEventListener('click', () => {
		state.type = tab.dataset.type
		for (const other of tabs) other.setAttribute('aria-selected', String(other === tab))
		document.getElementById('new-post').href = `/feedback/new${state.type ? `?type=${state.type}` : ''}`
		load()
	})
let timer
fields.q.addEventListener('input', () => {
	clearTimeout(timer)
	timer = setTimeout(() => {
		state.q = fields.q.value.trim()
		load()
	}, 350)
})
for (const key of ['plugin', 'status', 'sort'])
	fields[key].addEventListener('change', () => {
		state[key] = fields[key].value
		load()
	})
fields.mine.addEventListener('change', () => {
	state.mine = fields.mine.checked
	load()
})
more.addEventListener('click', () => {
	state.page++
	load(true)
})

wireVotes(list)
load()
