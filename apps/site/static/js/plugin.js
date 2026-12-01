import { api, installs, pluginsById, postCard, ready, wireVotes } from './app.js'

installs()
const box = document.getElementById('plugin-feedback')
if (box) {
	const id = box.dataset.plugin
	try {
		const [data, plugins] = await Promise.all([api(`/api/posts?plugin=${encodeURIComponent(id)}&status=active&sort=top`), pluginsById(), ready])
		const posts = data.posts.slice(0, 5)
		box.innerHTML = posts.length
			? posts.map(post => postCard(post, { plugins, voted: data.voted.includes(post.id), ownerId: data.ownerId })).join('')
			: `<p class="empty">Nothing open about this plugin. <a href="/feedback/new?type=suggestion&amp;plugin=${encodeURIComponent(id)}">Suggest something</a>.</p>`
		wireVotes(box)
	} catch {
		box.innerHTML = '<p class="empty">Feedback could not load. Refresh the page to try again.</p>'
	}
}
