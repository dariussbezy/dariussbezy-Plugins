import { api, esc, icon, pluginsById, ready, toast, typeBadge } from './app.js'

const plugins = await pluginsById()
await ready

function card(post) {
	const p = plugins.get(post.plugin)
	const chip =
		post.plugin === 'new'
			? `<span class="plugin-chip" style="--h:48">${icon('idea')}New plugin</span>`
			: p
				? `<span class="plugin-chip" style="--h:${p.hue}">${icon(p.icon)}${esc(p.name)}</span>`
				: ''
	return `<a class="card" href="/feedback/${post.id}">
		${chip}
		<b>${esc(post.title)}</b>
		<span class="card-foot">${typeBadge(post.type)}<span>${icon('up')} ${post.score}</span></span>
	</a>`
}

async function load() {
	try {
		const { columns } = await api('/api/roadmap')
		for (const [status, posts] of Object.entries(columns)) {
			const box = document.querySelector(`[data-cards="${status}"]`)
			const count = document.querySelector(`[data-count="${status}"]`)
			if (!box) continue
			box.innerHTML = posts.length ? posts.map(card).join('') : '<p class="column-empty">Nothing here right now.</p>'
			count.textContent = posts.length || ''
		}
	} catch (error) {
		document.getElementById('board').innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

/* ---------- the owner adds an item without a suggestion ---------- */

const form = document.getElementById('add-form')
const toggle = document.getElementById('add-toggle')
const error = document.getElementById('r-error')
toggle?.addEventListener('click', () => {
	form.hidden = !form.hidden
	if (!form.hidden) document.getElementById('r-title').focus()
})
document.getElementById('add-cancel')?.addEventListener('click', () => {
	form.hidden = true
})
form?.addEventListener('submit', async event => {
	event.preventDefault()
	error.hidden = true
	const data = Object.fromEntries(new FormData(form))
	const button = form.querySelector('button[type="submit"]')
	button.disabled = true
	try {
		await api('/api/posts', { method: 'POST', body: data })
		form.reset()
		form.hidden = true
		toast('Added to the roadmap.')
		await load()
	} catch (problem) {
		error.textContent = problem.message
		error.hidden = false
	}
	button.disabled = false
})

load()
