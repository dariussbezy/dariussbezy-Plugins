import { ago, api, esc, icon, loginUrl, pluginsById, postCard, ready, statusBadge, toast, user, wireVotes } from './app.js'

const root = document.getElementById('admin')
const tabs = [...document.querySelectorAll('[role="tab"]')]
const plugins = await pluginsById()
await ready

if (!user?.owner) {
	root.innerHTML = user
		? '<p class="empty">This page is only for the owner of the site.</p>'
		: `<div class="panel signin-needed"><h2>Sign in</h2><p class="muted">Sign in with the owner's Discord account.</p><a class="button discord" href="${loginUrl()}">${icon('discord')}Sign in with Discord</a></div>`
	document.querySelector('.tabs').hidden = true
} else {
	const show = async name => {
		for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
		try {
			localStorage.setItem('admin-tab', name)
		} catch {}
		if (name === 'stats') return stats()
		if (name === 'people') return people()
		return inbox()
	}
	for (const tab of tabs) tab.addEventListener('click', () => show(tab.dataset.tab))
	let start = 'inbox'
	try {
		start = localStorage.getItem('admin-tab') ?? 'inbox'
	} catch {}
	wireVotes(root)
	show(start)
}

async function inbox() {
	root.innerHTML = '<div class="skeleton tall"></div>'
	try {
		const data = await api('/api/admin/inbox')
		const waiting = data.posts.filter(p => p.status === 'open')
		root.innerHTML = `<div class="admin-grid">
			<section class="panel"><h2>Waiting for an answer <span class="count">${waiting.length}</span></h2>
				<div class="post-list">${waiting.map(p => postCard(p, { plugins, voted: false, ownerId: data.ownerId })).join('') || '<p class="muted">Everything has a status. Nice.</p>'}</div>
			</section>
			<section class="panel"><h2>Latest comments</h2>
				<div class="admin-list">${
					data.comments
						.map(
							c => `<a class="admin-row" href="/feedback/${c.post_id}#c${c.id}"><img class="avatar xs" src="${esc(c.author_avatar)}" alt=""><span><b>${esc(c.author_name)}</b> on ${esc(c.title)}: ${esc(c.body.slice(0, 120))}</span><small>${ago(c.created_at)}</small></a>`,
						)
						.join('') || '<p class="muted">No comments yet.</p>'
				}</div>
			</section>
			<section class="panel" style="grid-column:1/-1"><h2>Every recent post</h2>
				<div class="admin-list">${data.posts
					.map(
						p => `<a class="admin-row" href="/feedback/${p.id}">${statusBadge(p.status, p.type)}<span>${p.hidden ? '[hidden] ' : ''}${esc(p.title)}</span><small>${esc(p.author_name)}, ${ago(p.created_at)}</small></a>`,
					)
					.join('')}</div>
			</section>
		</div>`
	} catch (error) {
		root.innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

async function people(q = '') {
	root.innerHTML = `<div class="filters"><label class="search">${icon('search')}<input type="search" id="people-q" placeholder="Search by name or Discord id" value="${esc(q)}"></label></div><div class="admin-list" id="people-list"><div class="skeleton"></div></div>`
	const field = document.getElementById('people-q')
	let timer
	field.addEventListener('input', () => {
		clearTimeout(timer)
		timer = setTimeout(() => list(field.value), 350)
	})
	await list(q)
}

async function list(q) {
	const box = document.getElementById('people-list')
	try {
		const { users } = await api(`/api/admin/users?q=${encodeURIComponent(q)}`)
		box.innerHTML =
			users
				.map(
					u => `<div class="admin-row"><img class="avatar xs" src="${esc(u.avatar)}" alt=""><span><b>${esc(u.name)}</b> <small>@${esc(u.username)} · ${esc(u.id)} · ${u.posts} posts · seen ${ago(u.last_login)}</small></span>${
						u.id === user.id
							? ''
							: `<button class="button sm${u.banned ? '' : ' danger'}" data-ban="${esc(u.id)}" data-on="${u.banned ? 0 : 1}">${u.banned ? 'Unban' : 'Ban'}</button>`
					}</div>`,
				)
				.join('') || '<p class="muted">Nobody found.</p>'
	} catch (error) {
		box.innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

root.addEventListener('click', async event => {
	const button = event.target.closest('[data-ban]')
	if (!button) return
	const banned = button.dataset.on === '1'
	let hidePosts = false
	if (banned) {
		if (!confirm('Ban this person? They can still read the site but cannot post, comment or vote.')) return
		hidePosts = confirm('Also hide everything they posted?')
	}
	try {
		await api(`/api/admin/users/${button.dataset.ban}/ban`, { method: 'POST', body: { banned, hidePosts } })
		toast(banned ? 'Banned.' : 'Unbanned.')
		list(document.getElementById('people-q')?.value ?? '')
	} catch (error) {
		toast(error.message, 'error')
	}
})

let statsModule
async function stats() {
	if (!document.querySelector('link[href="/css/stats.css"]')) {
		const link = document.createElement('link')
		link.rel = 'stylesheet'
		link.href = '/css/stats.css'
		document.head.append(link)
	}
	root.innerHTML = `<div class="stats">
		<header>
			<nav class="tabs" id="stabs"></nav><span class="grow"></span>
			<small id="updated"></small>
			<label class="muted"><input type="checkbox" id="auto"> auto refresh</label>
			<button class="act" id="reload">Reload</button>
			<button class="act" id="refreshAll" title="Ask every device with the new statistics for a report now">Ask everyone for data</button>
			<button class="act danger" id="startOver" title="Delete all data and collect it again from every device">Start over</button>
		</header>
		<div id="stats-main">Loading…</div>
	</div>`
	statsModule ??= await import('./stats-dashboard.js')
	statsModule.mountStats(true)
}
