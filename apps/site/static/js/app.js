// Shared by every page: who is signed in, theme, copy buttons, toasts, and small helpers.

const ICONS_URL = '/data/icons.json'

export const esc = value =>
	String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

let icons = {}
const iconsReady = fetch(ICONS_URL)
	.then(r => r.json())
	.then(data => {
		icons = data
	})
	.catch(() => {})
export const ready = iconsReady
export const icon = (name, className = '') =>
	`<svg class="icon${className ? ` ${className}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] ?? ''}</svg>`

/* ---------- the signed-in user (read from a cookie, no request) ---------- */

function readUser() {
	const raw = document.cookie.split('; ').find(c => c.startsWith('du='))
	if (!raw) return null
	try {
		const text = raw.slice(3).replace(/-/g, '+').replace(/_/g, '/')
		const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0))
		return JSON.parse(new TextDecoder().decode(bytes))
	} catch {
		return null
	}
}
export const user = readUser()
export const loginUrl = () => `/api/auth/login?next=${encodeURIComponent(location.pathname + location.search)}`

/* ---------- requests ---------- */

export async function api(path, { method = 'GET', body } = {}) {
	const response = await fetch(path, {
		method,
		headers: body ? { 'content-type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined,
		credentials: 'same-origin',
	})
	let data = null
	try {
		data = await response.json()
	} catch {}
	if (!response.ok) {
		const error = new Error(data?.error ?? `The server answered ${response.status}. Try again.`)
		error.status = response.status
		throw error
	}
	return data
}

/* ---------- toasts ---------- */

export function toast(message, kind = 'ok') {
	const box = document.getElementById('toasts')
	if (!box) return
	const el = document.createElement('div')
	el.className = `toast${kind === 'error' ? ' error' : ''}`
	el.innerHTML = `${icon(kind === 'error' ? 'info' : 'check')}<span>${esc(message)}</span>`
	box.append(el)
	setTimeout(() => el.remove(), 3800)
}

/* ---------- text ---------- */

const UNITS = [
	['year', 31536000],
	['month', 2592000],
	['week', 604800],
	['day', 86400],
	['hour', 3600],
	['minute', 60],
]
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
export function ago(ms) {
	const seconds = Math.round((ms - Date.now()) / 1000)
	for (const [unit, size] of UNITS) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
	return 'just now'
}
export const fullDate = ms => new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

/** Comments and posts: escaped first, then **bold**, `code`, code blocks, links and line breaks. */
export function rich(text) {
	const blocks = String(text ?? '').split(/```/)
	return blocks
		.map((block, i) => {
			if (i % 2) return `<pre><code>${esc(block.replace(/^\w*\n/, ''))}</code></pre>`
			return block
				.trim()
				.split(/\n{2,}/)
				.filter(Boolean)
				.map(paragraph => {
					let html = esc(paragraph)
					const codes = []
					html = html.replace(/`([^`\n]+)`/g, (_, code) => {
						codes.push(code)
						return `\u0000${codes.length - 1}\u0000`
					})
					html = html
						.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
						.replace(/(https:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, url => {
							const image = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(url)
							return `<a href="${url}" target="_blank" rel="noopener nofollow ugc">${image ? 'image: ' : ''}${url.replace(/^https:\/\//, '').slice(0, 60)}${url.length > 68 ? '…' : ''}</a>`
						})
						.replace(/\n/g, '<br>')
					return `<p>${html.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codes[Number(n)]}</code>`)}</p>`
				})
				.join('')
		})
		.join('')
}

/* ---------- plugins and statuses ---------- */

let pluginList
export async function pluginsById() {
	if (!pluginList) pluginList = fetch('/data/plugins.json').then(r => r.json())
	return new Map((await pluginList).map(p => [p.id, p]))
}

export const STATUS_NAMES = {
	open: 'Open',
	review: 'Under review',
	confirmed: 'Confirmed',
	planned: 'Planned',
	progress: 'In progress',
	testing: 'Testing',
	done: 'Released',
	declined: 'Declined',
	duplicate: 'Duplicate',
	cantrepro: "Can't reproduce",
	wontfix: "Won't fix",
}
export const doneName = type => (type === 'suggestion' ? 'Released' : 'Fixed')
export const statusName = (status, type) => (status === 'done' ? doneName(type) : (STATUS_NAMES[status] ?? status))
export const TYPE_NAMES = { suggestion: 'Suggestion', bug: 'Bug', conflict: 'Conflict' }
export const TYPE_ICONS = { suggestion: 'idea', bug: 'bug', conflict: 'conflict' }

export const statusBadge = (status, type) => `<span class="badge s-${esc(status)}"><span class="dot"></span>${esc(statusName(status, type))}</span>`
export const typeBadge = type => `<span class="badge t-${esc(type)}">${icon(TYPE_ICONS[type])}${esc(TYPE_NAMES[type] ?? type)}</span>`

export function pluginChip(id, plugins) {
	if (id === 'new') return `<span class="plugin-chip" style="--h:48">${icon('idea')}New plugin</span>`
	const p = plugins.get(id)
	if (!p) return ''
	return `<a class="plugin-chip" style="--h:${p.hue}" href="/plugins/${p.slug}">${icon(p.icon)}${esc(p.name)}</a>`
}

/** A post in a list: vote button, title, badges, author, comments. */
/* ---------- badges ---------- */

export const BADGES = {
	owner: ['Owner', 'shield', 'Makes the plugins'],
	idea: ['Idea maker', 'idea', 'Suggested something that was released'],
	hunter: ['Bug hunter', 'bug', 'Reported a bug that was confirmed'],
	regular: ['Regular', 'star', 'Posted or commented 10 times'],
	early: ['Early supporter', 'sparkle', 'Joined in the first months of the site'],
}

/** Small badge icons next to a name; `full` shows their names too. */
export function badges(list, full = false) {
	if (!list?.length) return ''
	return `<span class="badges${full ? ' full' : ''}">${list
		.map(b => (BADGES[b] ? `<span class="badge-icon b-${b}" title="${BADGES[b][0]}: ${BADGES[b][2]}">${icon(BADGES[b][1])}${full ? `<span>${BADGES[b][0]}</span>` : ''}</span>` : ''))
		.join('')}</span>`
}

/** An author's name and avatar, linking to their profile, with their badges. */
export function author(id, name, avatar, people) {
	return `<a class="who" href="/u/${esc(id)}"><img class="avatar xs" src="${esc(avatar)}" alt="" loading="lazy">${esc(name)}</a>${badges(people?.[id]?.badges)}`
}

export function postCard(post, { plugins, voted, ownerId, people }) {
	const label = post.type === 'suggestion' ? 'votes' : 'have it'
	return `<article class="post${post.hidden ? ' is-hidden' : ''}" data-id="${post.id}">
	<button class="vote" type="button" data-vote="${post.id}" aria-pressed="${voted ? 'true' : 'false'}" aria-label="${post.type === 'suggestion' ? 'Vote' : 'I have this too'}, ${post.score} so far">${icon('up')}<span data-score>${post.score}</span><small>${label}</small></button>
	<div class="post-main">
		<a class="post-title" href="/feedback/${post.id}">${post.pinned ? icon('pin') : ''}${esc(post.title)}</a>
		${post.excerpt ? `<p class="post-excerpt">${esc(post.excerpt.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[*`]/g, ''))}</p>` : ''}
		<div class="post-meta">
			${typeBadge(post.type)}${statusBadge(post.status, post.type)}${pluginChip(post.plugin, plugins)}
			${post.type === 'conflict' && post.meta?.otherName ? `<span class="meta-item">with ${esc(post.meta.otherName)}</span>` : ''}
			<span class="meta-item">${icon('chat')}${post.comments}</span>
			<span class="meta-item">${author(post.author_id, post.author_name, post.author_avatar, people ?? (post.author_id === ownerId ? { [ownerId]: { badges: ['owner'] } } : null))}</span>
			<span>${ago(post.created_at)}</span>
		</div>
	</div>
</article>`
}

/** Votes on any list of posts on the page. */
export function wireVotes(root) {
	root.addEventListener('click', async event => {
		const button = event.target.closest('[data-vote]')
		if (!button) return
		event.preventDefault()
		if (!user) {
			toast('Sign in with Discord to vote.', 'error')
			setTimeout(() => location.assign(loginUrl()), 900)
			return
		}
		const up = button.getAttribute('aria-pressed') !== 'true'
		button.setAttribute('aria-pressed', String(up))
		const score = button.querySelector('[data-score]')
		score.textContent = String(Number(score.textContent) + (up ? 1 : -1))
		try {
			const answer = await api(`/api/posts/${button.dataset.vote}/vote`, { method: 'POST', body: { up } })
			score.textContent = String(answer.score)
		} catch (error) {
			button.setAttribute('aria-pressed', String(!up))
			score.textContent = String(Number(score.textContent) + (up ? -1 : 1))
			toast(error.message, 'error')
		}
	})
}

/* ---------- header ---------- */

function account() {
	const slot = document.getElementById('account')
	if (!slot) return
	if (!user) {
		slot.innerHTML = `<a class="button sm discord" href="${loginUrl()}" data-login>${icon('discord')}<span>Sign in</span></a>`
		return
	}
	slot.innerHTML = `<div class="account-menu">
		<button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Your account"><img class="avatar" src="${esc(user.avatar)}" alt=""></button>
		<div class="menu" role="menu" hidden>
			<header><b>${esc(user.name)}</b><small class="muted">Signed in with Discord</small></header>
			<a role="menuitem" href="/feedback?mine=1">${icon('chat')}My posts</a>
			${user.owner ? `<a role="menuitem" href="/admin">${icon('shield')}Owner tools</a>` : ''}
			<button role="menuitem" type="button" data-logout>${icon('logout')}Sign out</button>
		</div>
	</div>`
	const button = slot.querySelector('button')
	const menu = slot.querySelector('.menu')
	button.addEventListener('click', () => {
		const open = menu.hidden
		menu.hidden = !open
		button.setAttribute('aria-expanded', String(open))
	})
	document.addEventListener('click', event => {
		if (!slot.contains(event.target)) {
			menu.hidden = true
			button.setAttribute('aria-expanded', 'false')
		}
	})
	slot.querySelector('[data-logout]').addEventListener('click', async () => {
		await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
		location.reload()
	})
}

function theme() {
	const meta = document.querySelector('meta[name="theme-color"]')
	const apply = value => {
		document.documentElement.dataset.theme = value
		meta?.setAttribute('content', value === 'light' ? '#eef1fa' : '#0c1530')
	}
	apply(document.documentElement.dataset.theme)
	document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
		const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
		apply(next)
		try {
			localStorage.setItem('theme', next)
		} catch {}
	})
}

function copyButtons() {
	document.addEventListener('click', async event => {
		const button = event.target.closest('[data-copy]')
		if (!button) return
		try {
			await navigator.clipboard.writeText(button.dataset.copy)
		} catch {
			const field = document.createElement('textarea')
			field.value = button.dataset.copy
			document.body.append(field)
			field.select()
			document.execCommand('copy')
			field.remove()
		}
		const label = button.querySelector('span')
		if (label) {
			label.dataset.label ??= label.textContent
			label.textContent = 'Copied'
			setTimeout(() => {
				label.textContent = label.dataset.label
			}, 1800)
		}
		toast(button.dataset.copied ?? 'Copied.')
	})
}

/* ---------- notifications ---------- */

// Kept per account, so switching accounts never shows someone else's count.
const NOTE_KEY = `notes-cache-${user?.id ?? ''}`
const noteText = n =>
	n.kind === 'status'
		? `${esc(n.actor_name)} changed <b>${esc(n.title)}</b> to ${esc(statusName(n.text, 'suggestion'))}`
		: n.kind === 'reply'
			? `${esc(n.actor_name)} replied to you on <b>${esc(n.title)}</b>`
			: `${esc(n.actor_name)} commented on <b>${esc(n.title)}</b>`

async function bell() {
	const slot = document.getElementById('bell')
	if (!slot || !user) return
	slot.innerHTML = `<div class="account-menu"><button class="icon-button" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Notifications">${icon('bell')}<span class="dot-count" hidden></span></button><div class="menu notes" role="menu" hidden><header><b>Notifications</b><button class="text-button" type="button" data-read-all>Mark all read</button></header><div class="notes-list"><p class="muted small">Loading…</p></div></div></div>`
	const button = slot.querySelector('button')
	const menu = slot.querySelector('.menu')
	const count = slot.querySelector('.dot-count')
	const list = slot.querySelector('.notes-list')
	let data = null
	const draw = () => {
		count.hidden = !data?.unread
		count.textContent = data?.unread > 9 ? '9+' : String(data?.unread ?? '')
		list.innerHTML = data?.items.length
			? data.items
					.map(
						n => `<a class="note-item${n.read ? '' : ' unread'}" role="menuitem" href="/feedback/${n.post_id}${n.comment_id ? `#c${n.comment_id}` : ''}" data-note="${n.id}"><img class="avatar sm" src="${esc(n.actor_avatar)}" alt=""><span><span>${noteText(n)}</span>${n.kind !== 'status' && n.text ? `<small>${esc(n.text.slice(0, 90))}</small>` : ''}<small>${ago(n.created_at)}</small></span></a>`,
					)
					.join('')
			: '<p class="muted small notes-empty">Nothing yet. Follow a post to hear about replies and status changes.</p>'
	}
	const load = async (fresh = false) => {
		try {
			const saved = JSON.parse(sessionStorage.getItem(NOTE_KEY) ?? 'null')
			if (!fresh && saved && Date.now() - saved.at < 60000) data = saved.data
		} catch {}
		if (!data || fresh) {
			data = await api('/api/notifications').catch(() => data)
			try {
				sessionStorage.setItem(NOTE_KEY, JSON.stringify({ at: Date.now(), data }))
			} catch {}
		}
		draw()
	}
	button.addEventListener('click', () => {
		const open = menu.hidden
		menu.hidden = !open
		button.setAttribute('aria-expanded', String(open))
		if (open) load(true)
	})
	document.addEventListener('click', event => {
		if (!slot.contains(event.target)) menu.hidden = true
	})
	slot.querySelector('[data-read-all]').addEventListener('click', async () => {
		await api('/api/notifications/read', { method: 'POST', body: {} }).catch(() => {})
		sessionStorage.removeItem(NOTE_KEY)
		load(true)
	})
	list.addEventListener('click', event => {
		const item = event.target.closest('[data-note]')
		if (item) {
			sessionStorage.removeItem(NOTE_KEY)
			fetch('/api/notifications/read', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: Number(item.dataset.note) }),
				keepalive: true,
			})
		}
	})
	load()
}

/* ---------- search everything (Ctrl K) ---------- */

const PAGES = [
	['Home', '/', 'home'],
	['All plugins', '/plugins', 'puzzle'],
	['How to install', '/install', 'download'],
	['Roadmap and polls', '/roadmap', 'map'],
	['Feedback: suggestions, bugs and conflicts', '/feedback', 'chat'],
	['Post feedback', '/feedback/new', 'plus'],
	['Changelog', '/changelog', 'history'],
	['Plugin status', '/status', 'pulse'],
]

let palette
async function openPalette() {
	if (!palette) {
		palette = document.createElement('dialog')
		palette.className = 'palette'
		palette.innerHTML = `<form method="dialog" class="palette-box"><label class="palette-field">${icon('search')}<input type="text" placeholder="Search plugins, pages, releases and posts" autocomplete="off" aria-label="Search"><kbd>Esc</kbd></label><div class="palette-results" role="listbox"></div></form>`
		document.body.append(palette)
		const input = palette.querySelector('input')
		const results = palette.querySelector('.palette-results')
		// The box opens at once; plugins and releases fill in as soon as they load.
		let plugins = []
		let releases = []
		Promise.all([pluginsById().then(m => [...m.values()]), fetch('/data/changelog.json').then(r => r.json()).catch(() => [])]).then(
			([p, r]) => {
				plugins = p
				releases = r
				draw()
			},
		)
		let active = 0
		let posts = []
		let timer
		const row = (href, iconName, title, hint, hue) =>
			`<a class="palette-item" role="option" href="${href}">${hue != null ? `<span class="tile sm" style="--h:${hue}">${icon(iconName)}</span>` : `<span class="palette-icon">${icon(iconName)}</span>`}<span><b>${esc(title)}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</span></a>`
		const draw = () => {
			const q = input.value.trim().toLowerCase()
			const match = text => q.split(/\s+/).every(w => text.toLowerCase().includes(w))
			const groups = []
			const ps = plugins.filter(p => !q || match(`${p.name} ${p.description}`)).slice(0, q ? 6 : 4)
			if (ps.length) groups.push(['Plugins', ps.map(p => row(`/plugins/${p.slug}`, p.icon, p.name, p.description, p.hue))])
			const pages = PAGES.filter(([title]) => !q || match(title)).slice(0, q ? 4 : 8)
			if (pages.length) groups.push(['Pages', pages.map(([title, href, i]) => row(href, i, title))])
			const rs = releases.filter(r => q && match(`${r.title} ${r.date}`)).slice(0, 3)
			if (rs.length) groups.push(['Releases', rs.map(r => row(`/changelog/${r.date}`, 'history', r.title, r.date))])
			if (posts.length) groups.push(['Feedback', posts.map(p => row(`/feedback/${p.id}`, TYPE_ICONS[p.type], p.title, `${TYPE_NAMES[p.type]}, ${statusName(p.status, p.type)}`))])
			results.innerHTML = groups.length
				? groups.map(([name, items]) => `<p class="palette-group">${name}</p>${items.join('')}`).join('')
				: `<p class="palette-empty">Nothing found. <a href="/feedback/new?title=${encodeURIComponent(input.value)}">Post it as feedback</a>.</p>`
			active = 0
			mark()
		}
		const mark = () => {
			const items = [...results.querySelectorAll('.palette-item')]
			items.forEach((el, i) => el.classList.toggle('active', i === active))
			items[active]?.scrollIntoView({ block: 'nearest' })
		}
		input.addEventListener('input', () => {
			draw()
			clearTimeout(timer)
			const q = input.value.trim()
			if (q.length < 3) {
				posts = []
				return
			}
			timer = setTimeout(async () => {
				posts = (await api(`/api/similar?q=${encodeURIComponent(q)}`).catch(() => ({ posts: [] }))).posts
				draw()
			}, 300)
		})
		input.addEventListener('keydown', event => {
			const items = results.querySelectorAll('.palette-item')
			if (event.key === 'ArrowDown') active = Math.min(items.length - 1, active + 1)
			else if (event.key === 'ArrowUp') active = Math.max(0, active - 1)
			else if (event.key === 'Enter') {
				event.preventDefault()
				items[active]?.click()
				return
			} else return
			event.preventDefault()
			mark()
		})
		palette.addEventListener('click', event => {
			if (event.target === palette) palette.close()
		})
		draw()
	}
	palette.showModal()
	const input = palette.querySelector('input')
	input.select()
}

function shortcuts() {
	document.addEventListener('click', event => {
		if (event.target.closest('[data-palette]')) openPalette()
		// The "More" sheet of the phone tab bar; a tap outside it closes it.
		const sheet = document.getElementById('more-sheet')
		if (event.target.closest('[data-more]')) sheet?.showModal()
		else if (event.target === sheet) sheet.close()
	})
	document.addEventListener('keydown', event => {
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault()
			openPalette()
		}
	})
	document.addEventListener('keydown', event => {
		if (event.key !== '/' || event.target.closest('input, textarea, select')) return
		const search = document.querySelector('main .search input')
		event.preventDefault()
		if (search) search.focus()
		else openPalette()
	})
}

function loginMessage() {
	const reason = new URLSearchParams(location.search).get('login')
	if (!reason) return
	const messages = {
		cancelled: 'Sign in was cancelled.',
		expired: 'The sign in took too long. Try again.',
		failed: 'Discord did not let the sign in finish. Try again.',
	}
	toast(messages[reason] ?? 'Sign in did not finish.', 'error')
	history.replaceState(null, '', location.pathname)
}

/** Installs per plugin, shown next to plugins where the page has room for them. */
export async function installs() {
	const spots = document.querySelectorAll('[data-installs], [data-installs-long]')
	if (!spots.length) return null
	try {
		const data = await api('/api/public-stats')
		for (const spot of spots) {
			const n = data.installs[spot.dataset.installs ?? spot.dataset.installsLong]
			if (!n) continue
			spot.textContent = spot.dataset.installsLong ? `${n.toLocaleString('en')} active installs` : `${n.toLocaleString('en')} using`
			spot.hidden = false
		}
		return data
	} catch {
		return null
	}
}

theme()
copyButtons()
shortcuts()
iconsReady.then(() => {
	account()
	bell()
	loginMessage()
})
// Owner-only controls on public pages (the server checks again on every change).
if (user?.owner) for (const el of document.querySelectorAll('[data-owner-only]')) el.hidden = false
