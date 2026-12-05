// plugins.dariussbezy.fun: the API behind the static pages, Discord login, and the owner's tools.
//
// The pages, index.json and the plugin zips are static files: Cloudflare serves them without
// running this worker, so they cost nothing and have no daily limit. The worker only runs for
// the home page (to give Valenced the index), /api/* and for /feedback/<id> (to put the post's title in the link preview Discord shows).
//
// Settings (Cloudflare → Workers → this worker → Settings → Variables and secrets):
//   DISCORD_CLIENT_ID      variable, from the Discord Developer Portal app
//   DISCORD_CLIENT_SECRET  secret, from the same app; also signs the login cookie
//   OWNER_ID               variable, the owner's Discord user id (moderation)
//   DISCORD_WEBHOOK        optional secret, a channel webhook that gets every new post

import { COLUMNS, LATE_INDEXES, REACTIONS, ROADMAP, SCHEMA, STATUSES, TESTER_STATUSES, TYPES } from './schema.js'

const DAY = 86400000
const MAX_BODY = 24 * 1024
const PAGE = 20
/** Given only to approved testers, never put in the static pages. */
const TESTING_REPO = 'https://raw.githubusercontent.com/dariussbezy/Plugins-Testing-Repo/main/index.json'
/** How long after a decline or a removal someone can apply again. */
const REAPPLY_AFTER = 7 * DAY

/* ---------- small helpers ---------- */

const json = (data, status = 200, headers = {}) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
	})
const fail = (message, status = 400) => json({ error: message }, status)

class HttpError extends Error {
	constructor(message, status = 400) {
		super(message)
		this.status = status
	}
}

async function body(request) {
	const raw = await request.text()
	if (raw.length > MAX_BODY) throw new HttpError('That is too long.', 413)
	try {
		return raw ? JSON.parse(raw) : {}
	} catch {
		throw new HttpError('The request could not be read.')
	}
}

const clean = (value, max) =>
	typeof value === 'string'
		? value
				.replace(/\r\n?/g, '\n')
				// biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters
				.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
				.trim()
				.slice(0, max)
		: ''

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const encodeText = value => b64url(new TextEncoder().encode(value))
const decodeText = value => new TextDecoder().decode(fromB64url(value))

function cookies(request) {
	const out = {}
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const at = part.indexOf('=')
		if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim()
	}
	return out
}

const cookie = (name, value, { maxAge, httpOnly = true } = {}) =>
	`${name}=${value}; Path=/; Secure; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${maxAge == null ? '' : `; Max-Age=${maxAge}`}`

/* ---------- database ---------- */

let ready = false
async function setup(env) {
	if (ready) return
	await env.DB.batch(SCHEMA.map(sql => env.DB.prepare(sql)))
	for (const [table, columns] of Object.entries(COLUMNS)) {
		const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all()
		const have = new Set(results.map(column => column.name))
		for (const [name, type] of Object.entries(columns)) {
			if (have.has(name)) continue
			await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`).run()
			// Roadmap items made before the flag existed: the owner's posts that are only a title.
			if (name === 'roadmap_only' && env.OWNER_ID)
				await env.DB.prepare('UPDATE site_posts SET roadmap_only = 1 WHERE author_id = ?1 AND body = title').bind(env.OWNER_ID).run()
		}
	}
	await env.DB.batch(LATE_INDEXES.map(sql => env.DB.prepare(sql)))
	ready = true
}

const LIST_FIELDS = ['id', 'type', 'title', 'plugin', 'status', 'score', 'comments', 'pinned', 'locked', 'hidden',
	'duplicate_of', 'author_id', 'author_name', 'author_avatar', 'created_at', 'activity_at', 'status_at', 'meta']
/** The columns of a post in lists: everything but the full text, which is cut to an excerpt. */
const listColumns = (alias = '') =>
	[...LIST_FIELDS.map(f => alias + f), `substr(${alias}body, 1, 240) AS excerpt`].join(', ')
const LIST_COLUMNS = listColumns()

/* ---------- login ---------- */

let signingKey
async function key(env) {
	if (signingKey) return signingKey
	const secret = env.DISCORD_CLIENT_SECRET
	if (!secret) throw new HttpError('Login is not set up yet.', 503)
	const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`session:${secret}`))
	signingKey = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
	return signingKey
}

async function sign(env, payload) {
	const data = encodeText(JSON.stringify(payload))
	const signature = await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(data))
	return `${data}.${b64url(signature)}`
}

/** The signed-in user from the session cookie, checked without reading the database. */
async function viewer(request, env) {
	const token = cookies(request).ds
	if (!token || !env.DISCORD_CLIENT_SECRET) return null
	const [data, signature] = token.split('.')
	if (!data || !signature) return null
	try {
		const ok = await crypto.subtle.verify('HMAC', await key(env), fromB64url(signature), new TextEncoder().encode(data))
		if (!ok) return null
		const user = JSON.parse(decodeText(data))
		if (!user?.id || user.exp < Date.now()) return null
		return { ...user, owner: !!env.OWNER_ID && user.id === env.OWNER_ID }
	} catch {
		return null
	}
}

function avatarOf(user) {
	if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=96`
	const index = Number((BigInt(user.id) >> 22n) % 6n)
	return `https://cdn.discordapp.com/embed/avatars/${index}.png`
}

/** Sets the session cookie, plus a readable one the pages use to show who is signed in. */
async function signIn(env, profile, next) {
	const user = { id: profile.id, name: profile.name, avatar: profile.avatar, exp: Date.now() + 30 * DAY }
	const shown = encodeText(
		JSON.stringify({ id: user.id, name: user.name, avatar: user.avatar, owner: user.id === env.OWNER_ID }),
	)
	const headers = new Headers({ location: next })
	headers.append('set-cookie', cookie('ds', await sign(env, user), { maxAge: 30 * 86400 }))
	headers.append('set-cookie', cookie('du', shown, { maxAge: 30 * 86400, httpOnly: false }))
	headers.append('set-cookie', cookie('dst', '', { maxAge: 0 }))
	return new Response(null, { status: 302, headers })
}

const safeNext = next => (typeof next === 'string' && /^\/(?!\/)[\w\-./?=&%#]*$/.test(next) ? next : '/')

async function login(url, env) {
	if (env.DEV === '1' && env.DISCORD_CLIENT_ID === 'dev') return devChooser(url)
	if (!env.DISCORD_CLIENT_ID) return fail('Login is not set up yet.', 503)
	const state = b64url(crypto.getRandomValues(new Uint8Array(18)))
	const next = safeNext(url.searchParams.get('next'))
	const target = new URL('https://discord.com/oauth2/authorize')
	target.search = new URLSearchParams({
		client_id: env.DISCORD_CLIENT_ID,
		response_type: 'code',
		redirect_uri: `${url.origin}/api/auth/callback`,
		scope: 'identify',
		state,
		prompt: 'none',
	}).toString()
	return new Response(null, {
		status: 302,
		headers: { location: target.toString(), 'set-cookie': cookie('dst', `${state}~${encodeText(next)}`, { maxAge: 600 }) },
	})
}

async function callback(request, url, env) {
	const [state, next] = (cookies(request).dst ?? '').split('~')
	const back = message => Response.redirect(`${url.origin}/?login=${encodeURIComponent(message)}`, 302)
	if (url.searchParams.get('error')) return back('cancelled')
	if (!state || state !== url.searchParams.get('state')) return back('expired')
	// The secret is a runtime secret of the worker; a build variable of the same name never reaches it.
	if (!env.DISCORD_CLIENT_SECRET) return back('no-secret')
	const answer = await fetch('https://discord.com/api/oauth2/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			client_id: env.DISCORD_CLIENT_ID,
			client_secret: env.DISCORD_CLIENT_SECRET,
			grant_type: 'authorization_code',
			code: url.searchParams.get('code') ?? '',
			redirect_uri: `${url.origin}/api/auth/callback`,
		}),
	})
	const token = await answer.json().catch(() => null)
	if (!answer.ok || !token?.access_token) {
		// invalid_client: wrong secret; invalid_grant: the redirect URL in Discord differs, or the code was used.
		console.log('Discord token exchange failed', answer.status, token?.error, token?.error_description)
		return back(token?.error === 'invalid_client' ? 'bad-secret' : token?.error === 'invalid_grant' ? 'bad-redirect' : 'failed')
	}
	const me = await fetch('https://discord.com/api/users/@me', {
		headers: { authorization: `Bearer ${token.access_token}` },
	}).then(r => (r.ok ? r.json() : null))
	if (!me?.id) return back('failed')
	const profile = { id: me.id, name: clean(me.global_name || me.username, 40), username: clean(me.username, 40), avatar: avatarOf(me) }
	// The user list is only for names on posts: a database hiccup must not block the sign in.
	await remember(env, profile).catch(error => console.log('Could not save the user', String(error)))
	return signIn(env, profile, safeNext(next ? decodeText(next) : '/'))
}

async function remember(env, profile) {
	const now = Date.now()
	await env.DB.prepare(
		`INSERT INTO site_users (id, username, name, avatar, created_at, last_login) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
		ON CONFLICT(id) DO UPDATE SET username = ?2, name = ?3, avatar = ?4, last_login = ?5`,
	)
		.bind(profile.id, profile.username, profile.name, profile.avatar, now)
		.run()
}

function logout() {
	const headers = new Headers({ 'content-type': 'application/json' })
	headers.append('set-cookie', cookie('ds', '', { maxAge: 0 }))
	headers.append('set-cookie', cookie('du', '', { maxAge: 0, httpOnly: false }))
	return new Response('{"ok":true}', { headers })
}

/** Local development without a Discord app: pick a made-up account instead. */
function devChooser(url) {
	const next = encodeURIComponent(safeNext(url.searchParams.get('next')))
	const account = (as, label, hint) =>
		`<a href="/api/auth/dev?as=${as}&next=${next}"><b>${label}</b><span>${hint}</span></a>`
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in (local)</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c1530;color:#e9eeff;font:16px/1.5 system-ui,sans-serif}
main{width:min(420px,calc(100vw - 32px));display:grid;gap:10px}h1{font-size:1.4rem;margin:0 0 6px}p{margin:0 0 10px;color:#97a3c9}
a{display:grid;padding:14px 16px;border-radius:14px;background:#16214a;border:1px solid #2a3870;color:inherit;text-decoration:none}a:hover{border-color:#a3bdff}a span{color:#97a3c9;font-size:.9rem}</style>
<main><h1>Sign in on your computer</h1><p>Local preview only: choose a test account. On the real site this is Discord.</p>
${account('owner', 'dariussbezy (owner)', 'Moderation and statuses')}
${account('user', 'Test user', 'A normal account that posts and votes')}
${account('other', 'Another user', 'A second account, to test votes and replies')}</main>`,
		{ headers: { 'content-type': 'text/html; charset=utf-8' } },
	)
}

/** Local development only: sign in as a made-up user without Discord. */
async function devLogin(url, env) {
	const as = url.searchParams.get('as')
	const profiles = {
		owner: { id: env.OWNER_ID, name: 'dariussbezy', username: 'dariussbezy' },
		user: { id: '100000000000000001', name: 'Test user', username: 'tester' },
		other: { id: '100000000000000002', name: 'Another user', username: 'another' },
	}
	const profile = profiles[as] ?? profiles.user
	profile.avatar = avatarOf({ id: profile.id })
	await remember(env, profile)
	return signIn(env, profile, safeNext(url.searchParams.get('next')))
}

/** Signed in and not banned, or an error. */
async function writer(request, env) {
	const user = await viewer(request, env)
	if (!user) throw new HttpError('Sign in with Discord first.', 401)
	if (user.owner) return user
	const row = await env.DB.prepare('SELECT banned FROM site_users WHERE id = ?1').bind(user.id).first()
	if (row?.banned) throw new HttpError('Your account cannot post here.', 403)
	return user
}

async function owner(request, env) {
	const user = await viewer(request, env)
	if (!user?.owner) throw new HttpError('Only the owner can do that.', 403)
	return user
}

/* ---------- plugins (from the built catalog) ---------- */

let catalog
async function plugins(env, origin) {
	if (catalog) return catalog
	const response = await env.ASSETS.fetch(new URL('/data/plugins.json', origin))
	const list = response.ok ? await response.json() : []
	const found = new Map(list.map(p => [p.id, p]))
	// Kept for the life of the worker only when it loaded, so a failed read is tried again.
	if (found.size) catalog = found
	return found
}

/* ---------- edge cache for visitors who are not signed in ---------- */

async function cached(request, seconds, make) {
	const signedIn = !!cookies(request).ds
	const cache = typeof caches === 'undefined' ? null : caches.default
	if (!cache || signedIn) return make()
	const hit = await cache.match(request)
	if (hit) return hit
	const response = await make()
	if (response.ok) {
		const copy = new Response(response.body, response)
		copy.headers.set('cache-control', `public, max-age=${seconds}`)
		await cache.put(request, copy.clone())
		return copy
	}
	return response
}

/* ---------- posts ---------- */

function ftsQuery(text) {
	const words = String(text)
		.toLowerCase()
		.match(/[\p{L}\p{N}]{2,}/gu)
	return words ? words.slice(0, 8).map(w => `"${w}"*`).join(' ') : null
}

function shape(row) {
	if (!row) return row
	let meta = null
	try {
		meta = row.meta ? JSON.parse(row.meta) : null
	} catch {}
	return { ...row, meta }
}

async function votesOf(env, user, ids) {
	if (!user || !ids.length) return []
	const marks = ids.map((_, i) => `?${i + 2}`).join(',')
	const { results } = await env.DB.prepare(`SELECT post_id FROM site_votes WHERE user_id = ?1 AND post_id IN (${marks})`)
		.bind(user.id, ...ids)
		.all()
	return results.map(r => r.post_id)
}

async function listPosts(request, url, env) {
	const user = await viewer(request, env)
	const params = url.searchParams
	const type = params.get('type')
	const plugin = params.get('plugin')
	const status = params.get('status')
	const sort = params.get('sort') ?? 'top'
	const page = Math.max(0, Math.min(200, Number(params.get('page')) || 0))
	const where = []
	const binds = []
	const bind = value => {
		binds.push(value)
		return `?${binds.length}`
	}
	if (TYPES.includes(type)) where.push(`p.type = ${bind(type)}`)
	if (!user?.owner) where.push('p.hidden = 0')
	where.push('p.roadmap_only = 0')
	if (plugin) where.push(`p.plugin = ${bind(plugin)}`)
	if (status === 'active') where.push(`p.status NOT IN ('done','declined','duplicate','wontfix','cantrepro')`)
	else if (status === 'closed') where.push(`p.status IN ('done','declined','duplicate','wontfix','cantrepro')`)
	else if (status) where.push(`p.status = ${bind(status)}`)
	if (params.get('mine') === '1' && user) where.push(`p.author_id = ${bind(user.id)}`)
	if (/^\d{5,24}$/.test(params.get('author') ?? '')) where.push(`p.author_id = ${bind(params.get('author'))}`)
	const query = ftsQuery(params.get('q') ?? '')
	const order =
		sort === 'new' ? 'p.pinned DESC, p.id DESC' : sort === 'active' ? 'p.pinned DESC, p.activity_at DESC' : 'p.pinned DESC, p.score DESC, p.id DESC'
	const columns = listColumns('p.')
	const sql = query
		? `SELECT ${columns} FROM site_posts_fts f JOIN site_posts p ON p.id = f.rowid WHERE site_posts_fts MATCH ${bind(query)}${where.length ? ` AND ${where.join(' AND ')}` : ''} ORDER BY rank LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`
		: `SELECT ${columns} FROM site_posts p${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`
	const { results } = await env.DB.prepare(sql)
		.bind(...binds)
		.all()
	const posts = results.slice(0, PAGE).map(shape)
	return json({
		posts,
		more: results.length > PAGE,
		voted: await votesOf(env, user, posts.map(p => p.id)),
		people: await peopleOf(env, posts.map(p => p.author_id)),
		ownerId: env.OWNER_ID,
	})
}

async function similar(url, env) {
	const query = ftsQuery(url.searchParams.get('q') ?? '')
	if (!query) return json({ posts: [] })
	const { results } = await env.DB.prepare(
		`SELECT p.id, p.type, p.title, p.status, p.score, p.plugin FROM site_posts_fts f JOIN site_posts p ON p.id = f.rowid
		WHERE site_posts_fts MATCH ?1 AND p.hidden = 0 AND p.roadmap_only = 0 ORDER BY rank LIMIT 5`,
	)
		.bind(query)
		.all()
	return json({ posts: results })
}

async function getPost(request, env, id) {
	const user = await viewer(request, env)
	const post = shape(await env.DB.prepare('SELECT * FROM site_posts WHERE id = ?1').bind(id).first())
	if (!post || (post.hidden && !user?.owner && post.author_id !== user?.id)) return fail('This post does not exist or was removed.', 404)
	const [{ results: comments }, { results: reactions }] = await env.DB.batch([
		env.DB.prepare(
			`SELECT id, author_id, author_name, author_avatar, body, kind, answer, hidden, created_at, edited_at, reply_to,
			reply_name, reply_excerpt FROM site_comments WHERE post_id = ?1 ${user?.owner ? '' : 'AND hidden = 0'} ORDER BY id LIMIT 500`,
		).bind(id),
		env.DB.prepare(
			'SELECT comment_id, emoji, COUNT(*) AS n, SUM(user_id = ?2) AS mine FROM site_reactions WHERE post_id = ?1 GROUP BY comment_id, emoji',
		).bind(id, user?.id ?? ''),
	])
	let duplicate = null
	if (post.duplicate_of)
		duplicate = await env.DB.prepare('SELECT id, title, status FROM site_posts WHERE id = ?1').bind(post.duplicate_of).first()
	const following = user
		? !!(await env.DB.prepare('SELECT 1 FROM site_follows WHERE post_id = ?1 AND user_id = ?2').bind(id, user.id).first())
		: false
	return json({
		post,
		comments,
		reactions,
		duplicate,
		following,
		voted: (await votesOf(env, user, [post.id])).length > 0,
		people: await peopleOf(env, [post.author_id, ...comments.map(c => c.author_id)]),
		ownerId: env.OWNER_ID,
	})
}

async function rateLimit(env, user, table, perHour, perDay) {
	if (user.owner) return
	const now = Date.now()
	const row = await env.DB.prepare(
		`SELECT SUM(created_at > ?2) AS hour, COUNT(*) AS day FROM ${table} WHERE author_id = ?1 AND created_at > ?3`,
	)
		.bind(user.id, now - 3600000, now - DAY)
		.first()
	if ((row?.hour ?? 0) >= perHour || (row?.day ?? 0) >= perDay)
		throw new HttpError('You are posting a lot. Try again a bit later.', 429)
}

const PLATFORMS = ['android', 'ios', 'both']

function metaFor(type, input) {
	if (type === 'suggestion') return null
	const meta = {
		platform: PLATFORMS.includes(input.platform) ? input.platform : null,
		pluginVersion: clean(input.pluginVersion, 24) || null,
		discordVersion: clean(input.discordVersion, 40) || null,
		device: clean(input.device, 60) || null,
	}
	if (type === 'conflict') {
		const other = clean(input.otherUrl, 300)
		let parsed
		try {
			parsed = new URL(other)
		} catch {}
		if (!parsed || parsed.protocol !== 'https:') throw new HttpError('Paste the https link of the other plugin or its repository.')
		meta.otherName = clean(input.otherName, 80)
		if (!meta.otherName) throw new HttpError('Write the name of the other plugin.')
		meta.otherUrl = parsed.toString()
		meta.otherVersion = clean(input.otherVersion, 24) || null
	}
	return meta
}

/** Posts without an account share this author id; their name is whatever they typed. */
const GUEST_ID = 'guest'
const GUEST_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png'

/** A stand-in for the address a guest posts from, so it can be limited without storing it. */
async function guestKey(request, env) {
	const address = request.headers.get('cf-connecting-ip') ?? 'local'
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`guest:${env.DISCORD_CLIENT_SECRET ?? ''}:${address}`))
	return b64url(digest).slice(0, 22)
}

/** The author of a new post: the signed-in account, or a guest with a limit per address. */
async function poster(request, env, input) {
	const user = await viewer(request, env)
	if (user) return writer(request, env)
	const key = await guestKey(request, env)
	const now = Date.now()
	const [mine, all] = await env.DB.batch([
		env.DB.prepare('SELECT SUM(created_at > ?2) AS hour, COUNT(*) AS day FROM site_posts WHERE guest_key = ?1 AND created_at > ?3').bind(
			key,
			now - 3600000,
			now - DAY,
		),
		env.DB.prepare('SELECT COUNT(*) AS day FROM site_posts WHERE author_id = ?1 AND created_at > ?2').bind(GUEST_ID, now - DAY),
	])
	const own = mine.results[0] ?? {}
	if ((own.hour ?? 0) >= 3 || (own.day ?? 0) >= 6) throw new HttpError('You are posting a lot. Try again a bit later, or sign in with Discord.', 429)
	if ((all.results[0]?.day ?? 0) >= 40) throw new HttpError('Many people posted without signing in today. Sign in with Discord to post now.', 429)
	const name = clean(input.guestName, 32) || 'Guest'
	return { id: GUEST_ID, name, avatar: GUEST_AVATAR, guest: true, key }
}

async function createPost(request, url, env, context) {
	const input = await body(request)
	const user = await poster(request, env, input)
	const type = input.type
	if (!TYPES.includes(type)) throw new HttpError('Choose what you are posting.')
	const title = clean(input.title, 120)
	// The owner can add a roadmap item with only a title; everyone else describes what they post.
	const text = clean(input.body, 6000) || (user.owner ? title : '')
	if (title.length < 6) throw new HttpError('Write a title of at least 6 characters.')
	if (text.length < 10 && !user.owner) throw new HttpError('Describe it in at least 10 characters.')
	// The owner's own ideas can start straight in a roadmap column.
	const status = user.owner && STATUSES[type].includes(input.status) ? input.status : 'open'
	// Added from the Roadmap page: shown only there, not with the suggestions and reports.
	const roadmapOnly = user.owner && input.roadmapOnly === true
	const known = await plugins(env, url.origin)
	let plugin = input.plugin || null
	if (plugin && !known.has(plugin) && !(type === 'suggestion' && plugin === 'new')) throw new HttpError('Choose one of the plugins.')
	if (type !== 'suggestion' && !plugin) throw new HttpError('Choose the plugin this is about.')
	if (plugin === 'new') plugin = 'new'
	const meta = metaFor(type, input)
	if (!user.guest) await rateLimit(env, user, 'site_posts', 5, 15)
	const now = Date.now()
	const created = await env.DB.prepare(
		`INSERT INTO site_posts (type, title, body, plugin, meta, author_id, author_name, author_avatar, status, score,
		created_at, updated_at, activity_at, status_at, roadmap_only, guest_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?10, ?13, ?9, ?9, ?9, ?9, ?11, ?12)
		RETURNING id`,
	)
		.bind(type, title, text, plugin, meta ? JSON.stringify(meta) : null, user.id, user.name, user.avatar, now, status, roadmapOnly ? 1 : 0, user.guest ? user.key : null, user.guest ? 0 : 1)
		.first()
	// A guest has no account to vote, follow or count posts with.
	if (!user.guest)
		await env.DB.batch([
			env.DB.prepare('INSERT OR IGNORE INTO site_votes (post_id, user_id, at) VALUES (?1, ?2, ?3)').bind(created.id, user.id, now),
			env.DB.prepare('UPDATE site_users SET posts = posts + 1 WHERE id = ?1').bind(user.id),
			env.DB.prepare('INSERT OR IGNORE INTO site_follows (post_id, user_id, at) VALUES (?1, ?2, ?3)').bind(created.id, user.id, now),
		])
	if (env.DISCORD_WEBHOOK && !roadmapOnly) context.waitUntil(notify(env, url.origin, { id: created.id, type, title, text, plugin, user, known }))
	return json({ id: created.id }, 201)
}

const TYPE_NAMES = { suggestion: 'Suggestion', bug: 'Bug report', conflict: 'Conflict report' }
const TYPE_COLORS = { suggestion: 0x9fbaff, bug: 0xff7a8a, conflict: 0xf2c46d }

async function notify(env, origin, post) {
	const pluginName = post.plugin === 'new' ? 'New plugin idea' : (post.known.get(post.plugin)?.name ?? 'General')
	await fetch(env.DISCORD_WEBHOOK, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			allowed_mentions: { parse: [] },
			embeds: [
				{
					title: post.title.slice(0, 250),
					url: `${origin}/feedback/${post.id}`,
					description: post.text.slice(0, 400),
					color: TYPE_COLORS[post.type],
					author: { name: `${TYPE_NAMES[post.type]} · ${pluginName}` },
					footer: { text: post.user.guest ? `${post.user.name} (not signed in)` : post.user.name },
				},
			],
		}),
	}).catch(() => {})
}

async function vote(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	const post = await env.DB.prepare('SELECT id, hidden, locked FROM site_posts WHERE id = ?1').bind(id).first()
	if (!post || post.hidden) return fail('This post does not exist or was removed.', 404)
	if (input.up) {
		const added = await env.DB.prepare('INSERT OR IGNORE INTO site_votes (post_id, user_id, at) VALUES (?1, ?2, ?3)')
			.bind(id, user.id, Date.now())
			.run()
		if (added.meta.changes) await env.DB.prepare('UPDATE site_posts SET score = score + 1 WHERE id = ?1').bind(id).run()
	} else {
		const removed = await env.DB.prepare('DELETE FROM site_votes WHERE post_id = ?1 AND user_id = ?2').bind(id, user.id).run()
		if (removed.meta.changes) await env.DB.prepare('UPDATE site_posts SET score = score - 1 WHERE id = ?1').bind(id).run()
	}
	const row = await env.DB.prepare('SELECT score FROM site_posts WHERE id = ?1').bind(id).first()
	return json({ score: row.score, voted: !!input.up })
}

async function comment(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	const text = clean(input.body, 4000)
	if (text.length < 2) throw new HttpError('Write a comment first.')
	const post = await env.DB.prepare('SELECT id, title, hidden, locked FROM site_posts WHERE id = ?1').bind(id).first()
	if (!post || (post.hidden && !user.owner)) return fail('This post does not exist or was removed.', 404)
	if (post.locked && !user.owner) throw new HttpError('Comments are closed on this post.', 403)
	await rateLimit(env, user, 'site_comments', 20, 80)
	let replied = null
	if (input.reply_to)
		replied = await env.DB.prepare(
			"SELECT id, author_id, author_name, body FROM site_comments WHERE id = ?1 AND post_id = ?2 AND kind = 'comment'",
		)
			.bind(Number(input.reply_to), id)
			.first()
	const now = Date.now()
	const row = await env.DB.prepare(
		`INSERT INTO site_comments (post_id, author_id, author_name, author_avatar, body, created_at, reply_to, reply_name, reply_excerpt)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id, author_id, author_name, author_avatar, body, kind, answer, hidden,
		created_at, edited_at, reply_to, reply_name, reply_excerpt`,
	)
		.bind(id, user.id, user.name, user.avatar, text, now, replied?.id ?? null, replied?.author_name ?? null, replied ? replied.body.slice(0, 140) : null)
		.first()
	await env.DB.batch([
		env.DB.prepare('UPDATE site_posts SET comments = comments + 1, activity_at = ?2 WHERE id = ?1').bind(id, now),
		env.DB.prepare('UPDATE site_users SET comments = comments + 1 WHERE id = ?1').bind(user.id),
		env.DB.prepare('INSERT OR IGNORE INTO site_follows (post_id, user_id, at) VALUES (?1, ?2, ?3)').bind(id, user.id, now),
	])
	await notifyPost(env, post, user, {
		kind: 'comment',
		commentId: row.id,
		text: text.slice(0, 160),
		extra: replied ? [replied.author_id] : [],
		replyTo: replied?.author_id,
	})
	return json({ comment: row }, 201)
}

async function editPost(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	const post = await env.DB.prepare('SELECT * FROM site_posts WHERE id = ?1').bind(id).first()
	if (!post) return fail('This post does not exist or was removed.', 404)
	const mine = post.author_id === user.id
	if (!user.owner && !mine) throw new HttpError('You can only change your own posts.', 403)
	if (!user.owner && post.locked) throw new HttpError('This post is locked.', 403)
	const now = Date.now()
	const sets = []
	const binds = [id]
	const set = (column, value) => {
		binds.push(value)
		sets.push(`${column} = ?${binds.length}`)
	}
	const statements = []
	if (input.title != null) {
		const title = clean(input.title, 120)
		if (title.length < 6) throw new HttpError('Write a title of at least 6 characters.')
		set('title', title)
	}
	if (input.body != null) {
		const text = clean(input.body, 6000)
		if (text.length < 10) throw new HttpError('Describe it in at least 10 characters.')
		set('body', text)
	}
	if (user.owner) {
		if (input.status != null && input.status !== post.status) {
			if (!STATUSES[post.type].includes(input.status)) throw new HttpError('Unknown status.')
			set('status', input.status)
			set('status_at', now)
			set('activity_at', now)
			const note = clean(input.note, 2000)
			statements.push(
				env.DB.prepare(
					`INSERT INTO site_comments (post_id, author_id, author_name, author_avatar, body, kind, created_at)
					VALUES (?1, ?2, ?3, ?4, ?5, 'status', ?6)`,
				).bind(id, user.id, user.name, user.avatar, JSON.stringify({ from: post.status, to: input.status, note }), now),
				env.DB.prepare('UPDATE site_posts SET comments = comments + 1 WHERE id = ?1').bind(id),
			)
		}
		for (const flag of ['pinned', 'locked', 'hidden']) if (input[flag] != null) set(flag, input[flag] ? 1 : 0)
		if (input.plugin !== undefined) set('plugin', input.plugin || null)
		if (input.duplicate_of !== undefined) {
			const target = Number(input.duplicate_of) || null
			if (target === id) throw new HttpError('A post cannot be a duplicate of itself.')
			set('duplicate_of', target)
			if (target && post.status !== 'duplicate') {
				set('status', 'duplicate')
				set('status_at', now)
			}
		}
	}
	let newStatus = null
	if (user.owner) {
		if (input.released_in !== undefined) set('released_in', clean(input.released_in, 24) || null)
		if (input.status != null && input.status !== post.status) newStatus = input.status
		// The author gets credit (a badge) once, when their idea ships or their bug is confirmed.
		const creditable =
			post.type === 'suggestion' ? newStatus === 'done' : ['confirmed', 'progress', 'testing', 'done'].includes(newStatus)
		if (creditable && !post.credited && post.author_id !== env.OWNER_ID) {
			const column = post.type === 'suggestion' ? 'shipped' : 'confirmed'
			set('credited', 1)
			statements.push(env.DB.prepare(`UPDATE site_users SET ${column} = ${column} + 1 WHERE id = ?1`).bind(post.author_id))
		}
	}
	if (!sets.length) return json({ ok: true })
	set('updated_at', now)
	await env.DB.batch([env.DB.prepare(`UPDATE site_posts SET ${sets.join(', ')} WHERE id = ?1`).bind(...binds), ...statements])
	if (newStatus) await notifyPost(env, post, user, { kind: 'status', text: newStatus, extra: [post.author_id] })
	return getPost(request, env, id)
}

async function deletePost(request, env, id) {
	const user = await writer(request, env)
	const post = await env.DB.prepare('SELECT author_id FROM site_posts WHERE id = ?1').bind(id).first()
	if (!post) return fail('This post does not exist or was removed.', 404)
	if (!user.owner && post.author_id !== user.id) throw new HttpError('You can only delete your own posts.', 403)
	await env.DB.batch([
		env.DB.prepare('DELETE FROM site_votes WHERE post_id = ?1').bind(id),
		env.DB.prepare('DELETE FROM site_comments WHERE post_id = ?1').bind(id),
		env.DB.prepare('DELETE FROM site_posts WHERE id = ?1').bind(id),
	])
	return json({ ok: true })
}

async function editComment(request, env, id, remove) {
	const user = await writer(request, env)
	const row = await env.DB.prepare('SELECT id, post_id, author_id, kind FROM site_comments WHERE id = ?1').bind(id).first()
	if (!row) return fail('This comment does not exist.', 404)
	if (remove) {
		if (!user.owner && row.author_id !== user.id) throw new HttpError('You can only delete your own comments.', 403)
		await env.DB.batch([
			env.DB.prepare('DELETE FROM site_comments WHERE id = ?1').bind(id),
			env.DB.prepare('UPDATE site_posts SET comments = MAX(0, comments - 1) WHERE id = ?1').bind(row.post_id),
		])
		return json({ ok: true })
	}
	const input = await body(request)
	if (input.body != null) {
		if (row.author_id !== user.id && !user.owner) throw new HttpError('You can only change your own comments.', 403)
		if (row.kind !== 'comment') throw new HttpError('This line cannot be edited.')
		const text = clean(input.body, 4000)
		if (text.length < 2) throw new HttpError('Write a comment first.')
		const changed = await env.DB.prepare('UPDATE site_comments SET body = ?2, edited_at = ?3 WHERE id = ?1 RETURNING id, body, edited_at')
			.bind(id, text, Date.now())
			.first()
		return json({ comment: changed })
	}
	if (input.answer != null) {
		if (!user.owner) throw new HttpError('Only the owner can mark the answer.', 403)
		await env.DB.batch([
			env.DB.prepare('UPDATE site_comments SET answer = 0 WHERE post_id = ?1').bind(row.post_id),
			env.DB.prepare('UPDATE site_comments SET answer = ?2 WHERE id = ?1').bind(id, input.answer ? 1 : 0),
		])
	}
	if (input.hidden != null) {
		if (!user.owner) throw new HttpError('Only the owner can hide comments.', 403)
		await env.DB.prepare('UPDATE site_comments SET hidden = ?2 WHERE id = ?1').bind(id, input.hidden ? 1 : 0).run()
	}
	return json({ ok: true })
}

/* ---------- people, badges, follows, notifications ---------- */

/** Joined before this date: the Early supporter badge. */
const EARLY_UNTIL = Date.UTC(2027, 2, 1)

function badgesOf(user, env) {
	const badges = []
	if (user.id === env.OWNER_ID) badges.push('owner')
	if (user.shipped > 0) badges.push('idea')
	if (user.confirmed > 0) badges.push('hunter')
	if ((user.posts ?? 0) + (user.comments ?? 0) >= 10) badges.push('regular')
	if (user.created_at < EARLY_UNTIL) badges.push('early')
	return badges
}

/** Badges of the authors on a page, read in one query. */
async function peopleOf(env, ids) {
	const unique = [...new Set(ids.filter(Boolean))].slice(0, 90)
	if (!unique.length) return {}
	const marks = unique.map((_, i) => `?${i + 1}`).join(',')
	const { results } = await env.DB.prepare(
		`SELECT id, created_at, posts, comments, shipped, confirmed FROM site_users WHERE id IN (${marks})`,
	)
		.bind(...unique)
		.all()
	return Object.fromEntries(results.map(u => [u.id, { badges: badgesOf(u, env) }]))
}

async function profile(env, id) {
	const user = await env.DB.prepare(
		'SELECT id, name, avatar, created_at, posts, comments, shipped, confirmed FROM site_users WHERE id = ?1',
	)
		.bind(id)
		.first()
	if (!user) return fail('This person has not posted here.', 404)
	const { results: posts } = await env.DB.prepare(
		`SELECT ${LIST_COLUMNS} FROM site_posts WHERE author_id = ?1 AND hidden = 0 AND roadmap_only = 0 ORDER BY id DESC LIMIT 30`,
	)
		.bind(id)
		.all()
	return json({ user: { ...user, badges: badgesOf(user, env) }, posts: posts.map(shape), ownerId: env.OWNER_ID })
}

async function follow(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	if (input.on)
		await env.DB.prepare('INSERT OR IGNORE INTO site_follows (post_id, user_id, at) VALUES (?1, ?2, ?3)')
			.bind(id, user.id, Date.now())
			.run()
	else await env.DB.prepare('DELETE FROM site_follows WHERE post_id = ?1 AND user_id = ?2').bind(id, user.id).run()
	return json({ following: !!input.on })
}

/** Tells everyone following a post (and anyone in `extra`) what happened, except the person who did it. */
async function notifyPost(env, post, actor, { kind, text, commentId = null, extra = [], replyTo = null }) {
	const { results } = await env.DB.prepare('SELECT user_id FROM site_follows WHERE post_id = ?1 LIMIT 200').bind(post.id).all()
	const people = new Set([...results.map(r => r.user_id), ...extra.filter(Boolean)])
	people.delete(actor.id)
	if (!people.size) return
	const now = Date.now()
	await env.DB.batch(
		[...people].map(userId =>
			env.DB.prepare(
				`INSERT INTO site_notifications (user_id, post_id, comment_id, kind, actor_name, actor_avatar, title, text, created_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
			).bind(userId, post.id, commentId, userId === replyTo ? 'reply' : kind, actor.name, actor.avatar, post.title, text, now),
		),
	)
}

async function notifications(request, env) {
	const user = await viewer(request, env)
	if (!user) return json({ unread: 0, items: [] })
	const [unread, items] = await env.DB.batch([
		env.DB.prepare('SELECT COUNT(*) AS n FROM site_notifications WHERE user_id = ?1 AND read = 0').bind(user.id),
		env.DB.prepare(
			`SELECT id, post_id, comment_id, kind, actor_name, actor_avatar, title, text, read, created_at FROM site_notifications
			WHERE user_id = ?1 ORDER BY id DESC LIMIT 30`,
		).bind(user.id),
	])
	return json({ unread: unread.results[0]?.n ?? 0, items: items.results })
}

async function markRead(request, env) {
	const user = await viewer(request, env)
	if (!user) throw new HttpError('Sign in with Discord first.', 401)
	const input = await body(request)
	if (input.id)
		await env.DB.prepare('UPDATE site_notifications SET read = 1 WHERE id = ?1 AND user_id = ?2').bind(Number(input.id), user.id).run()
	else await env.DB.prepare('UPDATE site_notifications SET read = 1 WHERE user_id = ?1 AND read = 0').bind(user.id).run()
	// Read notifications older than 60 days go, so the table stays small.
	await env.DB.prepare('DELETE FROM site_notifications WHERE user_id = ?1 AND read = 1 AND created_at < ?2')
		.bind(user.id, Date.now() - 60 * DAY)
		.run()
	return json({ ok: true })
}

async function react(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	if (!REACTIONS.includes(input.emoji)) throw new HttpError('Choose one of the reactions.')
	const row = await env.DB.prepare("SELECT post_id FROM site_comments WHERE id = ?1 AND kind = 'comment'").bind(id).first()
	if (!row) return fail('This comment does not exist.', 404)
	if (input.on)
		await env.DB.prepare('INSERT OR IGNORE INTO site_reactions (comment_id, user_id, emoji, post_id, at) VALUES (?1, ?2, ?3, ?4, ?5)')
			.bind(id, user.id, input.emoji, row.post_id, Date.now())
			.run()
	else
		await env.DB.prepare('DELETE FROM site_reactions WHERE comment_id = ?1 AND user_id = ?2 AND emoji = ?3')
			.bind(id, user.id, input.emoji)
			.run()
	const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM site_reactions WHERE comment_id = ?1 AND emoji = ?2')
		.bind(id, input.emoji)
		.first()
	return json({ n: count.n, mine: !!input.on })
}

/* ---------- known issues and plugin health ---------- */

const SEVERITIES = ['info', 'warn', 'bad']

async function issues(env) {
	const { results } = await env.DB.prepare(
		'SELECT id, plugin, text, severity, post_id, created_at FROM site_issues WHERE active = 1 ORDER BY id DESC LIMIT 100',
	).all()
	return json({ issues: results })
}

async function addIssue(request, url, env) {
	const input = await body(request)
	const known = await plugins(env, url.origin)
	if (!known.has(input.plugin)) throw new HttpError('Choose one of the plugins.')
	const text = clean(input.text, 300)
	if (text.length < 4) throw new HttpError('Write what is wrong.')
	const severity = SEVERITIES.includes(input.severity) ? input.severity : 'warn'
	await env.DB.prepare('INSERT INTO site_issues (plugin, text, severity, post_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
		.bind(input.plugin, text, severity, Number(input.post_id) || null, Date.now())
		.run()
	return issues(env)
}

/** Each plugin's health, from the known issues the owner added: the worst one wins. */
async function health(url, env) {
	const known = await plugins(env, url.origin)
	const out = {}
	for (const [id] of known) out[id] = { status: 'ok' }
	const { results } = await env.DB.prepare('SELECT plugin, severity FROM site_issues WHERE active = 1').all()
	const rank = { ok: 0, info: 1, warn: 2, bad: 3 }
	for (const issue of results) {
		const entry = out[issue.plugin]
		if (entry && rank[issue.severity] > rank[entry.status]) entry.status = issue.severity
	}
	return json({ plugins: out, updated: Date.now() })
}

/* ---------- polls ---------- */

async function polls(request, env) {
	const user = await viewer(request, env)
	const now = Date.now()
	const { results } = await env.DB.prepare('SELECT * FROM site_polls ORDER BY id DESC LIMIT 12').all()
	const list = results.map(p => ({ ...p, options: JSON.parse(p.options), open: !p.closed && (!p.closes_at || p.closes_at > now) }))
	const shown = [...list.filter(p => p.open), ...list.filter(p => !p.open).slice(0, 4)]
	if (!shown.length) return json({ polls: [] })
	const ids = shown.map(p => p.id)
	const marks = ids.map((_, i) => `?${i + 1}`).join(',')
	const [counts, mine] = await env.DB.batch([
		env.DB.prepare(`SELECT poll_id, choice, votes FROM site_poll_counts WHERE poll_id IN (${marks})`).bind(...ids),
		env.DB.prepare(`SELECT poll_id, choice FROM site_poll_votes WHERE user_id = ?${ids.length + 1} AND poll_id IN (${marks})`).bind(
			...ids,
			user?.id ?? '',
		),
	])
	for (const poll of shown) {
		poll.votes = poll.options.map((_, i) => counts.results.find(c => c.poll_id === poll.id && c.choice === i)?.votes ?? 0)
		poll.mine = mine.results.find(m => m.poll_id === poll.id)?.choice ?? null
	}
	return json({ polls: shown })
}

async function createPoll(request, env) {
	const input = await body(request)
	const question = clean(input.question, 140)
	const options = (Array.isArray(input.options) ? input.options : [])
		.map(o => clean(o, 80))
		.filter(Boolean)
		.slice(0, 6)
	if (question.length < 5) throw new HttpError('Write the question.')
	if (options.length < 2) throw new HttpError('Give at least 2 options.')
	const days = Math.max(0, Math.min(60, Number(input.days) || 0))
	const now = Date.now()
	await env.DB.prepare('INSERT INTO site_polls (question, options, closes_at, created_at) VALUES (?1, ?2, ?3, ?4)')
		.bind(question, JSON.stringify(options), days ? now + days * DAY : null, now)
		.run()
	return polls(request, env)
}

async function editPoll(request, env, id, remove) {
	if (remove) {
		await env.DB.batch(
			['site_poll_votes', 'site_poll_counts'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE poll_id = ?1`).bind(id)).concat(
				env.DB.prepare('DELETE FROM site_polls WHERE id = ?1').bind(id),
			),
		)
		return polls(request, env)
	}
	const input = await body(request)
	if (input.closed != null) await env.DB.prepare('UPDATE site_polls SET closed = ?2 WHERE id = ?1').bind(id, input.closed ? 1 : 0).run()
	return polls(request, env)
}

async function votePoll(request, env, id) {
	const user = await writer(request, env)
	const input = await body(request)
	const poll = await env.DB.prepare('SELECT * FROM site_polls WHERE id = ?1').bind(id).first()
	if (!poll) return fail('This poll does not exist.', 404)
	if (poll.closed || (poll.closes_at && poll.closes_at < Date.now())) throw new HttpError('This poll is closed.')
	const choice = Number(input.choice)
	if (!Number.isInteger(choice) || choice < 0 || choice >= JSON.parse(poll.options).length)
		throw new HttpError('Choose one of the options.')
	const before = await env.DB.prepare('SELECT choice FROM site_poll_votes WHERE poll_id = ?1 AND user_id = ?2').bind(id, user.id).first()
	const statements = []
	if (before)
		statements.push(
			env.DB.prepare('UPDATE site_poll_counts SET votes = votes - 1 WHERE poll_id = ?1 AND choice = ?2').bind(id, before.choice),
			env.DB.prepare('DELETE FROM site_poll_votes WHERE poll_id = ?1 AND user_id = ?2').bind(id, user.id),
			env.DB.prepare('UPDATE site_polls SET total = total - 1 WHERE id = ?1').bind(id),
		)
	// Tapping your own choice again takes the vote back.
	if (before?.choice !== choice)
		statements.push(
			env.DB.prepare('INSERT INTO site_poll_votes (poll_id, user_id, choice, at) VALUES (?1, ?2, ?3, ?4)').bind(id, user.id, choice, Date.now()),
			env.DB.prepare(
				'INSERT INTO site_poll_counts (poll_id, choice, votes) VALUES (?1, ?2, 1) ON CONFLICT(poll_id, choice) DO UPDATE SET votes = votes + 1',
			).bind(id, choice),
			env.DB.prepare('UPDATE site_polls SET total = total + 1 WHERE id = ?1').bind(id),
		)
	await env.DB.batch(statements)
	return polls(request, env)
}

/** Posts the owner marked as released in a version, for the changelog pages. */
async function released(env) {
	const { results } = await env.DB.prepare(
		`SELECT id, type, title, plugin, released_in, author_id, author_name, author_avatar FROM site_posts
		WHERE released_in IS NOT NULL AND hidden = 0 ORDER BY status_at DESC LIMIT 300`,
	).all()
	return json({ posts: results, ownerId: env.OWNER_ID })
}

/* ---------- roadmap and public numbers ---------- */

async function roadmap(env) {
	const since = Date.now() - 75 * DAY
	const results = await env.DB.batch(
		ROADMAP.map(status =>
			env.DB.prepare(
				`SELECT ${LIST_COLUMNS} FROM site_posts WHERE status = ?1 AND hidden = 0 ${status === 'done' ? 'AND status_at > ?2' : ''}
				ORDER BY status_at DESC LIMIT 60`,
			).bind(...(status === 'done' ? [status, since] : [status])),
		),
	)
	return json({ columns: Object.fromEntries(ROADMAP.map((status, i) => [status, results[i].results.map(shape)])) })
}

/** How many suggestions, bugs and conflicts were posted, for the home page. */
async function publicStats(env) {
	const posts = {}
	const { results } = await env.DB.prepare('SELECT type, COUNT(*) AS n FROM site_posts WHERE hidden = 0 AND roadmap_only = 0 GROUP BY type').all()
	for (const row of results) posts[row.type] = row.n
	return json({ posts })
}

/* ---------- owner ---------- */

async function inbox(env) {
	const [posts, comments] = await env.DB.batch([
		env.DB.prepare(`SELECT ${LIST_COLUMNS} FROM site_posts ORDER BY id DESC LIMIT 40`),
		env.DB.prepare(
			`SELECT c.id, c.post_id, c.author_id, c.author_name, c.author_avatar, c.body, c.kind, c.created_at, p.title
			FROM site_comments c JOIN site_posts p ON p.id = c.post_id WHERE c.kind = 'comment' ORDER BY c.id DESC LIMIT 40`,
		),
	])
	return json({ posts: posts.results.map(shape), comments: comments.results, ownerId: env.OWNER_ID })
}

async function people(url, env) {
	const q = clean(url.searchParams.get('q') ?? '', 40)
	const statement = q
		? env.DB.prepare('SELECT * FROM site_users WHERE name LIKE ?1 OR username LIKE ?1 OR id = ?2 ORDER BY last_login DESC LIMIT 60').bind(
				`%${q}%`,
				q,
			)
		: env.DB.prepare('SELECT * FROM site_users ORDER BY last_login DESC LIMIT 60')
	const { results } = await statement.all()
	return json({ users: results })
}

async function ban(request, env, id) {
	const input = await body(request)
	if (id === env.OWNER_ID) throw new HttpError('You cannot ban yourself.')
	const statements = [env.DB.prepare('UPDATE site_users SET banned = ?2 WHERE id = ?1').bind(id, input.banned ? 1 : 0)]
	if (input.banned && input.hidePosts)
		statements.push(env.DB.prepare('UPDATE site_posts SET hidden = 1 WHERE author_id = ?1').bind(id))
	await env.DB.batch(statements)
	return json({ ok: true })
}

/* ---------- testers ---------- */

const PLATFORM_NAMES = { android: 'Android', ios: 'iPhone or iPad', both: 'Android and iPhone' }

const testerOut = (row, withRepo) =>
	row && {
		status: row.status,
		platform: row.platform,
		device: row.device,
		uses: row.uses,
		why: row.why,
		note: row.note,
		created_at: row.created_at,
		decided_at: row.decided_at,
		applyAgainAt: ['declined', 'removed'].includes(row.status) ? (row.decided_at ?? row.created_at) + REAPPLY_AFTER : null,
		...(withRepo && row.status === 'approved' ? { repo: TESTING_REPO } : {}),
	}

async function testerMe(request, env) {
	const user = await viewer(request, env)
	if (!user) return json({ application: null })
	if (user.owner) return json({ application: { status: 'approved', owner: true, repo: TESTING_REPO } })
	const row = await env.DB.prepare('SELECT * FROM site_testers WHERE user_id = ?1').bind(user.id).first()
	return json({ application: testerOut(row, true) })
}

async function applyTester(request, url, env, context) {
	const user = await writer(request, env)
	const input = await body(request)
	const platform = PLATFORMS.includes(input.platform) ? input.platform : ''
	const device = clean(input.device, 60)
	const uses = clean(input.uses, 300)
	const why = clean(input.why, 1000)
	if (!platform) throw new HttpError('Choose your phone.')
	if (why.length < 20) throw new HttpError('Tell a bit more about why you want to test (at least 20 characters).')
	const before = await env.DB.prepare('SELECT status, created_at, decided_at FROM site_testers WHERE user_id = ?1').bind(user.id).first()
	if (before?.status === 'approved') throw new HttpError('You are already a tester.')
	if (before && ['declined', 'removed'].includes(before.status) && (before.decided_at ?? before.created_at) + REAPPLY_AFTER > Date.now())
		throw new HttpError('You can apply again a week after the last answer.')
	const profile = await env.DB.prepare('SELECT username FROM site_users WHERE id = ?1').bind(user.id).first()
	const now = Date.now()
	await env.DB.prepare(
		`INSERT INTO site_testers (user_id, name, username, avatar, platform, device, uses, why, status, note, created_at, decided_at)
		VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', NULL, ?9, NULL)
		ON CONFLICT(user_id) DO UPDATE SET name = ?2, username = ?3, avatar = ?4, platform = ?5, device = ?6, uses = ?7, why = ?8,
			status = 'pending', note = NULL, created_at = ?9, decided_at = NULL`,
	)
		.bind(user.id, user.name, profile?.username ?? null, user.avatar, platform, device, uses, why, now)
		.run()
	if (env.DISCORD_WEBHOOK && before?.status !== 'pending')
		context.waitUntil(
			fetch(env.DISCORD_WEBHOOK, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					allowed_mentions: { parse: [] },
					embeds: [
						{
							title: `Tester application from ${user.name}`.slice(0, 250),
							url: `${url.origin}/admin`,
							description: why.slice(0, 400),
							color: 0x7fe0b4,
							author: { name: `Testers · ${PLATFORM_NAMES[platform]}${device ? ` · ${device}` : ''}` },
							footer: { text: uses ? `Uses: ${uses.slice(0, 200)}` : 'Tester application' },
						},
					],
				}),
			}).catch(() => {}),
		)
	return testerMe(request, env)
}

async function leaveTester(request, env) {
	const user = await writer(request, env)
	await env.DB.prepare('DELETE FROM site_testers WHERE user_id = ?1').bind(user.id).run()
	return json({ application: null })
}

async function adminTesters(env) {
	const { results } = await env.DB.prepare(
		`SELECT * FROM site_testers ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, created_at DESC LIMIT 300`,
	).all()
	return json({ testers: results, repo: TESTING_REPO })
}

const TESTER_NOTES = {
	approved: 'You are now a tester. Open the Testers page for the testing repository link.',
	declined: 'Your tester application was not accepted this time.',
	removed: 'You are no longer a tester.',
}

async function decideTester(request, env, id, actor) {
	const input = await body(request)
	const status = TESTER_STATUSES.includes(input.status) && input.status !== 'pending' ? input.status : ''
	if (!status) throw new HttpError('Choose approve, decline or remove.')
	const row = await env.DB.prepare('SELECT status FROM site_testers WHERE user_id = ?1').bind(id).first()
	if (!row) return fail('This application does not exist.', 404)
	const note = clean(input.note, 300) || null
	const now = Date.now()
	await env.DB.batch([
		env.DB.prepare('UPDATE site_testers SET status = ?2, note = ?3, decided_at = ?4 WHERE user_id = ?1').bind(id, status, note, now),
		env.DB.prepare(
			`INSERT INTO site_notifications (user_id, post_id, comment_id, kind, actor_name, actor_avatar, title, text, created_at)
			VALUES (?1, NULL, NULL, 'tester', ?2, ?3, ?4, ?5, ?6)`,
		).bind(id, actor.name, actor.avatar, TESTER_NOTES[status], note, now),
	])
	return adminTesters(env)
}

/* ---------- link previews for /feedback/<id> and /u/<id> ---------- */

/** Link preview bots ask for the page even when they do not say they want HTML. */
const PREVIEW_BOTS = /discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|linkedinbot|embedly/i

/**
 * The home page doubles as the repository URL: Valenced fetches the address as typed, without
 * adding /index.json, and never asks for HTML. Browsers and link previews get the page.
 * /index.json itself stays a static file, so links that end with it keep working.
 */
function repositoryRequest(request) {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	if ((request.headers.get('accept') ?? '').includes('text/html')) return false
	return !PREVIEW_BOTS.test(request.headers.get('user-agent') ?? '')
}

async function homePage(request, url, env) {
	const index = repositoryRequest(request)
	// Same request (and so the same If-None-Match), only the file differs: a 304 still works.
	const asset = await env.ASSETS.fetch(index ? new Request(new URL('/index.json', url.origin), request) : request)
	const response = new Response(asset.body, asset)
	response.headers.append('vary', 'Accept, User-Agent')
	return response
}

const PAGE_HEADERS = {
	'content-type': 'text/html; charset=utf-8',
	'cache-control': 'no-cache',
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'strict-origin-when-cross-origin',
	// Same policy as the static pages (static/_headers).
	'content-security-policy':
		"default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https://cdn.discordapp.com; connect-src 'self' https://cloudflareinsights.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

const escapeHtml = value =>
	String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

async function personPage(url, env, id) {
	const page = await env.ASSETS.fetch(new URL('/person', url.origin))
	let html = await page.text()
	const user = await env.DB.prepare('SELECT name, posts FROM site_users WHERE id = ?1').bind(id).first()
	if (user) {
		const title = `${user.name} · dariussbezy's Plugins`
		html = html
			.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
			.replace(/(<meta property="og:title" content=")[^"]*/, `$1${escapeHtml(title)}`)
			.replace(/(<meta name="description" content=")[^"]*/, `$1${escapeHtml(`${user.name}'s posts and badges.`)}`)
			.replace(/(<meta property="og:description" content=")[^"]*/, `$1${escapeHtml(`${user.name}'s posts and badges.`)}`)
	}
	return new Response(html, { status: user ? 200 : 404, headers: PAGE_HEADERS })
}

async function threadPage(request, url, env, id) {
	const page = await env.ASSETS.fetch(new URL('/thread', url.origin))
	let html = await page.text()
	const post = await env.DB.prepare('SELECT title, body, type, hidden FROM site_posts WHERE id = ?1').bind(id).first()
	if (post && !post.hidden) {
		const title = `${post.title} · ${TYPE_NAMES[post.type]}`
		const description = post.body.replace(/[*`]/g, '').replace(/\s+/g, ' ').slice(0, 180)
		html = html
			.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
			.replace(/(<meta property="og:title" content=")[^"]*/, `$1${escapeHtml(title)}`)
			.replace(/(<meta name="description" content=")[^"]*/, `$1${escapeHtml(description)}`)
			.replace(/(<meta property="og:description" content=")[^"]*/, `$1${escapeHtml(description)}`)
			.replace(/(<meta property="og:url" content=")[^"]*/, `$1${escapeHtml(url.toString())}`)
	}
	return new Response(html, {
		status: post ? 200 : 404,
		headers: PAGE_HEADERS,
	})
}

/* ---------- router ---------- */

export default {
	async fetch(request, env, context) {
		const url = new URL(request.url)
		const path = url.pathname
		const method = request.method
		try {
			const thread = path.match(/^\/feedback\/(\d+)$/)
			const person = path.match(/^\/u\/(\d{5,24})$/)
			if (path === '/') return await homePage(request, url, env)
			if (!path.startsWith('/api/') && !thread && !person) return env.ASSETS.fetch(request)
			if (thread || person) {
				// The page itself never depends on the database: without it, it opens without the link preview.
				try {
					await setup(env)
					return thread ? await threadPage(request, url, env, Number(thread[1])) : await personPage(url, env, person[1])
				} catch {
					const shell = await env.ASSETS.fetch(new URL(thread ? '/thread' : '/person', url.origin))
					return new Response(shell.body, { headers: PAGE_HEADERS })
				}
			}
			await setup(env)
			// Changes only from this site's own pages: another site cannot act with the visitor's login.
			if (method !== 'GET' && request.headers.get('origin') !== url.origin) return fail('Forbidden.', 403)

			if (path === '/api/auth/login') return await login(url, env)
			if (path === '/api/auth/callback') return await callback(request, url, env)
			if (path === '/api/auth/logout' && method === 'POST') return logout()
			if (path === '/api/auth/dev' && env.DEV === '1') return await devLogin(url, env)
			if (path === '/api/me') return json({ user: await viewer(request, env) })

			if (path === '/api/posts' && method === 'GET') return await cached(request, 20, () => listPosts(request, url, env))
			if (path === '/api/posts' && method === 'POST') return await createPost(request, url, env, context)
			if (path === '/api/similar') return await similar(url, env)
			if (path === '/api/roadmap') return await cached(request, 60, () => roadmap(env))
			if (path === '/api/public-stats') return await cached(request, 900, () => publicStats(env))

			if (path === '/api/notifications' && method === 'GET') return await notifications(request, env)
			if (path === '/api/notifications/read' && method === 'POST') return await markRead(request, env)
			if (path === '/api/issues' && method === 'GET') return await cached(request, 120, () => issues(env))
			if (path === '/api/health') return await cached(request, 1800, () => health(url, env))
			if (path === '/api/released') return await cached(request, 300, () => released(env))
			if (path === '/api/polls' && method === 'GET') return await cached(request, 30, () => polls(request, env))
			if (path === '/api/testers/me' && method === 'GET') return await testerMe(request, env)
			if (path === '/api/testers/me' && method === 'POST') return await applyTester(request, url, env, context)
			if (path === '/api/testers/me' && method === 'DELETE') return await leaveTester(request, env)
			const user = path.match(/^\/api\/users\/(\d{5,24})$/)
			if (user) return await cached(request, 60, () => profile(env, user[1]))
			const poll = path.match(/^\/api\/polls\/(\d+)(\/vote)?$/)
			if (poll && poll[2] && method === 'POST') return await votePoll(request, env, Number(poll[1]))
			if (path === '/api/polls' && method === 'POST') {
				await owner(request, env)
				return await createPoll(request, env)
			}
			if (poll && !poll[2] && (method === 'PATCH' || method === 'DELETE')) {
				await owner(request, env)
				return await editPoll(request, env, Number(poll[1]), method === 'DELETE')
			}
			if (path === '/api/issues' && method === 'POST') {
				await owner(request, env)
				return await addIssue(request, url, env)
			}
			const issue = path.match(/^\/api\/issues\/(\d+)$/)
			if (issue && method === 'DELETE') {
				await owner(request, env)
				await env.DB.prepare('UPDATE site_issues SET active = 0 WHERE id = ?1').bind(Number(issue[1])).run()
				return await issues(env)
			}

			const post = path.match(/^\/api\/posts\/(\d+)(\/vote|\/comments|\/follow)?$/)
			if (post) {
				const id = Number(post[1])
				if (!post[2] && method === 'GET') return await getPost(request, env, id)
				if (!post[2] && method === 'PATCH') return await editPost(request, env, id)
				if (!post[2] && method === 'DELETE') return await deletePost(request, env, id)
				if (post[2] === '/vote' && method === 'POST') return await vote(request, env, id)
				if (post[2] === '/comments' && method === 'POST') return await comment(request, env, id)
				if (post[2] === '/follow' && method === 'POST') return await follow(request, env, id)
			}
			const reaction = path.match(/^\/api\/comments\/(\d+)\/react$/)
			if (reaction && method === 'POST') return await react(request, env, Number(reaction[1]))
			const note = path.match(/^\/api\/comments\/(\d+)$/)
			if (note && method === 'PATCH') return await editComment(request, env, Number(note[1]), false)
			if (note && method === 'DELETE') return await editComment(request, env, Number(note[1]), true)

			if (path.startsWith('/api/admin/')) {
				await owner(request, env)
				if (path === '/api/admin/inbox') return await inbox(env)
				if (path === '/api/admin/users') return await people(url, env)
				if (path === '/api/admin/testers') return await adminTesters(env)
				const tester = path.match(/^\/api\/admin\/testers\/(\d{5,24})$/)
				if (tester && method === 'POST') return await decideTester(request, env, tester[1], await owner(request, env))
				const banned = path.match(/^\/api\/admin\/users\/(\d+)\/ban$/)
				if (banned && method === 'POST') return await ban(request, env, banned[1])
			}
			return fail('Not found.', 404)
		} catch (error) {
			if (error instanceof HttpError) return fail(error.message, error.status)
			console.error(error)
			// The reason is a database or code message (never a secret), so a failure can be diagnosed from the page.
			return json({ error: 'Something went wrong on the server. Try again in a moment.', reason: String(error?.message ?? error).slice(0, 300) }, 500)
		}
	},
}
