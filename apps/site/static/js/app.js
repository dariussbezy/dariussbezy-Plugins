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
export function postCard(post, { plugins, voted, ownerId }) {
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
			<span class="who"><img class="avatar xs" src="${esc(post.author_avatar)}" alt="" loading="lazy">${esc(post.author_name)}${post.author_id === ownerId ? ' <span class="badge s-planned">Owner</span>' : ''}</span>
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

function shortcuts() {
	document.addEventListener('keydown', event => {
		if (event.key !== '/' || event.target.closest('input, textarea, select')) return
		const search = document.querySelector('.search input')
		if (search) {
			event.preventDefault()
			search.focus()
		}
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
	loginMessage()
})
// Owner-only controls on public pages (the server checks again on every change).
if (user?.owner) for (const el of document.querySelectorAll('[data-owner-only]')) el.hidden = false
