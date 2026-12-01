import { api, badges, esc, pluginsById, postCard, ready, wireVotes } from './app.js'

const root = document.getElementById('person')
const id = location.pathname.split('/').pop()
const plugins = await pluginsById()
await ready

try {
	const { user, posts, ownerId } = await api(`/api/users/${id}`)
	document.title = `${user.name} · dariussbezy's Plugins`
	const since = new Date(user.created_at).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
	root.innerHTML = `
	<header class="person-head">
		<img class="avatar xl" src="${esc(user.avatar)}" alt="">
		<div>
			<h1>${esc(user.name)}</h1>
			<p class="muted">Here since ${since}</p>
			${badges(user.badges, true)}
		</div>
	</header>
	<div class="person-numbers">
		<span><b>${user.posts}</b> posts</span>
		<span><b>${user.comments}</b> comments</span>
		<span><b>${user.shipped}</b> ideas released</span>
		<span><b>${user.confirmed}</b> bugs confirmed</span>
	</div>
	<section class="section">
		<h2>Posts</h2>
		<div class="post-list" id="person-posts">${
			posts.map(p => postCard(p, { plugins, voted: false, ownerId, people: { [user.id]: { badges: user.badges } } })).join('') ||
			'<p class="empty">No posts yet.</p>'
		}</div>
	</section>`
	wireVotes(root)
} catch (error) {
	root.innerHTML = `<div class="lost"><h1>Not found</h1><p class="lede">${esc(error.message)}</p><a class="button primary" href="/feedback">All feedback</a></div>`
}
