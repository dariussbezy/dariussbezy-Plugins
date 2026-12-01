// The plugin statistics dashboard, ported from the stats worker (apps/stats-worker/worker.js).
// It reads the same database through /api/admin/stats, which only the owner can open.
import { toast as siteToast } from './app.js'

let reload = null
/** Draws the dashboard into #stats-main; the owner page calls it every time the tab opens. */
export function mountStats() {
	if (reload) return reload()

	const DAY = 864e5
	/** A plugin with no report for this long, while its device stays silent too, counts as idle. */
	const IDLE = 2 * DAY
	const $ = s => document.querySelector(s)
	const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
	const short = id => String(id).replace(/^dariuss\./, '')
	let D = null, tab = localStorage.getItem('stats-tab') || 'overview', open = new Set(), sortKey = 'seen', sortDir = -1
	const F = Object.assign({ q: '', plugin: '', state: '', platform: '', version: '', current: false, errors: false }, JSON.parse(localStorage.getItem('stats-filters') || '{}'))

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
		$('#stabs').innerHTML = Object.entries(TABS).map(([k, v]) => '<button class="' + (k === tab ? 'on' : '') + '" data-stab="' + k + '">' + v + '</button>').join('')
		const M = model()
		const focus = document.activeElement?.id, caret = document.activeElement?.selectionStart
		$('#stats-main').innerHTML = tab === 'users' ? usersTab(M) : tab === 'plugins' ? pluginsTab(M) : tab === 'events' ? eventsTab() : tab === 'errors' ? errorsTab() : overview(M)
		if (focus && document.getElementById(focus)) { const el = document.getElementById(focus); el.focus(); if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret) }
		$('#updated').textContent = 'data ' + new Date(D.now).toLocaleTimeString()
		localStorage.setItem('stats-filters', JSON.stringify(F)); localStorage.setItem('stats-tab', tab)
	}

	function toast(t) { siteToast(t) }
	async function load() {
		const r = await fetch('/api/admin/stats', { cache: 'no-store' })
		if (!r.ok) { const e = await r.json().catch(() => ({})); $('#stats-main').innerHTML = '<p class="empty">' + esc(e.error || ('Could not load: ' + r.status)) + '</p>'; return }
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
		if (id === 'auto') localStorage.setItem('stats-auto', v ? '1' : '')
	})
	document.addEventListener('click', async e => {
		const t = e.target.closest('button,tr.user,a[data-goto],th[data-sort]')
		if (!t) return
		if (t.dataset.stab) { tab = t.dataset.stab; render(); return }
		if (t.dataset.sort) { sortDir = sortKey === t.dataset.sort ? -sortDir : -1; sortKey = t.dataset.sort; render(); return }
		if (t.dataset.goto) { e.preventDefault(); tab = 'users'; F.q = t.dataset.goto; open.add(t.dataset.goto); render(); return }
		if (t.id === 'f-clear') { Object.assign(F, { q: '', plugin: '', state: '', platform: '', version: '', current: false, errors: false, kind: '' }); render(); return }
		if (t.id === 'export') { csv(); return }
		if (t.id === 'reload') { load(); return }
		if (t.id === 'startOver') {
			const typed = prompt('This deletes ALL statistics (users, plugins, history, errors) and asks every device seen so far to report again from zero. Type START OVER to confirm.')
			if (typed !== 'START OVER') { if (typed != null) toast('Not confirmed: nothing was deleted.'); return }
			const r = await fetch('/api/admin/stats/start-over', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'START OVER' }) })
			const a = await r.json().catch(() => ({}))
			toast(r.ok ? 'Deleted. Waiting for ' + a.waiting + ' devices to report again.' : 'Failed: ' + (a.error || r.status))
			load(); return
		}
		if (t.id === 'refreshAll') { if (!confirm('Ask every device with the new statistics to report now? Devices answer within about 10 minutes while Discord is open.')) return; await post('/api/admin/stats/refresh', { userId: 'all' }); toast('Asked everyone. Reports arrive while Discord is open.'); load(); return }
		if (t.dataset.refresh) { e.stopPropagation(); await post('/api/admin/stats/refresh', { userId: t.dataset.refresh }); toast('Asked. The device answers within about 10 minutes while Discord is open.'); load(); return }
		if (t.dataset.forget) { e.stopPropagation(); const what = t.dataset.plugin ? short(t.dataset.plugin) + ' for this user' : 'everything about this user'; if (!confirm('Delete ' + what + '? This cannot be undone.')) return; await post('/api/admin/stats/forget', { userId: t.dataset.forget, plugin: t.dataset.plugin || undefined }); toast('Deleted.'); load(); return }
		if (t.dataset.user && !e.target.closest('.detail')) { const id = t.dataset.user; open.has(id) ? open.delete(id) : open.add(id); render() }
	})
	$('#auto').checked = !!localStorage.getItem('stats-auto')
	setInterval(() => { if ($('#auto')?.checked && document.visibilityState === 'visible') load() }, 120000)
	load()
	reload = () => {
		$('#auto').checked = !!localStorage.getItem('stats-auto')
		load()
	}
}
