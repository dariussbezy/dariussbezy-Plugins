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
		if (name === 'people') return people()
		if (name === 'testers') return testers()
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

const PLATFORMS = { android: 'Android', ios: 'iPhone or iPad', both: 'Android and iPhone' }
const TESTER_STATES = { pending: 'Waiting', approved: 'Tester', declined: 'Declined', removed: 'Removed' }

async function testers() {
	root.innerHTML = '<div class="skeleton tall"></div>'
	try {
		const data = await api('/api/admin/testers')
		drawTesters(data)
	} catch (error) {
		root.innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

function testerCard(t) {
	const actions =
		t.status === 'pending'
			? `<button class="button sm primary" data-tester="${esc(t.user_id)}" data-to="approved">Approve</button><button class="button sm danger" data-tester="${esc(t.user_id)}" data-to="declined">Decline</button>`
			: t.status === 'approved'
				? `<button class="button sm danger" data-tester="${esc(t.user_id)}" data-to="removed">Remove</button>`
				: `<button class="button sm" data-tester="${esc(t.user_id)}" data-to="approved">Approve anyway</button>`
	return `<article class="tester-card">
		<header><img class="avatar sm" src="${esc(t.avatar ?? '')}" alt=""><div><b>${esc(t.name ?? t.user_id)}</b><small>${t.username ? `@${esc(t.username)} · ` : ''}${esc(t.user_id)}</small></div><span class="tester-pill ${esc(t.status)}">${TESTER_STATES[t.status] ?? esc(t.status)}</span></header>
		<dl class="tester-summary"><dt>Phone</dt><dd>${esc(PLATFORMS[t.platform] ?? t.platform)}${t.device ? `, ${esc(t.device)}` : ''}</dd>${
			t.uses ? `<dt>Uses</dt><dd>${esc(t.uses)}</dd>` : ''
		}<dt>Why</dt><dd>${esc(t.why)}</dd>${t.note ? `<dt>Your note</dt><dd>${esc(t.note)}</dd>` : ''}</dl>
		<footer><small>Applied ${ago(t.created_at)}${t.decided_at ? `, answered ${ago(t.decided_at)}` : ''}</small><span class="tester-actions">${actions}</span></footer>
	</article>`
}

function drawTesters(data) {
	const groups = [
		['pending', 'Waiting for an answer'],
		['approved', 'Testers'],
		['other', 'Declined and removed'],
	]
	const of = key => data.testers.filter(t => (key === 'other' ? !['pending', 'approved'].includes(t.status) : t.status === key))
	root.innerHTML = `<div class="admin-grid">${groups
		.map(
			([key, title]) => `<section class="panel"${key === 'other' ? ' style="grid-column:1/-1"' : ''}><h2>${title} <span class="count">${of(key).length}</span></h2>
			<div class="tester-list">${of(key).map(testerCard).join('') || '<p class="muted">Nobody here.</p>'}</div></section>`,
		)
		.join('')}</div>`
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
	const decide = event.target.closest('[data-tester]')
	if (decide) {
		const status = decide.dataset.to
		const ask = {
			approved: 'Approve? They get a notification and see the testing repository link. Optional note for them:',
			declined: 'Decline? Optional note for them:',
			removed: 'Remove this tester? Optional note for them:',
		}[status]
		const note = prompt(ask, '')
		if (note === null) return
		try {
			drawTesters(await api(`/api/admin/testers/${decide.dataset.tester}`, { method: 'POST', body: { status, note } }))
			toast(status === 'approved' ? 'Approved.' : status === 'declined' ? 'Declined.' : 'Removed.')
		} catch (error) {
			toast(error.message, 'error')
		}
		return
	}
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

