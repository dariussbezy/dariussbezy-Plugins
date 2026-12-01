// Plugin statistics: plugins POST a small report, the owner reads them on a password page.
// Cloudflare Worker with a D1 database bound as DB and a secret DASH_PASSWORD.
//
// Endpoints
//   POST /report        one plugin, from plugins built before the shared report (kept working)
//   POST /v2/report     every plugin of one device: versions, settings, errors, what is installed
//   POST /v2/stop       a plugin was turned off, removed or reloaded
//   GET  /v2/poll?u=ID  whether the owner asked this user for a fresh report
//   GET  /              the dashboard (password)
//   GET  /api/data      everything the dashboard shows (password)
//   POST /api/refresh   ask one user (or everyone) for a fresh report (password)
//   POST /api/forget    delete one user, or one plugin of one user (password)
//   POST /api/start-over delete everything and ask every known device to report again (password)
//   POST /reset         delete the reports of one plugin or all (password)

const MAX_BODY = 32 * 1024
const DAY = 24 * 60 * 60 * 1000
/** Events and daily activity older than this are deleted. */
const KEEP = 120 * DAY

const TABLES = [
	`CREATE TABLE IF NOT EXISTS reports (plugin TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT, plugin_version TEXT, platform TEXT, os_version TEXT, discord_version TEXT, valenced_version TEXT, settings TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, PRIMARY KEY (plugin, user_id))`,
	`CREATE TABLE IF NOT EXISTS users (user_id TEXT PRIMARY KEY, username TEXT, platform TEXT, os_version TEXT, device TEXT, locale TEXT, discord_version TEXT, valenced_version TEXT, lib INTEGER, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, last_reason TEXT, refresh_requested INTEGER, refresh_done INTEGER)`,
	`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_id TEXT NOT NULL, plugin TEXT, kind TEXT NOT NULL, detail TEXT)`,
	`CREATE INDEX IF NOT EXISTS events_at ON events (at)`,
	`CREATE INDEX IF NOT EXISTS events_user ON events (user_id, at)`,
	`CREATE TABLE IF NOT EXISTS errors (plugin TEXT NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL, message TEXT, place TEXT, version TEXT, count INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (plugin, user_id, key))`,
	`CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, plugin TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (day, plugin, user_id))`,
	// Devices asked to report again after "Start over", kept apart so no old data stays.
	`CREATE TABLE IF NOT EXISTS pending (user_id TEXT PRIMARY KEY, requested_at INTEGER NOT NULL)`,
	// Each report looks up the plugins of one user; without this index that read the whole table.
	`CREATE INDEX IF NOT EXISTS reports_user ON reports (user_id)`,
	// Users per day and plugin, kept up to date by triggers, so the chart does not count the daily table row by row.
	`CREATE TABLE IF NOT EXISTS daily_totals (day TEXT NOT NULL, plugin TEXT NOT NULL, users INTEGER NOT NULL, PRIMARY KEY (day, plugin))`,
	`CREATE TRIGGER IF NOT EXISTS daily_added AFTER INSERT ON daily BEGIN
		INSERT OR IGNORE INTO daily_totals (day, plugin, users) VALUES (NEW.day, NEW.plugin, 0);
		UPDATE daily_totals SET users = users + 1 WHERE day = NEW.day AND plugin = NEW.plugin;
	END`,
	`CREATE TRIGGER IF NOT EXISTS daily_removed AFTER DELETE ON daily BEGIN
		UPDATE daily_totals SET users = users - 1 WHERE day = OLD.day AND plugin = OLD.plugin;
	END`,
]
/** Columns added to `reports` after the first version. */
const REPORT_COLUMNS = {
	state: 'TEXT',
	state_at: 'INTEGER',
	installed: 'INTEGER',
	started_at: 'INTEGER',
	errors_total: 'INTEGER',
	last_error_at: 'INTEGER',
	lib: 'INTEGER',
}

let ready = false
async function setup(env) {
	if (ready) return
	await env.DB.batch(TABLES.map(sql => env.DB.prepare(sql)))
	const { results } = await env.DB.prepare('PRAGMA table_info(reports)').all()
	const have = new Set(results.map(column => column.name))
	for (const [name, type] of Object.entries(REPORT_COLUMNS))
		if (!have.has(name)) await env.DB.prepare(`ALTER TABLE reports ADD COLUMN ${name} ${type}`).run()
	// First run with the totals table: fill it once from the days already stored.
	if (!(await env.DB.prepare('SELECT 1 FROM daily_totals LIMIT 1').first()))
		await env.DB.prepare(
			'INSERT OR IGNORE INTO daily_totals (day, plugin, users) SELECT day, plugin, COUNT(*) FROM daily GROUP BY day, plugin',
		).run()
	ready = true
}

const text = (value, max = 64) =>
	typeof value === 'string' ? value.slice(0, max) : value == null ? null : String(value).slice(0, max)
const validPlugin = id => typeof id === 'string' && id.length <= 80 && /^[\w.-]+$/.test(id)
const validUser = id => typeof id === 'string' && /^\d{5,24}$/.test(id)
const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const json = (data, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
	})

async function readJson(request) {
	const raw = await request.text()
	if (raw.length > MAX_BODY) throw new Response('too large', { status: 413 })
	try {
		return JSON.parse(raw)
	} catch {
		throw new Response('bad json', { status: 400 })
	}
}

const event = (env, at, userId, plugin, kind, detail = null) =>
	env.DB.prepare('INSERT INTO events (at, user_id, plugin, kind, detail) VALUES (?1, ?2, ?3, ?4, ?5)').bind(
		at,
		userId,
		plugin,
		kind,
		detail == null ? null : text(detail, 300),
	)

/** The statements that store one plugin's report, plus the events it causes. */
async function pluginStatements(env, now, user, plugin) {
	const before = await env.DB.prepare(
		'SELECT plugin_version, state, installed FROM reports WHERE plugin = ?1 AND user_id = ?2',
	)
		.bind(plugin.id, user.userId)
		.first()
	const statements = [
		env.DB.prepare(
			`INSERT INTO reports (plugin, user_id, username, plugin_version, platform, os_version, discord_version,
			valenced_version, settings, first_seen, last_seen, state, state_at, installed, started_at, lib)
			VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 'running', ?10, 1, ?11, ?12)
			ON CONFLICT(plugin, user_id) DO UPDATE SET username = ?3, plugin_version = ?4, platform = ?5,
			os_version = ?6, discord_version = ?7, valenced_version = ?8, settings = ?9, last_seen = ?10,
			state = 'running', state_at = CASE WHEN state = 'running' THEN state_at ELSE ?10 END,
			installed = 1, started_at = ?11, lib = ?12`,
		).bind(
			plugin.id,
			user.userId,
			user.username,
			text(plugin.version, 24),
			user.platform,
			user.osVersion,
			user.discordVersion,
			user.valencedVersion,
			JSON.stringify(plugin.settings ?? {}).slice(0, 4000),
			now,
			Number.isFinite(plugin.startedAt) ? plugin.startedAt : null,
			user.lib,
		),
		env.DB.prepare('INSERT OR IGNORE INTO daily (day, plugin, user_id) VALUES (?1, ?2, ?3)').bind(
			dayOf(now),
			plugin.id,
			user.userId,
		),
	]
	const version = text(plugin.version, 24)
	if (!before) statements.push(event(env, now, user.userId, plugin.id, 'installed', version))
	else {
		if (before.plugin_version !== version)
			statements.push(event(env, now, user.userId, plugin.id, 'updated', `${before.plugin_version} → ${version}`))
		if (before.state === 'removed' || before.installed === 0)
			statements.push(event(env, now, user.userId, plugin.id, 'reinstalled', version))
		else if (before.state === 'stopped' && before.plugin_version === version)
			statements.push(event(env, now, user.userId, plugin.id, 'started', version))
	}
	const errors = Array.isArray(plugin.errors) ? plugin.errors.slice(0, 10) : []
	let added = 0
	for (const error of errors) {
		const message = text(error?.message, 200) || 'Unknown error'
		const place = text(error?.where, 80)
		const count = Math.max(1, Math.min(100000, Number(error?.count) || 1))
		const first = Number.isFinite(error?.first) ? Math.min(error.first, now) : now
		const last = Number.isFinite(error?.last) ? Math.min(error.last, now) : now
		added += count
		statements.push(
			env.DB.prepare(
				`INSERT INTO errors (plugin, user_id, key, message, place, version, count, first_at, last_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
				ON CONFLICT(plugin, user_id, key) DO UPDATE SET count = count + ?7, last_at = ?9, version = ?6`,
			).bind(plugin.id, user.userId, `${message}|${place ?? ''}`.slice(0, 300), message, place, version, count, first, last),
		)
	}
	if (added) {
		statements.push(
			env.DB.prepare(
				'UPDATE reports SET errors_total = COALESCE(errors_total, 0) + ?3, last_error_at = ?4 WHERE plugin = ?1 AND user_id = ?2',
			).bind(plugin.id, user.userId, added, now),
			event(env, now, user.userId, plugin.id, 'error', `${added}× ${text(errors[0]?.message, 160)}`),
		)
	}
	return statements
}

function userOf(body, lib) {
	return {
		userId: body.userId,
		username: text(body.username),
		platform: text(body.platform, 16),
		osVersion: text(body.osVersion, 32),
		discordVersion: text(body.discordVersion, 32),
		valencedVersion: text(body.valencedVersion, 32),
		device: text(body.device, 48),
		locale: text(body.locale, 16),
		lib,
	}
}

function userStatement(env, now, user, reason) {
	return env.DB.prepare(
		`INSERT INTO users (user_id, username, platform, os_version, device, locale, discord_version, valenced_version,
		lib, first_seen, last_seen, last_reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11)
		ON CONFLICT(user_id) DO UPDATE SET username = ?2, platform = ?3, os_version = ?4,
		device = COALESCE(?5, device), locale = COALESCE(?6, locale), discord_version = ?7, valenced_version = ?8,
		lib = MAX(COALESCE(lib, 0), ?9), last_seen = ?10, last_reason = ?11,
		refresh_done = CASE WHEN ?11 = 'refresh' OR (?9 >= 2 AND refresh_requested IS NOT NULL) THEN ?10 ELSE refresh_done END,
		refresh_requested = CASE WHEN ?9 >= 2 THEN NULL ELSE refresh_requested END`,
	).bind(
		user.userId,
		user.username,
		user.platform,
		user.osVersion,
		user.device,
		user.locale,
		user.discordVersion,
		user.valencedVersion,
		user.lib,
		now,
		reason,
	)
}

/** A report from one plugin built before the shared report. */
async function reportV1(request, env) {
	const body = await readJson(request)
	const plugin = text(body.plugin, 80)
	if (!validPlugin(plugin) || !validUser(body.userId)) return new Response('bad report', { status: 400 })
	const now = Date.now()
	const user = userOf(body, 1)
	await env.DB.batch([
		userStatement(env, now, user, 'hourly'),
		...(await pluginStatements(env, now, user, {
			id: plugin,
			version: body.pluginVersion,
			settings: body.settings,
		})),
	])
	return new Response('ok')
}

/** Every plugin id seen so far, read at most every 30 minutes per worker instead of on every report. */
let known = { at: 0, ids: new Set() }
async function knownPlugins(env, now, reported) {
	if (now - known.at > 30 * 60 * 1000) {
		const { results } = await env.DB.prepare('SELECT DISTINCT plugin FROM daily_totals').all()
		known = { at: now, ids: new Set(results.map(row => row.plugin)) }
	}
	for (const id of reported) known.ids.add(id)
	return [...known.ids]
}

/** One report for every plugin running on a device. */
async function reportV2(request, env) {
	const body = await readJson(request)
	if (!validUser(body.userId)) return new Response('bad report', { status: 400 })
	const plugins = (Array.isArray(body.plugins) ? body.plugins : []).filter(p => validPlugin(p?.id)).slice(0, 40)
	const now = Date.now()
	const reason = ['start', 'hourly', 'foreground', 'refresh', 'manual', 'error'].includes(body.reason)
		? body.reason
		: 'hourly'
	const user = userOf(body, Math.min(99, Math.max(2, Number(body.lib) || 2)))
	const statements = [
		userStatement(env, now, user, reason),
		env.DB.prepare('DELETE FROM pending WHERE user_id = ?1').bind(user.userId),
	]
	for (const plugin of plugins) statements.push(...(await pluginStatements(env, now, user, plugin)))
	if (reason === 'refresh') statements.push(event(env, now, user.userId, null, 'refreshed', null))
	// Plugins of this user that the device says are gone from the disk.
	const running = new Set(plugins.map(p => p.id))
	const installed = body.installed && typeof body.installed === 'object' ? body.installed : {}
	const { results: known } = await env.DB.prepare('SELECT plugin, state, installed FROM reports WHERE user_id = ?1')
		.bind(user.userId)
		.all()
	for (const row of known) {
		if (running.has(row.plugin) || !(row.plugin in installed)) continue
		const onDisk = installed[row.plugin] === true
		if (!onDisk && row.installed !== 0) {
			statements.push(
				env.DB.prepare(
					"UPDATE reports SET installed = 0, state = 'removed', state_at = ?3 WHERE plugin = ?1 AND user_id = ?2",
				).bind(row.plugin, user.userId, now),
				event(env, now, user.userId, row.plugin, 'removed', null),
			)
		} else if (onDisk && (row.state === 'stopped' || (row.state === 'running' && reason !== 'start'))) {
			// Right after start a plugin that starts a little later than the others is not off yet.
			// On the disk but not running: turned off (or not started yet this session).
			statements.push(
				env.DB.prepare(
					"UPDATE reports SET installed = 1, state = 'off', state_at = ?3 WHERE plugin = ?1 AND user_id = ?2",
				).bind(row.plugin, user.userId, now),
				event(env, now, user.userId, row.plugin, 'turned off', null),
			)
		} else if (onDisk && row.installed !== 1)
			statements.push(
				env.DB.prepare('UPDATE reports SET installed = 1 WHERE plugin = ?1 AND user_id = ?2').bind(row.plugin, user.userId),
			)
	}
	await env.DB.batch(statements)
	return json({ ok: true, known: await knownPlugins(env, now, running) })
}

/** A plugin was turned off, removed or reloaded (an update reloads it, then reports again). */
async function stop(request, env) {
	const body = await readJson(request)
	if (!validUser(body.userId) || !validPlugin(body.plugin)) return new Response('bad report', { status: 400 })
	const now = Date.now()
	const changed = await env.DB.prepare(
		"UPDATE reports SET state = 'stopped', state_at = ?3 WHERE plugin = ?1 AND user_id = ?2 AND state = 'running'",
	)
		.bind(body.plugin, body.userId, now)
		.run()
	if (changed.meta?.changes)
		await event(env, now, body.userId, body.plugin, 'stopped', text(body.version, 24)).run()
	return new Response('ok')
}

async function poll(url, env) {
	const userId = url.searchParams.get('u')
	if (!validUser(userId)) return json({ refresh: false })
	const row = await env.DB.prepare(
		`SELECT (SELECT refresh_requested FROM users WHERE user_id = ?1) AS requested,
		(SELECT requested_at FROM pending WHERE user_id = ?1) AS pending`,
	)
		.bind(userId)
		.first()
	return json({ refresh: !!(row?.requested || row?.pending) })
}

/* ---- owner pages ---- */

const authorized = (request, env) =>
	!!env.DASH_PASSWORD &&
	(request.headers.get('authorization') ?? '') === `Basic ${btoa(`owner:${env.DASH_PASSWORD}`)}`

const loginRequired = () =>
	new Response('Login required', {
		status: 401,
		headers: { 'www-authenticate': 'Basic realm="Plugin stats"' },
	})

/** Only the dashboard itself may change data: another site cannot post here with the saved login. */
const sameOrigin = request => request.headers.get('origin') === new URL(request.url).origin

async function data(env) {
	const since = Date.now() - KEEP
	const [reports, users, events, errors, daily, pending] = await env.DB.batch([
		env.DB.prepare('SELECT * FROM reports ORDER BY last_seen DESC LIMIT 5000'),
		env.DB.prepare('SELECT * FROM users ORDER BY last_seen DESC LIMIT 3000'),
		env.DB.prepare('SELECT * FROM events WHERE at >= ?1 ORDER BY at DESC LIMIT 3000').bind(since),
		env.DB.prepare('SELECT * FROM errors ORDER BY last_at DESC LIMIT 2000'),
		env.DB.prepare('SELECT day, plugin, users FROM daily_totals WHERE day >= ?1 AND users > 0 ORDER BY day').bind(
			dayOf(Date.now() - 90 * DAY),
		),
		env.DB.prepare('SELECT COUNT(*) AS waiting, MIN(requested_at) AS since FROM pending'),
	])
	return json({
		now: Date.now(),
		reports: reports.results,
		users: users.results,
		events: events.results,
		errors: errors.results,
		daily: daily.results,
		pending: pending.results[0] ?? { waiting: 0, since: null },
	})
}

async function requestRefresh(request, env) {
	const form = await request.json().catch(() => ({}))
	const now = Date.now()
	if (form.userId === 'all') {
		await env.DB.prepare('UPDATE users SET refresh_requested = ?1 WHERE lib >= 2').bind(now).run()
		return json({ ok: true })
	}
	if (!validUser(form.userId)) return json({ error: 'bad user' }, 400)
	await env.DB.prepare(
		`INSERT INTO users (user_id, first_seen, last_seen, refresh_requested) VALUES (?1, ?2, ?2, ?2)
		ON CONFLICT(user_id) DO UPDATE SET refresh_requested = ?2`,
	)
		.bind(form.userId, now)
		.run()
	return json({ ok: true })
}

async function forget(request, env) {
	const form = await request.json().catch(() => ({}))
	if (!validUser(form.userId)) return json({ error: 'bad user' }, 400)
	if (form.plugin) {
		if (!validPlugin(form.plugin)) return json({ error: 'bad plugin' }, 400)
		await env.DB.batch(
			['reports', 'errors', 'daily', 'events'].map(table =>
				env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1 AND plugin = ?2`).bind(form.userId, form.plugin),
			),
		)
	} else
		await env.DB.batch(
			['reports', 'errors', 'daily', 'events', 'users'].map(table =>
				env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(form.userId),
			),
		)
	return json({ ok: true })
}

/**
 * Deletes every report, error, event and day, and asks every device seen so far to report again
 * from zero. Devices with the shared report answer within about 10 minutes while Discord is open;
 * older builds report within the hour on their own.
 */
async function startOver(request, env) {
	const form = await request.json().catch(() => ({}))
	if (form.confirm !== 'START OVER') return json({ error: 'type START OVER to confirm' }, 400)
	const now = Date.now()
	await env.DB.batch([
		env.DB.prepare(
			`INSERT OR REPLACE INTO pending (user_id, requested_at)
			SELECT user_id, ?1 FROM users UNION SELECT user_id, ?1 FROM reports`,
		).bind(now),
		...['reports', 'errors', 'daily', 'events', 'users'].map(table => env.DB.prepare(`DELETE FROM ${table}`)),
	])
	const row = await env.DB.prepare('SELECT COUNT(*) AS waiting FROM pending').first()
	return json({ ok: true, waiting: row?.waiting ?? 0 })
}

/** Deletes the reports of one plugin, or all of them, then goes back to the dashboard. */
async function reset(request, env) {
	const form = await request.formData()
	if (form.get('confirm') !== 'RESET') return new Response('type RESET to confirm', { status: 400 })
	const plugin = String(form.get('plugin') ?? '')
	if (plugin)
		await env.DB.batch(
			['reports', 'errors', 'daily', 'events'].map(table =>
				env.DB.prepare(`DELETE FROM ${table} WHERE plugin = ?1`).bind(plugin),
			),
		)
	else
		await env.DB.batch(
			['reports', 'errors', 'daily', 'events', 'users'].map(table => env.DB.prepare(`DELETE FROM ${table}`)),
		)
	return new Response(null, { status: 303, headers: { location: '/' } })
}

/** Old events and daily rows go, so the database stays small. */
async function prune(env) {
	const before = Date.now() - KEEP
	await env.DB.batch([
		env.DB.prepare('DELETE FROM events WHERE at < ?1').bind(before),
		env.DB.prepare('DELETE FROM daily WHERE day < ?1').bind(dayOf(before)),
		env.DB.prepare('DELETE FROM daily_totals WHERE day < ?1').bind(dayOf(before)),
	])
}

export default {
	async fetch(request, env, context) {
		const url = new URL(request.url)
		const { method } = request
		const path = url.pathname
		try {
			await setup(env)
			if (method === 'POST' && path === '/report') return await reportV1(request, env)
			if (method === 'POST' && path === '/v2/report') {
				const response = await reportV2(request, env)
				if (Math.random() < 0.01) context.waitUntil(prune(env))
				return response
			}
			if (method === 'POST' && path === '/v2/stop') return await stop(request, env)
			if (method === 'GET' && path === '/v2/poll') return await poll(url, env)
			if (!authorized(request, env)) return loginRequired()
			if (method === 'GET' && path === '/') return dashboard()
			if (method === 'GET' && path === '/api/data') return await data(env)
			if (method === 'POST' && !sameOrigin(request)) return new Response('forbidden', { status: 403 })
			if (method === 'POST' && path === '/api/refresh') return await requestRefresh(request, env)
			if (method === 'POST' && path === '/api/forget') return await forget(request, env)
			if (method === 'POST' && path === '/api/start-over') return await startOver(request, env)
			if (method === 'POST' && path === '/reset') return await reset(request, env)
			return new Response('not found', { status: 404 })
		} catch (error) {
			if (error instanceof Response) return error
			return new Response(`error: ${error?.message ?? error}`, { status: 500 })
		}
	},
}

/* ---- dashboard ---- */

function dashboard() {
	return new Response(PAGE, {
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'content-security-policy':
				"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'",
		},
	})
}

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Plugin stats</title>
<style>
:root{--bg:#0f1115;--panel:#171a21;--panel2:#1e222b;--line:#2a2f3a;--text:#e3e6ec;--muted:#8b93a3;--accent:#7aa2f7;
--green:#4fbf73;--red:#ef5b5b;--yellow:#e0b14a;--grey:#6b7280;--blue:#5aa9e6}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{position:sticky;top:0;z-index:5;background:rgba(15,17,21,.94);backdrop-filter:blur(6px);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
h1{font-size:17px;margin:0 8px 0 0}h2{font-size:15px;margin:0 0 10px}
main{padding:16px;max-width:1500px;margin:0 auto}
.tabs{display:flex;gap:4px;flex-wrap:wrap}.tabs button{background:none;border:1px solid transparent;color:var(--muted);padding:6px 10px;border-radius:8px;cursor:pointer;font:inherit}
.tabs button.on{background:var(--panel2);color:var(--text);border-color:var(--line)}
.grow{flex:1}.muted{color:var(--muted)}small{color:var(--muted)}
button.act,select,input{font:inherit;background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 9px}
button.act{cursor:pointer}button.act:hover{border-color:var(--accent)}button.danger{border-color:#7a2d31;color:#ffb4b4}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-bottom:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px}
.card b{display:block;font-size:24px;font-variant-numeric:tabular-nums}.card span{color:var(--muted);font-size:12px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:16px;overflow:auto}
.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.filters label{display:flex;gap:6px;align-items:center;color:var(--muted)}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;position:sticky;top:0;background:var(--panel);cursor:pointer;white-space:nowrap}
tr.user{cursor:pointer}tr.user:hover td{background:var(--panel2)}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid currentColor;white-space:nowrap}
.s-running{color:var(--green)}.s-off{color:var(--yellow)}.s-stopped{color:var(--yellow)}.s-removed{color:var(--red)}.s-idle{color:var(--grey)}
.chips{display:flex;gap:4px;flex-wrap:wrap}.chip{background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:0 6px;font-size:12px;white-space:nowrap}
.chip.removed{text-decoration:line-through;color:var(--muted)}.chip.err{border-color:#7a2d31}
.detail{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px;margin:4px 0 8px}
.kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px 16px;margin-bottom:10px}
.kv div span{color:var(--muted);display:block;font-size:12px}
.setting{display:flex;justify-content:space-between;gap:12px;padding:2px 0;border-bottom:1px solid var(--line);font-size:13px}
.on{color:var(--green)}.off{color:var(--red)}.swatch{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:4px;vertical-align:-1px}
details summary{cursor:pointer;color:var(--accent)}
.bars{display:flex;align-items:flex-end;gap:2px;height:120px;padding-top:6px}
.bars div{flex:1;background:var(--accent);border-radius:3px 3px 0 0;min-height:1px;position:relative}
.bars div:hover{background:#a9c1ff}
.axis{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:4px}
.hbar{display:grid;grid-template-columns:minmax(120px,240px) 1fr 70px;gap:8px;align-items:center;margin:4px 0;font-size:13px}
.hbar i{display:block;height:10px;border-radius:5px;background:var(--accent)}
.split{display:flex;height:10px;border-radius:5px;overflow:hidden;background:var(--panel2)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:16px}
.ev{display:grid;grid-template-columns:150px 1fr;gap:8px;padding:5px 0;border-bottom:1px solid var(--line);font-size:13px}
.k-installed,.k-reinstalled{color:var(--green)}.k-removed{color:var(--red)}.k-error{color:var(--red)}.k-updated{color:var(--blue)}.k-stopped,.k-turned{color:var(--yellow)}
.toast{position:fixed;bottom:16px;right:16px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px 14px;display:none}
@media (max-width:700px){header{position:static}.hbar{grid-template-columns:110px 1fr 50px}.ev{grid-template-columns:1fr}.grid2{grid-template-columns:1fr}}
</style></head><body>
<header><h1>Plugin stats</h1>
<nav class="tabs" id="tabs"></nav><span class="grow"></span>
<small id="updated"></small>
<label class="muted"><input type="checkbox" id="auto"> auto refresh</label>
<button class="act" id="reload">Reload</button>
<button class="act" id="refreshAll" title="Ask every device with the new statistics for a report now">Ask everyone for data</button>
<button class="act danger" id="startOver" title="Delete all data and collect it again from every device">Start over</button>
</header>
<main id="main">Loading…</main>
<div class="toast" id="toast"></div>
<script>
const DAY = 864e5
/** A plugin with no report for this long, while its device stays silent too, counts as idle. */
const IDLE = 2 * DAY
const $ = s => document.querySelector(s)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const short = id => String(id).replace(/^dariuss\./, '')
let D = null, tab = localStorage.getItem('tab') || 'overview', open = new Set(), sortKey = 'seen', sortDir = -1
const F = Object.assign({ q: '', plugin: '', state: '', platform: '', version: '', current: false, errors: false }, JSON.parse(localStorage.getItem('filters') || '{}'))

function when(ms) {
	if (!ms) return '-'
	const d = new Date(ms), now = Date.now(), diff = now - ms
	const pad = n => String(n).padStart(2, '0')
	const abs = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
	const rel = diff < 6e4 ? 'just now' : diff < 36e5 ? Math.round(diff / 6e4) + ' min ago' : diff < DAY ? Math.round(diff / 36e5) + ' h ago' : Math.round(diff / DAY) + ' d ago'
	return '<span title="' + esc(d.toString()) + '">' + abs + '</span> <small>(' + rel + ')</small>'
}
const ago = ms => ms ? when(ms).replace(/.*\((.*)\).*/, '$1') : '-'

/** The plugin's state now, from the last report, the stop signal and what the device says is on its disk. */
function stateOf(r, user) {
	if (r.installed === 0 || r.state === 'removed') return 'removed'
	if (r.state === 'off') return 'off'
	if (r.state === 'stopped') {
		// Stopped and the device reported again later without it: turned off or removed by an older plugin.
		return user && user.last_seen > r.state_at + 6e4 ? 'off' : 'stopped'
	}
	const deviceSeen = Math.max(r.last_seen, user?.last_seen || 0)
	if (Date.now() - r.last_seen > IDLE) return Date.now() - deviceSeen > IDLE ? 'idle' : 'off'
	return 'running'
}
const LABEL = { running: 'running', off: 'turned off', stopped: 'stopped', removed: 'removed', idle: 'idle' }
const TIP = {
	running: 'Reported in the last 2 days and not stopped since',
	off: 'Still on the device, but not running (turned off in Valenced)',
	stopped: 'Turned off, removed or reloaded; no report from the device since',
	removed: 'The device says the plugin is no longer installed',
	idle: 'No report for over 2 days: Discord not opened, or everything removed',
}
const pill = s => '<span class="pill s-' + s + '" title="' + esc(TIP[s]) + '">' + LABEL[s] + '</span>'
const installedNow = s => s === 'running' || s === 'off' || s === 'stopped'

function settingsList(raw) {
	let s; try { s = JSON.parse(raw || '{}') } catch { return esc(raw) }
	const lines = Object.entries(s).sort(([a, x], [b, y]) => typeof x === typeof y ? a.localeCompare(b) : typeof x === 'boolean' ? -1 : 1).map(([k, v]) => {
		const name = k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())
		const shown = v === true ? '<span class="on">✓</span>' : v === false ? '<span class="off">✗</span>'
			: typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? '<span class="swatch" style="background:' + v + '"></span>' + esc(v) : esc(v === '' ? '(empty)' : v)
		return '<div class="setting"><span>' + esc(name) + '</span><b>' + shown + '</b></div>'
	})
	return lines.length ? '<details><summary>' + lines.length + ' settings</summary>' + lines.join('') + '</details>' : '<small>no settings</small>'
}

function model() {
	const users = new Map(D.users.map(u => [u.user_id, { ...u, plugins: [] }]))
	for (const r of D.reports) {
		if (!users.has(r.user_id)) users.set(r.user_id, { user_id: r.user_id, username: r.username, platform: r.platform, os_version: r.os_version, discord_version: r.discord_version, valenced_version: r.valenced_version, first_seen: r.first_seen, last_seen: r.last_seen, plugins: [] })
		const u = users.get(r.user_id)
		u.last_seen = Math.max(u.last_seen || 0, r.last_seen); u.first_seen = Math.min(u.first_seen || Infinity, r.first_seen)
		u.username ||= r.username
		u.plugins.push(r)
	}
	for (const u of users.values()) for (const r of u.plugins) r._state = stateOf(r, u)
	const errors = new Map()
	for (const e of D.errors) { const k = e.user_id + '|' + e.plugin; if (!errors.has(k)) errors.set(k, []); errors.get(k).push(e) }
	return { users: [...users.values()], errors }
}

function rowMatches(r, u) {
	if (F.plugin && r.plugin !== F.plugin) return false
	if (F.state && r._state !== F.state) return false
	if (F.current && !installedNow(r._state)) return false
	if (F.version && r.plugin_version !== F.version) return false
	if (F.errors && !r.errors_total) return false
	if (F.platform && (u.platform || r.platform) !== F.platform) return false
	return true
}
function filtered(M) {
	const q = F.q.trim().toLowerCase()
	const out = []
	for (const u of M.users) {
		if (q && !(String(u.username).toLowerCase().includes(q) || u.user_id.includes(q) || String(u.device || '').toLowerCase().includes(q))) continue
		const plugins = u.plugins.filter(r => rowMatches(r, u))
		if (!plugins.length && (F.plugin || F.state || F.current || F.version || F.errors)) continue
		if (F.platform && u.platform !== F.platform) continue
		out.push({ ...u, shown: plugins })
	}
	return out
}

function filterBar(M) {
	const plugins = [...new Set(D.reports.map(r => r.plugin))].sort()
	const versions = [...new Set(D.reports.filter(r => !F.plugin || r.plugin === F.plugin).map(r => r.plugin_version))].filter(Boolean).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
	const platforms = [...new Set(M.users.map(u => u.platform).filter(Boolean))].sort()
	const opt = (list, v, all, label = x => x) => '<option value="">' + all + '</option>' + list.map(x => '<option value="' + esc(x) + '"' + (x === v ? ' selected' : '') + '>' + esc(label(x)) + '</option>').join('')
	return '<div class="filters">' +
		'<input id="f-q" placeholder="Search name, id or device" value="' + esc(F.q) + '">' +
		'<select id="f-plugin">' + opt(plugins, F.plugin, 'All plugins', short) + '</select>' +
		'<select id="f-state">' + opt(Object.keys(LABEL), F.state, 'Any state', s => LABEL[s]) + '</select>' +
		'<select id="f-version">' + opt(versions, F.version, 'Any version') + '</select>' +
		'<select id="f-platform">' + opt(platforms, F.platform, 'Any platform') + '</select>' +
		'<label><input type="checkbox" id="f-current"' + (F.current ? ' checked' : '') + '> only installed now</label>' +
		'<label><input type="checkbox" id="f-errors"' + (F.errors ? ' checked' : '') + '> with errors</label>' +
		'<button class="act" id="f-clear">Clear</button>' +
		'<button class="act" id="export">Export CSV</button></div>'
}

function waitingNote() {
	const p = D.pending || {}
	if (!p.waiting) return ''
	return '<div class="panel"><b>' + p.waiting + ' devices</b> asked to report again since ' + when(p.since) + '. <small>Devices with the shared report answer within about 10 minutes while Discord is open; older plugin builds within the hour. The list empties as they report.</small></div>'
}

function cards(M, list) {
	const now = Date.now()
	const rows = list.flatMap(u => u.shown)
	const users = list.filter(u => u.shown.length || !(F.plugin || F.state || F.current))
	const active = d => users.filter(u => now - u.last_seen < d).length
	const by = s => rows.filter(r => r._state === s).length
	const errs24 = D.events.filter(e => e.kind === 'error' && now - e.at < DAY && (!F.plugin || e.plugin === F.plugin)).length
	const newUsers = users.filter(u => now - u.first_seen < 7 * DAY).length
	const c = (n, label, tip = '') => '<div class="card" title="' + esc(tip) + '"><b>' + n + '</b><span>' + label + '</span></div>'
	return '<div class="cards">' +
		c(users.length, 'users (filtered)') + c(active(DAY), 'active in 24 h') + c(active(7 * DAY), 'active in 7 days') + c(newUsers, 'new in 7 days') +
		c(rows.filter(r => installedNow(r._state)).length, 'installs now', 'running + turned off + stopped') +
		c(by('running'), 'running') + c(by('off') + by('stopped'), 'turned off / stopped') + c(by('removed'), 'removed') + c(by('idle'), 'idle') +
		c(errs24, 'error reports in 24 h') + c(users.filter(u => (u.lib || 1) >= 2).length, 'on new statistics', 'Devices whose plugins send the shared report (refresh works only for these)') +
		'</div>'
}

function dailyChart() {
	const days = []
	for (let i = 59; i >= 0; i--) days.push(new Date(Date.now() - i * DAY).toISOString().slice(0, 10))
	const per = new Map()
	for (const d of D.daily) if (!F.plugin || d.plugin === F.plugin) per.set(d.day, (per.get(d.day) || 0) + d.users)
	const max = Math.max(1, ...days.map(d => per.get(d) || 0))
	return '<div class="panel"><h2>Active installs per day' + (F.plugin ? ' · ' + esc(short(F.plugin)) : '') + ' <small>(plugin × user pairs that reported that day)</small></h2><div class="bars">' +
		days.map(d => '<div title="' + d + ': ' + (per.get(d) || 0) + '" style="height:' + Math.round((per.get(d) || 0) / max * 100) + '%"></div>').join('') +
		'</div><div class="axis"><span>' + days[0] + '</span><span>max ' + max + '</span><span>' + days[days.length - 1] + '</span></div></div>'
}

function hbars(title, entries, total) {
	const max = Math.max(1, ...entries.map(e => e[1]))
	return '<div class="panel"><h2>' + title + '</h2>' + (entries.length ? entries.map(([k, v, extra]) =>
		'<div class="hbar"><span title="' + esc(k) + '">' + esc(k) + '</span><i style="width:' + Math.max(2, v / max * 100) + '%"></i><span>' + v + (total ? ' <small>' + Math.round(v / total * 100) + '%</small>' : '') + (extra || '') + '</span></div>').join('') : '<small>No data</small>') + '</div>'
}
const countBy = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x) || 'unknown'; m.set(k, (m.get(k) || 0) + 1) } return [...m.entries()].sort((a, b) => b[1] - a[1]) }

function overview(M) {
	const list = filtered(M), rows = list.flatMap(u => u.shown)
	const current = rows.filter(r => installedNow(r._state))
	const perPlugin = countBy(F.current ? current : rows, r => short(r.plugin))
	return waitingNote() + filterBar(M) + cards(M, list) + dailyChart() + '<div class="grid2">' +
		hbars(F.current ? 'Installs now per plugin' : 'Users per plugin (ever)', perPlugin) +
		hbars('Versions' + (F.plugin ? ' of ' + esc(short(F.plugin)) : ' (all plugins)'), countBy(current, r => (F.plugin ? '' : short(r.plugin) + ' ') + r.plugin_version).slice(0, 25), current.length) +
		hbars('Platforms', countBy(list, u => u.platform + ' ' + (u.platform === 'android' ? 'API ' : '') + (u.os_version || '')).slice(0, 15), list.length) +
		hbars('Discord versions', countBy(list, u => String(u.discord_version || '').replace(/ \(.*/, '')).slice(0, 12), list.length) +
		hbars('Valenced versions', countBy(list, u => u.valenced_version).slice(0, 12), list.length) +
		hbars('Devices', countBy(list, u => u.device).slice(0, 15), list.length) +
		hbars('Languages', countBy(list, u => u.locale).slice(0, 15), list.length) +
		hbars('Plugins per user', countBy(list, u => u.plugins.filter(r => installedNow(r._state)).length + ' installed').sort((a, b) => parseInt(a[0]) - parseInt(b[0])), list.length) +
		'</div>'
}

function pluginsTab(M) {
	const ids = [...new Set(D.reports.map(r => r.plugin))].sort()
	const now = Date.now()
	const rows = ids.map(id => {
		const rs = M.users.flatMap(u => u.plugins).filter(r => r.plugin === id)
		const s = st => rs.filter(r => r._state === st).length
		const versions = countBy(rs.filter(r => installedNow(r._state)), r => r.plugin_version)
		const errs = D.errors.filter(e => e.plugin === id).reduce((n, e) => n + e.count, 0)
		const settingCounts = {}
		for (const r of rs.filter(r => installedNow(r._state))) { try { for (const [k, v] of Object.entries(JSON.parse(r.settings || '{}'))) if (v === true) settingCounts[k] = (settingCounts[k] || 0) + 1 } catch {} }
		const cur = rs.filter(r => installedNow(r._state)).length
		const top = Object.entries(settingCounts).sort((a, b) => b[1] - a[1]).map(([k, n]) => '<div class="setting"><span>' + esc(k) + '</span><b>' + n + '/' + cur + '</b></div>').join('')
		return '<tr><td><b>' + esc(short(id)) + '</b><br><small>' + esc(id) + '</small></td><td>' + rs.length + '</td><td>' + cur + '</td><td class="s-running">' + s('running') + '</td><td class="s-off">' + (s('off') + s('stopped')) + '</td><td class="s-removed">' + s('removed') + '</td><td class="s-idle">' + s('idle') + '</td><td>' + rs.filter(r => now - r.last_seen < DAY).length + '</td><td>' + rs.filter(r => now - r.first_seen < 7 * DAY).length + '</td><td>' + (errs ? '<span class="off">' + errs + '</span>' : '0') + '</td><td><div class="chips">' + versions.map(([v, n]) => '<span class="chip">' + esc(v) + ' · ' + n + '</span>').join('') + '</div></td><td>' + (top ? '<details><summary>switches on</summary>' + top + '</details>' : '-') + '</td></tr>'
	}).join('')
	return '<div class="panel"><table><tr><th>Plugin</th><th>Ever</th><th>Installed now</th><th>Running</th><th>Off</th><th>Removed</th><th>Idle</th><th>Seen 24 h</th><th>New 7 d</th><th>Errors</th><th>Versions installed</th><th>Settings</th></tr>' + rows + '</table></div>'
}

function userDetail(u, M) {
	const plugins = u.plugins.slice().sort((a, b) => b.last_seen - a.last_seen)
	const refresh = u.refresh_requested ? '<span class="s-off">asked ' + ago(u.refresh_requested) + ', waiting for the device…</span>' : u.refresh_done ? 'last fresh report ' + when(u.refresh_done) : ''
	const events = D.events.filter(e => e.user_id === u.user_id).slice(0, 40)
	return '<tr><td colspan="7"><div class="detail">' +
		'<div class="kv">' +
		'<div><span>User</span>' + esc(u.username) + ' <small>' + esc(u.user_id) + '</small></div>' +
		'<div><span>Device</span>' + esc(u.platform) + ' ' + esc(u.os_version) + (u.device ? ' · ' + esc(u.device) : '') + '</div>' +
		'<div><span>Discord</span>' + esc(u.discord_version) + '</div><div><span>Valenced</span>' + esc(u.valenced_version) + '</div>' +
		'<div><span>Language</span>' + esc(u.locale || '-') + '</div>' +
		'<div><span>First seen</span>' + when(u.first_seen) + '</div><div><span>Last activity</span>' + when(u.last_seen) + (u.last_reason ? ' <small>' + esc(u.last_reason) + '</small>' : '') + '</div>' +
		'<div><span>Statistics</span>' + ((u.lib || 1) >= 2 ? 'shared report (v' + u.lib + ')' : 'old per-plugin report: update a plugin for refresh and errors') + '</div>' +
		'</div><div class="filters"><button class="act" data-refresh="' + esc(u.user_id) + '"' + ((u.lib || 1) < 2 ? ' title="This device still runs old plugin builds; the request waits until one updates"' : '') + '>Ask for data now</button>' +
		'<button class="act danger" data-forget="' + esc(u.user_id) + '">Forget user</button> ' + refresh + '</div>' +
		'<table><tr><th>Plugin</th><th>State</th><th>Version</th><th>Last report</th><th>Since</th><th>Running since</th><th>Errors</th><th>Settings</th><th></th></tr>' +
		plugins.map(r => {
			const errs = M.errors.get(u.user_id + '|' + r.plugin) || []
			const errList = errs.length ? '<details><summary class="off">' + errs.reduce((n, e) => n + e.count, 0) + ' errors</summary>' + errs.map(e => '<div class="setting"><span>' + esc(e.message) + (e.place ? ' <small>' + esc(e.place) + '</small>' : '') + ' <small>v' + esc(e.version) + '</small></span><b>' + e.count + '× · ' + ago(e.last_at) + '</b></div>').join('') + '</details>' : '0'
			return '<tr><td>' + esc(short(r.plugin)) + '</td><td>' + pill(r._state) + '</td><td>' + esc(r.plugin_version) + '</td><td>' + when(r.last_seen) + '</td><td>' + (r.state_at ? ago(r.state_at) : '-') + '</td><td>' + (r.started_at ? when(r.started_at) : '-') + '</td><td>' + errList + '</td><td>' + settingsList(r.settings) + '</td><td><button class="act danger" data-forget="' + esc(u.user_id) + '" data-plugin="' + esc(r.plugin) + '">✕</button></td></tr>'
		}).join('') + '</table>' +
		(events.length ? '<h2 style="margin-top:12px">History</h2>' + events.map(eventLine).join('') : '') +
		'</div></td></tr>'
}

function usersTab(M) {
	const list = filtered(M)
	const key = { seen: u => u.last_seen, first: u => u.first_seen, name: u => String(u.username || '').toLowerCase(), plugins: u => u.shown.length, errors: u => u.shown.reduce((n, r) => n + (r.errors_total || 0), 0) }[sortKey]
	list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * sortDir)
	const th = (k, label) => '<th data-sort="' + k + '">' + label + (sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : '') + '</th>'
	return filterBar(M) + cards(M, list) + '<div class="panel"><table><tr>' + th('name', 'User') + '<th>Device</th>' + th('plugins', 'Plugins') + th('seen', 'Last activity') + th('first', 'First seen') + th('errors', 'Errors') + '<th></th></tr>' +
		list.slice(0, 600).map(u => {
			const errs = u.shown.reduce((n, r) => n + (r.errors_total || 0), 0)
			const chips = '<div class="chips">' + u.shown.map(r => '<span class="chip ' + (r._state === 'removed' ? 'removed' : '') + (r.errors_total ? ' err' : '') + '" title="' + esc(LABEL[r._state]) + ' · ' + esc(r.plugin_version) + '"><span class="s-' + r._state + '">●</span> ' + esc(short(r.plugin)) + ' ' + esc(r.plugin_version) + '</span>').join('') + '</div>'
			return '<tr class="user" data-user="' + esc(u.user_id) + '"><td>' + esc(u.username) + '<br><small>' + esc(u.user_id) + '</small></td><td>' + esc(u.platform) + ' ' + esc(u.os_version) + '<br><small>' + esc(u.device || '') + '</small></td><td>' + chips + '</td><td>' + when(u.last_seen) + '</td><td>' + when(u.first_seen) + '</td><td>' + (errs ? '<span class="off">' + errs + '</span>' : '0') + '</td><td>' + (u.refresh_requested ? '<small class="s-off">waiting…</small>' : '') + '</td></tr>' + (open.has(u.user_id) ? userDetail(u, M) : '')
		}).join('') + '</table>' + (list.length > 600 ? '<small>Showing 600 of ' + list.length + '. Use the filters.</small>' : '') + '</div>'
}

function eventLine(e) {
	const name = D.users.find(u => u.user_id === e.user_id)?.username || D.reports.find(r => r.user_id === e.user_id)?.username || e.user_id
	return '<div class="ev"><span>' + when(e.at) + '</span><span><b class="k-' + esc(String(e.kind).split(' ')[0]) + '">' + esc(e.kind) + '</b> ' + (e.plugin ? esc(short(e.plugin)) + ' ' : '') + (e.detail ? '<small>' + esc(e.detail) + '</small> ' : '') + '· <a href="#" data-goto="' + esc(e.user_id) + '">' + esc(name) + '</a></span></div>'
}
function eventsTab() {
	const kinds = [...new Set(D.events.map(e => e.kind))].sort()
	const kind = F.kind || ''
	const list = D.events.filter(e => (!F.plugin || e.plugin === F.plugin) && (!kind || e.kind === kind))
	return '<div class="filters"><select id="f-plugin2"><option value="">All plugins</option>' + [...new Set(D.reports.map(r => r.plugin))].sort().map(p => '<option' + (p === F.plugin ? ' selected' : '') + ' value="' + esc(p) + '">' + esc(short(p)) + '</option>').join('') + '</select><select id="f-kind"><option value="">Any event</option>' + kinds.map(k => '<option' + (k === kind ? ' selected' : '') + '>' + esc(k) + '</option>').join('') + '</select></div>' +
		'<div class="grid2">' + hbars('Events in the last 30 days', countBy(D.events.filter(e => Date.now() - e.at < 30 * DAY && (!F.plugin || e.plugin === F.plugin)), e => e.kind)) + '</div>' +
		'<div class="panel">' + (list.length ? list.slice(0, 500).map(eventLine).join('') : '<small>No events yet. Events start with the new statistics.</small>') + '</div>'
}
function errorsTab() {
	const list = D.errors.filter(e => !F.plugin || e.plugin === F.plugin)
	const groups = new Map()
	for (const e of list) { const k = e.plugin + '|' + e.message + '|' + (e.place || ''); const g = groups.get(k) || { ...e, users: new Set(), count: 0, versions: new Set() }; g.users.add(e.user_id); g.count += e.count; g.versions.add(e.version); g.last_at = Math.max(g.last_at, e.last_at); groups.set(k, g) }
	const rows = [...groups.values()].sort((a, b) => b.last_at - a.last_at)
	return '<div class="filters"><select id="f-plugin2"><option value="">All plugins</option>' + [...new Set(D.reports.map(r => r.plugin))].sort().map(p => '<option' + (p === F.plugin ? ' selected' : '') + ' value="' + esc(p) + '">' + esc(short(p)) + '</option>').join('') + '</select></div>' +
		'<div class="panel"><table><tr><th>Plugin</th><th>Error</th><th>Where</th><th>Versions</th><th>Users</th><th>Count</th><th>Last</th></tr>' +
		(rows.length ? rows.map(g => '<tr><td>' + esc(short(g.plugin)) + '</td><td>' + esc(g.message) + '</td><td><small>' + esc(g.place || '') + '</small></td><td>' + [...g.versions].map(esc).join(', ') + '</td><td>' + g.users.size + '</td><td>' + g.count + '</td><td>' + when(g.last_at) + '</td></tr>').join('') : '<tr><td colspan="7"><small>No errors reported.</small></td></tr>') + '</table></div>'
}

const TABS = { overview: 'Overview', users: 'Users', plugins: 'Plugins', events: 'History', errors: 'Errors' }
function render() {
	if (!D) return
	$('#tabs').innerHTML = Object.entries(TABS).map(([k, v]) => '<button class="' + (k === tab ? 'on' : '') + '" data-tab="' + k + '">' + v + '</button>').join('')
	const M = model()
	const focus = document.activeElement?.id, caret = document.activeElement?.selectionStart
	$('#main').innerHTML = tab === 'users' ? usersTab(M) : tab === 'plugins' ? pluginsTab(M) : tab === 'events' ? eventsTab() : tab === 'errors' ? errorsTab() : overview(M)
	if (focus && document.getElementById(focus)) { const el = document.getElementById(focus); el.focus(); if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret) }
	$('#updated').textContent = 'data ' + new Date(D.now).toLocaleTimeString()
	localStorage.setItem('filters', JSON.stringify(F)); localStorage.setItem('tab', tab)
}

function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => el.style.display = 'none', 3500) }
async function load() {
	const r = await fetch('/api/data', { cache: 'no-store' })
	if (!r.ok) { $('#main').textContent = 'Could not load: ' + r.status; return }
	D = await r.json(); render()
}
async function post(path, body) {
	const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	if (!r.ok) throw new Error(await r.text())
}

function csv() {
	const M = model(), rows = [['user_id', 'username', 'plugin', 'state', 'version', 'platform', 'os', 'device', 'discord', 'valenced', 'first_seen', 'last_seen', 'errors']]
	for (const u of filtered(M)) for (const r of u.shown) rows.push([u.user_id, u.username, r.plugin, r._state, r.plugin_version, u.platform, u.os_version, u.device || '', u.discord_version, u.valenced_version, new Date(r.first_seen).toISOString(), new Date(r.last_seen).toISOString(), r.errors_total || 0])
	const blob = new Blob([rows.map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n')], { type: 'text/csv' })
	const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'plugin-stats.csv'; a.click()
}

document.addEventListener('input', e => {
	const id = e.target.id
	if (id === 'f-q') { F.q = e.target.value; render() }
})
document.addEventListener('change', e => {
	const id = e.target.id, v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
	const map = { 'f-plugin': 'plugin', 'f-plugin2': 'plugin', 'f-state': 'state', 'f-version': 'version', 'f-platform': 'platform', 'f-current': 'current', 'f-errors': 'errors', 'f-kind': 'kind' }
	if (map[id]) { F[map[id]] = v; if (id === 'f-plugin') F.version = ''; render() }
	if (id === 'auto') localStorage.setItem('auto', v ? '1' : '')
})
document.addEventListener('click', async e => {
	const t = e.target.closest('button,tr.user,a[data-goto],th[data-sort]')
	if (!t) return
	if (t.dataset.tab) { tab = t.dataset.tab; render(); return }
	if (t.dataset.sort) { sortDir = sortKey === t.dataset.sort ? -sortDir : -1; sortKey = t.dataset.sort; render(); return }
	if (t.dataset.goto) { e.preventDefault(); tab = 'users'; F.q = t.dataset.goto; open.add(t.dataset.goto); render(); return }
	if (t.id === 'f-clear') { Object.assign(F, { q: '', plugin: '', state: '', platform: '', version: '', current: false, errors: false, kind: '' }); render(); return }
	if (t.id === 'export') { csv(); return }
	if (t.id === 'reload') { load(); return }
	if (t.id === 'startOver') {
		const typed = prompt('This deletes ALL statistics (users, plugins, history, errors) and asks every device seen so far to report again from zero. Type START OVER to confirm.')
		if (typed !== 'START OVER') { if (typed != null) toast('Not confirmed: nothing was deleted.'); return }
		const r = await fetch('/api/start-over', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'START OVER' }) })
		const a = await r.json().catch(() => ({}))
		toast(r.ok ? 'Deleted. Waiting for ' + a.waiting + ' devices to report again.' : 'Failed: ' + (a.error || r.status))
		load(); return
	}
	if (t.id === 'refreshAll') { if (!confirm('Ask every device with the new statistics to report now? Devices answer within about 10 minutes while Discord is open.')) return; await post('/api/refresh', { userId: 'all' }); toast('Asked everyone. Reports arrive while Discord is open.'); load(); return }
	if (t.dataset.refresh) { e.stopPropagation(); await post('/api/refresh', { userId: t.dataset.refresh }); toast('Asked. The device answers within about 10 minutes while Discord is open.'); load(); return }
	if (t.dataset.forget) { e.stopPropagation(); const what = t.dataset.plugin ? short(t.dataset.plugin) + ' for this user' : 'everything about this user'; if (!confirm('Delete ' + what + '? This cannot be undone.')) return; await post('/api/forget', { userId: t.dataset.forget, plugin: t.dataset.plugin || undefined }); toast('Deleted.'); load(); return }
	if (t.dataset.user && !e.target.closest('.detail')) { const id = t.dataset.user; open.has(id) ? open.delete(id) : open.add(id); render() }
})
$('#auto').checked = !!localStorage.getItem('auto')
setInterval(() => { if ($('#auto').checked && document.visibilityState === 'visible') load() }, 120000)
load()
</script></body></html>`
