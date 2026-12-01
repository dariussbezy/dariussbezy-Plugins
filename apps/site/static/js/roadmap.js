import { api, esc, icon, pluginsById, ready, typeBadge } from './app.js'

const plugins = await pluginsById()
await ready

function card(post) {
	const p = plugins.get(post.plugin)
	const chip = post.plugin === 'new' ? `<span class="plugin-chip" style="--h:48">${icon('idea')}New plugin</span>` : p ? `<span class="plugin-chip" style="--h:${p.hue}">${icon(p.icon)}${esc(p.name)}</span>` : ''
	return `<a class="card" href="/feedback/${post.id}">
		${chip}
		<b>${esc(post.title)}</b>
		<span class="card-foot">${typeBadge(post.type)}<span>${icon('up')} ${post.score}</span></span>
	</a>`
}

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
