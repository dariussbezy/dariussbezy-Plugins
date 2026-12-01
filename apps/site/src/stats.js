// The owner's plugin statistics. The plugins still report to the stats worker
// (plugin-stats.dariussfun.workers.dev), which writes these tables; the site only reads them and
// sends the owner's requests (refresh, forget, start over) through the same tables.

const DAY = 86400000
const KEEP = 120 * DAY
const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const validUser = id => typeof id === 'string' && /^\d{5,24}$/.test(id)
const validPlugin = id => typeof id === 'string' && id.length <= 80 && /^[\w.-]+$/.test(id)
const json = (data, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

export async function data(env) {
	const now = Date.now()
	try {
		const [reports, users, events, errors, daily, pending] = await env.DB.batch([
			env.DB.prepare('SELECT * FROM reports ORDER BY last_seen DESC LIMIT 5000'),
			env.DB.prepare('SELECT * FROM users ORDER BY last_seen DESC LIMIT 3000'),
			env.DB.prepare('SELECT * FROM events WHERE at >= ?1 ORDER BY at DESC LIMIT 3000').bind(now - KEEP),
			env.DB.prepare('SELECT * FROM errors ORDER BY last_at DESC LIMIT 2000'),
			env.DB.prepare('SELECT day, plugin, users FROM daily_totals WHERE day >= ?1 AND users > 0 ORDER BY day').bind(
				dayOf(now - 90 * DAY),
			),
			env.DB.prepare('SELECT COUNT(*) AS waiting, MIN(requested_at) AS since FROM pending'),
		])
		return json({
			now,
			reports: reports.results,
			users: users.results,
			events: events.results,
			errors: errors.results,
			daily: daily.results,
			pending: pending.results[0] ?? { waiting: 0, since: null },
		})
	} catch (error) {
		return json({ error: `The statistics tables are not ready: ${error?.message ?? error}. Redeploy the stats worker first.` }, 503)
	}
}

export async function refresh(form, env) {
	const now = Date.now()
	if (form.userId === 'all') {
		await env.DB.prepare('UPDATE users SET refresh_requested = ?1 WHERE lib >= 2').bind(now).run()
		return json({ ok: true })
	}
	if (!validUser(form.userId)) return json({ error: 'Unknown user.' }, 400)
	await env.DB.prepare(
		`INSERT INTO users (user_id, first_seen, last_seen, refresh_requested) VALUES (?1, ?2, ?2, ?2)
		ON CONFLICT(user_id) DO UPDATE SET refresh_requested = ?2`,
	)
		.bind(form.userId, now)
		.run()
	return json({ ok: true })
}

export async function forget(form, env) {
	if (!validUser(form.userId)) return json({ error: 'Unknown user.' }, 400)
	if (form.plugin) {
		if (!validPlugin(form.plugin)) return json({ error: 'Unknown plugin.' }, 400)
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

export async function startOver(form, env) {
	if (form.confirm !== 'START OVER') return json({ error: 'Type START OVER to confirm.' }, 400)
	const now = Date.now()
	await env.DB.batch([
		env.DB.prepare(
			`INSERT OR REPLACE INTO pending (user_id, requested_at)
			SELECT user_id, ?1 FROM users UNION SELECT user_id, ?1 FROM reports`,
		).bind(now),
		...['reports', 'errors', 'daily', 'events', 'users', 'daily_totals'].map(table => env.DB.prepare(`DELETE FROM ${table}`)),
	])
	const row = await env.DB.prepare('SELECT COUNT(*) AS waiting FROM pending').first()
	return json({ ok: true, waiting: row?.waiting ?? 0 })
}
