// Local preview of the whole site without Cloudflare: serves dist/ like Cloudflare's static
// assets, runs src/worker.js for /api/* and /feedback/*, and stands in for D1 with SQLite.
// Sign in without Discord at /api/auth/dev?as=owner (or user, other).
//
//   npm run dev      then open http://localhost:8787

import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import statsWorker from '../../stats-worker/worker.js'
import worker from '../src/worker.js'

const here = dirname(fileURLToPath(import.meta.url))
const dist = resolve(here, '..', 'dist')
const PORT = Number(process.env.PORT ?? 8787)
const db = new DatabaseSync(join(here, '..', '.dev.sqlite'))

/* ---------- D1 stand-in ---------- */

const value = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v)
const plain = row => (row ? { ...row } : null)
const returnsRows = sql => /^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql)
class Statement {
	constructor(sql, params = []) {
		this.sql = sql
		this.params = params
	}
	bind(...params) {
		return new Statement(this.sql, params.map(value))
	}
	async first(column) {
		const row = plain(db.prepare(this.sql).get(...this.params))
		return row && column ? row[column] : row
	}
	async all() {
		return { success: true, results: db.prepare(this.sql).all(...this.params).map(plain), meta: {} }
	}
	async run() {
		if (returnsRows(this.sql)) return this.all()
		const result = db.prepare(this.sql).run(...this.params)
		return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }
	}
}
const D1 = {
	prepare: sql => new Statement(sql),
	async batch(statements) {
		db.exec('BEGIN')
		try {
			const out = []
			for (const s of statements) out.push(await s.run())
			db.exec('COMMIT')
			return out
		} catch (error) {
			db.exec('ROLLBACK')
			throw error
		}
	},
}

/* ---------- static files, like Cloudflare (drop-trailing-slash, 404-page) ---------- */

const TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.svg': 'image/svg+xml',
	'.zip': 'application/zip',
	'.webmanifest': 'application/manifest+json',
}
const isFile = path => existsSync(path) && statSync(path).isFile()
function asset(input) {
	const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, `http://localhost:${PORT}`)
	let path = decodeURIComponent(url.pathname)
	if (path.length > 1 && path.endsWith('/')) return new Response(null, { status: 307, headers: { location: path.slice(0, -1) } })
	if (path.endsWith('.html')) path = path.slice(0, -5)
	const candidates = path === '/' ? ['index.html'] : [path.slice(1), `${path.slice(1)}.html`, `${path.slice(1)}/index.html`]
	for (const candidate of candidates) {
		const file = join(dist, candidate)
		if (file.startsWith(dist) && isFile(file))
			return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } })
	}
	return new Response(readFileSync(join(dist, '404.html')), { status: 404, headers: { 'content-type': TYPES['.html'] } })
}

const env = {
	DB: D1,
	ASSETS: { fetch: async input => asset(input) },
	DEV: '1',
	OWNER_ID: '908767091522420817',
	DISCORD_CLIENT_ID: 'dev',
	DISCORD_CLIENT_SECRET: 'dev-only-secret',
}
// Optional .dev.vars (git-ignored) with KEY=value lines, for example a real Discord app to test
// the real sign in: DISCORD_CLIENT_ID=... and DISCORD_CLIENT_SECRET=..., with the redirect
// http://localhost:8787/api/auth/callback added to that app in the Discord Developer Portal.
const vars = join(here, '..', '.dev.vars')
if (existsSync(vars))
	for (const line of readFileSync(vars, 'utf8').split(/\r?\n/)) {
		const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
		if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '')
	}
const context = { waitUntil: promise => promise?.catch?.(console.error) }

/* ---------- sample statistics, written through the real stats worker ---------- */

const statsEnv = { DB: D1, DASH_PASSWORD: 'dev' }
async function seedStats() {
	const known = db.prepare("SELECT name FROM sqlite_master WHERE name = 'reports'").get()
	if (known && db.prepare('SELECT COUNT(*) AS n FROM reports').get().n > 0) return
	const plugins = JSON.parse(readFileSync(join(dist, 'data', 'plugins.json'), 'utf8'))
	for (let i = 0; i < 24; i++) {
		const mine = plugins.filter((_, n) => (n + i) % 3 !== 0).slice(0, 4 + (i % 9))
		await statsWorker.fetch(
			new Request('https://stats/v2/report', {
				method: 'POST',
				body: JSON.stringify({
					userId: String(200000000000000000n + BigInt(i)),
					username: `sample${i}`,
					platform: i % 3 ? 'android' : 'ios',
					osVersion: i % 3 ? '34' : '18.1',
					discordVersion: '260.0',
					valencedVersion: '1.4.0',
					device: i % 3 ? 'Pixel 8' : 'iPhone 15',
					locale: 'en-US',
					lib: 2,
					reason: 'start',
					plugins: mine.map(p => ({ id: p.id, version: p.version, settings: { enabled: true } })),
					installed: {},
				}),
			}),
			statsEnv,
			context,
		)
	}
	console.log('Seeded sample statistics for 24 devices.')
}

/* ---------- server ---------- */

createServer(async (req, res) => {
	try {
		const url = new URL(req.url, `http://localhost:${PORT}`)
		const chunks = []
		for await (const chunk of req) chunks.push(chunk)
		const request = new Request(url, {
			method: req.method,
			headers: Object.entries(req.headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map(x => [k, x]) : [[k, v]])),
			body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
			redirect: 'manual',
		})
		const viaWorker = url.pathname.startsWith('/api/') || url.pathname.startsWith('/feedback/')
		const response = viaWorker ? await worker.fetch(request, env, context) : asset(request)
		const headers = {}
		response.headers.forEach((v, k) => {
			if (k !== 'set-cookie') headers[k] = v
		})
		const cookies = response.headers.getSetCookie?.() ?? []
		// Browsers keep Secure cookies on localhost, but plain http in other tools would drop them.
		if (cookies.length) headers['set-cookie'] = cookies
		res.writeHead(response.status, headers)
		res.end(Buffer.from(await response.arrayBuffer()))
	} catch (error) {
		console.error(error)
		res.writeHead(500, { 'content-type': 'text/plain' })
		res.end(String(error?.stack ?? error))
	}
}).listen(PORT, async () => {
	await seedStats().catch(error => console.error('Sample statistics failed:', error))
	console.log(`Site running at http://localhost:${PORT}`)
})
