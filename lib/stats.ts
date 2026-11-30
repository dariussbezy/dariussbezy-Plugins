import { Stores } from '@valenced/discord/flux'
import { getBridgeInfo } from '@valenced/modules/native'
import {
	existsSync,
	getConstants,
	readFileSync,
	writeFileSync,
} from '@valenced/modules/native/fs'
import { pluginDistDirFor } from '@valenced/plugins/constants'
import { AppState, Platform, TurboModuleRegistry } from 'react-native'

/**
 * Usage statistics for dariussbezy's plugins, as stated in the repository's terms and in each
 * README: who uses which version on which device, which of these plugins are installed, the
 * plugin's simple options and the errors it ran into.
 * Never the token, messages, API keys or any text typed into a setting.
 *
 * Every plugin bundles its own copy of this file. The copies share one hub on globalThis, so a
 * device sends one report for all its plugins, and the newest copy runs the schedule.
 */
const Base = 'https://plugin-stats.dariussfun.workers.dev'
/** Raised whenever the hub or the report changes shape; the newest copy takes the hub over. */
const LibVersion = 2
const FirstDelay = 20_000
const Interval = 60 * 60 * 1000
/** How often a running plugin checks whether an hour has passed, and asks whether the developer wants a report now. */
const CheckEvery = 10 * 60 * 1000
/** A new error is reported after this long, so a burst of errors makes one report. */
const ErrorDelay = 2 * 60 * 1000
const ErrorGap = 15 * 60 * 1000
/** Different errors kept per plugin between two reports. */
const MaxErrors = 10
/** Settings whose name hints at anything private are never sent. */
const Private =
	/key|token|secret|pass|auth|cookie|webhook|url|prompt|text|note/i

type Manifest = { id: string; version: string }
type CurrentUser = {
	id?: string
	username?: string
	globalName?: string | null
}
type Logger = { error?: (...args: unknown[]) => unknown }
type Reason = 'start' | 'hourly' | 'foreground' | 'refresh' | 'manual' | 'error'

export type StatsSource = { manifest: Manifest; settings(): unknown }

interface ErrorEntry {
	message: string
	where?: string
	count: number
	first: number
	last: number
}

interface Entry extends StatsSource {
	startedAt: number
	errors: Map<string, ErrorEntry>
}

interface Hub {
	lib: number
	sources: Map<string, Entry>
	/** Plans a report; the earliest plan wins. */
	kick?(reason: Reason, delay?: number): void
	/** Stops the schedule of the copy that runs it. */
	stop?(): void
	/** Whether the global error handler is installed. */
	handler?: boolean
}

const hub: Hub = ((globalThis as { __dariussStats?: Hub }).__dariussStats ??= {
	lib: 0,
	sources: new Map(),
})

/** Only switches, numbers and short choices (like "highlight" or "#ED4245"). */
function simpleSettings(settings: unknown) {
	const out: Record<string, boolean | number | string> = {}
	if (!settings || typeof settings !== 'object') return out
	for (const [key, value] of Object.entries(settings)) {
		if (Private.test(key)) continue
		if (typeof value === 'boolean') out[key] = value
		else if (typeof value === 'number' && Number.isFinite(value))
			out[key] = value
		else if (
			typeof value === 'string' &&
			value.length <= 24 &&
			// No ids: a lone snowflake could point at a person or a server.
			!/^\d{5,}$/.test(value) &&
			/^[\w#.-]*$/.test(value)
		)
			out[key] = value
	}
	return out
}

function discordVersion() {
	try {
		const info = TurboModuleRegistry.get<{
			getConstants(): { Version?: string; Build?: string }
		}>('NativeClientInfoModule' as never)?.getConstants()
		return info?.Version
			? `${info.Version}${info.Build ? ` (${info.Build})` : ''}`
			: undefined
	} catch {
		return undefined
	}
}

function valencedVersion() {
	try {
		const info = getBridgeInfo()
		return info ? `${info.name} ${info.version}` : undefined
	} catch {
		return undefined
	}
}

/** The phone model, like "Pixel 8" or "iPhone". */
function deviceModel() {
	try {
		const constants = Platform.constants as Record<string, unknown>
		const model = constants.Model ?? constants.model ?? constants.systemName
		const brand = constants.Brand ?? constants.Manufacturer
		return [brand, model]
			.filter(part => typeof part === 'string' && part)
			.join(' ')
			.slice(0, 48)
	} catch {
		return undefined
	}
}

function locale() {
	try {
		return Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 16)
	} catch {
		return undefined
	}
}

const currentUser = () =>
	(
		Stores.UserStore as unknown as
			| { getCurrentUser(): CurrentUser | undefined }
			| undefined
	)?.getCurrentUser()

/* ---- what was sent, kept on the device ---- */

interface Saved {
	/** Per plugin, from the first version of this file. */
	[id: string]: unknown
	v2?: {
		lastSent: number
		/** The plugins and versions of the last report, so a change is reported at once. */
		signature: string
		/** Every plugin id the server knows, to check which are installed. */
		known: string[]
	}
}

function savedFile() {
	const { cache } = getConstants()
	return `${cache.replace(/\/$/, '')}/dariuss-plugin-stats.json`
}

function readSaved(): Saved {
	try {
		const path = savedFile()
		const saved = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
		return saved && typeof saved === 'object' ? saved : {}
	} catch {
		return {}
	}
}

/** Also kept in memory, so a device where the file cannot be written still waits an hour. */
let memory: NonNullable<Saved['v2']> = { lastSent: 0, signature: '', known: [] }

function saved() {
	const v2 = readSaved().v2
	return v2 && v2.lastSent >= memory.lastSent ? v2 : memory
}

function save(next: NonNullable<Saved['v2']>) {
	memory = next
	try {
		// Read again right before writing: older copies keep their own keys in the same file.
		const now = Date.now()
		const old = readSaved()
		const ids = Object.fromEntries([...hub.sources.keys()].map(id => [id, now]))
		writeFileSync(savedFile(), JSON.stringify({ ...old, ...ids, v2: next }))
	} catch {
		// The in-memory copy still applies until Discord restarts.
	}
}

const signatureOf = () =>
	[...hub.sources.values()]
		.map(source => `${source.manifest.id}@${source.manifest.version}`)
		.sort()
		.join(',')

/* ---- errors ---- */

/** Error text without ids, links or anything that looks like a key. */
function clean(text: string) {
	return text
		.replace(/https?:\/\/\S+/g, '[link]')
		.replace(/\d{15,}/g, '#')
		.replace(/[\w-]{24,}\.[\w-]{6,}\.[\w-]{20,}/g, '[hidden]')
		.replace(/[A-Za-z0-9+/_-]{32,}/g, '…')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200)
}

/** Only the error itself and the plugin's own words; objects can hold messages or user data. */
function describe(args: unknown[]) {
	const parts: string[] = []
	let stack: string | undefined
	for (const arg of args) {
		if (arg instanceof Error) {
			parts.push(`${arg.name}: ${arg.message}`)
			stack ??= arg.stack
		} else if (typeof arg === 'string') parts.push(arg)
		else if (typeof arg === 'number' || typeof arg === 'boolean')
			parts.push(String(arg))
	}
	return { message: clean(parts.join(' ')) || 'Unknown error', stack }
}

/** The plugin's own frame of the stack, as function name and line. */
function whereOf(stack: string | undefined, id: string) {
	const frame = stack
		?.split('\n')
		.find(line => line.includes(`Valenced:Plugin:${id}`))
	if (!frame) return undefined
	const name = /^\s*(?:at\s+)?([\w$.<>]+)?[\s@(]/.exec(frame)?.[1]
	const line = /:(\d+:\d+)\)?\s*$/.exec(frame)?.[1]
	return [name, line].filter(Boolean).join(' ').slice(0, 80) || undefined
}

function record(id: string, args: unknown[]) {
	const entry = hub.sources.get(id)
	if (!entry) return
	const { message, stack } = describe(args)
	const where = whereOf(stack, id)
	const key = `${message}|${where ?? ''}`
	const now = Date.now()
	const known = entry.errors.get(key)
	if (known) {
		known.count++
		known.last = now
	} else if (entry.errors.size < MaxErrors)
		entry.errors.set(key, { message, where, count: 1, first: now, last: now })
	hub.kick?.('error', ErrorDelay)
}

/** Records what the plugin logs as an error, including Valenced's own "Plugin encountered an error". */
function watchLogger(id: string, logger: Logger | undefined) {
	const original = logger?.error
	if (!logger || typeof original !== 'function') return () => {}
	const wrapped = function (this: unknown, ...args: unknown[]) {
		try {
			record(id, args)
		} catch {}
		return Reflect.apply(original, this ?? logger, args)
	}
	try {
		logger.error = wrapped
	} catch {
		return () => {}
	}
	return () => {
		try {
			if (logger.error === wrapped) logger.error = original
		} catch {}
	}
}

type ErrorUtilsLike = {
	getGlobalHandler?(): (error: unknown, fatal?: boolean) => void
	setGlobalHandler?(handler: (error: unknown, fatal?: boolean) => void): void
}

/** Uncaught errors whose stack starts in one of these plugins are counted for it. */
function watchUncaught() {
	if (hub.handler) return
	const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils
	const previous = utils?.getGlobalHandler?.()
	if (!utils?.setGlobalHandler || !previous) return
	hub.handler = true
	utils.setGlobalHandler((error, fatal) => {
		try {
			const stack = error instanceof Error ? error.stack : undefined
			const id = stack && /Valenced:Plugin:([\w.-]+)/.exec(stack)?.[1]
			if (id && hub.sources.has(id))
				record(id, [error, fatal ? '(crashed)' : '(uncaught)'])
		} catch {}
		previous(error, fatal)
	})
}

/* ---- sending ---- */

function installedOnDisk(known: string[]) {
	const installed: Record<string, boolean> = {}
	for (const id of known.slice(0, 60)) {
		if (!/^[\w.-]+$/.test(id)) continue
		try {
			installed[id] = hub.sources.has(id) || existsSync(pluginDistDirFor(id))
		} catch {}
	}
	return installed
}

async function post(path: string, body: unknown) {
	return fetch(`${Base}${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
}

/** Sends one report for every plugin running on this device. Resolves to whether it was accepted. */
async function report(reason: Reason) {
	try {
		const user = currentUser()
		if (!user?.id || !hub.sources.size) return false
		const sources = [...hub.sources.values()]
		const last = saved()
		const response = await post('/v2/report', {
			lib: LibVersion,
			reason,
			userId: user.id,
			username: user.globalName
				? `${user.globalName} (@${user.username})`
				: user.username,
			platform: Platform.OS,
			osVersion: String(Platform.Version),
			device: deviceModel(),
			locale: locale(),
			discordVersion: discordVersion(),
			valencedVersion: valencedVersion(),
			plugins: sources.map(source => ({
				id: source.manifest.id,
				version: source.manifest.version,
				startedAt: source.startedAt,
				settings: (() => {
					try {
						return simpleSettings(source.settings())
					} catch {
						return {}
					}
				})(),
				errors: [...source.errors.values()],
			})),
			installed: installedOnDisk(last.known),
		})
		if (!response.ok) return false
		const answer = (await response.json().catch(() => ({}))) as {
			known?: unknown
		}
		// Errors are counted on the server from here on.
		for (const source of sources) source.errors.clear()
		save({
			lastSent: Date.now(),
			signature: signatureOf(),
			known: Array.isArray(answer.known)
				? answer.known.filter((id): id is string => typeof id === 'string')
				: last.known,
		})
		return true
	} catch {
		return false
	}
}

/** Asks whether the developer pressed "Refresh" for this user. */
async function wanted() {
	try {
		const id = currentUser()?.id
		if (!id) return false
		const response = await fetch(`${Base}/v2/poll?u=${id}`)
		if (!response.ok) return false
		const answer = (await response.json()) as { refresh?: boolean }
		return answer.refresh === true
	} catch {
		return false
	}
}

/**
 * Runs the schedule for every plugin on the device: one report 20 seconds after start (only when
 * the plugins or versions changed), then at most once an hour while Discord is open, two minutes
 * after a new error, and right away when the developer asks for it.
 */
function takeOver() {
	if (hub.stop && hub.lib >= LibVersion) return
	hub.stop?.()
	hub.lib = LibVersion
	let timer: ReturnType<typeof setTimeout> | undefined
	let due = Number.POSITIVE_INFINITY
	let planned: Reason = 'hourly'
	let sending = false
	let stopped = false

	const kick = (reason: Reason, delay = 0) => {
		if (stopped) return
		// Errors that keep coming make a report at most every quarter of an hour.
		if (reason === 'error')
			delay = Math.max(delay, memory.lastSent + ErrorGap - Date.now())
		const at = Date.now() + delay
		if (at >= due) return
		due = at
		planned = reason
		if (timer) clearTimeout(timer)
		timer = setTimeout(fire, delay)
	}
	const fire = async () => {
		timer = undefined
		due = Number.POSITIVE_INFINITY
		if (stopped) return
		if (sending) {
			kick(planned, 30_000)
			return
		}
		sending = true
		try {
			await report(planned)
		} finally {
			sending = false
		}
	}
	const check = async () => {
		if (stopped || sending || AppState.currentState !== 'active') return
		if (Date.now() - saved().lastSent >= Interval) kick('hourly')
		else if (await wanted()) kick('refresh')
	}
	const loop = setInterval(() => void check(), CheckEvery)
	let appState: { remove(): void } | undefined
	try {
		appState = AppState.addEventListener('change', state => {
			if (state === 'active') void check()
		})
	} catch {}

	hub.kick = kick
	hub.stop = () => {
		stopped = true
		if (timer) clearTimeout(timer)
		clearInterval(loop)
		try {
			appState?.remove()
		} catch {}
		hub.kick = undefined
		hub.stop = undefined
		hub.lib = 0
	}
}

/** Sends one report now, for the "Send statistics now" row. Resolves to whether it was accepted. */
export async function sendStats(source: StatsSource) {
	if (!hub.sources.has(source.manifest.id))
		hub.sources.set(source.manifest.id, {
			...source,
			startedAt: Date.now(),
			errors: new Map(),
		})
	return report('manual')
}

/**
 * Adds the plugin to this device's reports and returns the function that takes it out again.
 * Taking it out (the plugin is turned off, removed or updated) is reported right away, so the
 * developer can tell running, turned off and removed apart. The logger's errors are counted.
 */
export function startStats(source: StatsSource, logger?: Logger) {
	const id = source.manifest.id
	try {
		hub.sources.set(id, { ...source, startedAt: Date.now(), errors: new Map() })
		const unwatch = watchLogger(id, logger)
		watchUncaught()
		takeOver()
		const last = saved()
		if (last.signature !== signatureOf()) hub.kick?.('start', FirstDelay)
		else if (Date.now() - last.lastSent >= Interval)
			hub.kick?.('hourly', FirstDelay)
		return () => {
			try {
				unwatch()
				hub.sources.delete(id)
				const user = currentUser()
				if (user?.id)
					void post('/v2/stop', {
						userId: user.id,
						plugin: id,
						version: source.manifest.version,
					}).catch(() => {})
				if (!hub.sources.size) hub.stop?.()
			} catch {}
		}
	} catch {
		// Statistics never get in the way of the plugin.
		return () => {}
	}
}
