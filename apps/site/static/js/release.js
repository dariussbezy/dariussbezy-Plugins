// Changelog pages: the community posts the owner marked as released in each version, credited.
import { api, esc, icon, pluginsById, ready, TYPE_ICONS } from './app.js'

const boxes = [...document.querySelectorAll('[data-release]')]
if (boxes.length) {
	const [plugins, releases, data] = await Promise.all([
		pluginsById(),
		fetch('/data/changelog.json').then(r => r.json()),
		api('/api/released').catch(() => ({ posts: [] })),
		ready,
	])
	for (const box of boxes) {
		const release = releases.find(r => (r.slug ?? r.date) === box.dataset.release)
		if (!release) continue
		const posts = data.posts.filter(p => release.items.some(i => i.id === p.plugin && i.version === p.released_in))
		if (!posts.length) continue
		box.querySelector('ul').innerHTML = posts
			.map(
				p =>
					`<li><a href="/feedback/${p.id}">${icon(TYPE_ICONS[p.type])}<span><b>${esc(p.title)}</b><small>${esc(plugins.get(p.plugin)?.name ?? '')} ${esc(p.released_in)}, ${p.type === 'suggestion' ? 'suggested' : 'reported'} by ${esc(p.author_name)}</small></span></a></li>`,
			)
			.join('')
		box.hidden = false
	}
}
