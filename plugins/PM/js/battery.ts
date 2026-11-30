import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import {
	existsSync,
	getConstants,
	readFileSync,
	writeFileSync,
} from '@valenced/modules/native/fs'
import { AppState } from 'react-native'
import { stats } from './monitor'

/**
 * Battery estimate per plugin for one discharge session (from unplugging until the phone charges).
 *
 * Phones only report battery use per app, so a plugin's share cannot be measured directly. The
 * estimate takes the battery used while Discord was open and splits it by how long each plugin kept
 * the JS thread busy in that time: a plugin busy for 2% of the time gets about 2% of that battery.
 * The battery level comes from Discord's own device state (modules/device/native/DeviceState.tsx),
 * on Android and iOS.
 */

/** How often the level and the plugin times are read while Discord is open. */
const SAMPLE_MS = 60_000
/** A longer gap between two readings means Discord was closed (or the phone asleep) in between. */
const GAP_MS = 3 * 60_000
/** A level this much higher than the last reading means the phone was charged: a new session. */
const CHARGED = 0.02

interface DeviceState {
	batteryLevel?: number
	/** Set when Discord could not read the real state and filled in defaults. */
	fallback?: boolean
}

export interface BatterySession {
	startedAt: number
	startLevel: number
	lastLevel: number
	lastAt: number
	/** Time Discord was open and measured. */
	openMs: number
	/** Battery used (0 to 1) between readings taken while Discord was open. */
	openUsed: number
	/** Battery used while Discord was closed or the phone slept. */
	closedUsed: number
	/** JS thread time per plugin while open, in ms. */
	plugins: Record<string, number>
}

interface Saved {
	current?: BatterySession
	previous?: BatterySession
}

export const battery: {
	available: boolean | undefined
	current?: BatterySession
	previous?: BatterySession
	error?: string
} = { available: undefined }

/** The plugin times at the last reading, to count only what happened since. */
const lastMs = new Map<string, number>()

function file() {
	const { cache } = getConstants()
	return `${cache.replace(/\/$/, '')}/dariuss-pm-battery.json`
}

function load() {
	try {
		const path = file()
		if (!existsSync(path)) return
		const saved = JSON.parse(readFileSync(path)) as Saved
		battery.current = saved.current
		battery.previous = saved.previous
	} catch {
		// A broken file only loses the estimate.
	}
}

function save() {
	try {
		writeFileSync(
			file(),
			JSON.stringify({ current: battery.current, previous: battery.previous }),
		)
	} catch {}
}

type DeviceModule = { getDeviceState(): Promise<DeviceState> | DeviceState }

/** The battery level from 0 to 1, or undefined when Discord cannot tell. */
async function readLevel(): Promise<number | undefined> {
	const [module] = lookupModule(withProps<DeviceModule>('getDeviceState'), {
		cached: false,
		initialize: true,
	})
	if (typeof module?.getDeviceState !== 'function') return undefined
	const state = await module.getDeviceState()
	if (!state || state.fallback) return undefined
	const level = state.batteryLevel
	if (typeof level !== 'number' || !Number.isFinite(level) || level < 0)
		return undefined
	return level > 1 ? level / 100 : level
}

/** Plugin times since the last reading. A reset in the monitor starts the counts over. */
function pluginDeltas() {
	const out: Record<string, number> = {}
	for (const entry of stats.values()) {
		const before = lastMs.get(entry.id) ?? entry.ms
		const delta = entry.ms >= before ? entry.ms - before : entry.ms
		lastMs.set(entry.id, entry.ms)
		if (delta > 0) out[entry.id] = delta
	}
	return out
}

function newSession(level: number, now: number): BatterySession {
	return {
		startedAt: now,
		startLevel: level,
		lastLevel: level,
		lastAt: now,
		openMs: 0,
		openUsed: 0,
		closedUsed: 0,
		plugins: {},
	}
}

async function sample() {
	let level: number | undefined
	try {
		level = await readLevel()
	} catch (error) {
		battery.error = error instanceof Error ? error.message : String(error)
	}
	battery.available = level !== undefined
	const now = Date.now()
	const deltas = pluginDeltas()
	if (level === undefined) return
	let session = battery.current
	if (!session || level >= session.lastLevel + CHARGED) {
		// Charged since the last reading: the finished session is kept for comparison.
		if (session && session.startLevel - session.lastLevel > 0)
			battery.previous = session
		session = newSession(level, now)
		battery.current = session
		save()
		return
	}
	const gap = now - session.lastAt
	const used = Math.max(0, session.lastLevel - level)
	if (gap <= GAP_MS) {
		session.openMs += gap
		session.openUsed += used
		for (const [id, ms] of Object.entries(deltas))
			session.plugins[id] = (session.plugins[id] ?? 0) + ms
	} else session.closedUsed += used
	session.lastLevel = Math.min(session.lastLevel, level)
	session.lastAt = now
	save()
}

/** Starts a new session now, for the "Start over" row. */
export function restartBattery() {
	const session = battery.current
	if (session && session.startLevel - session.lastLevel > 0)
		battery.previous = session
	battery.current = session
		? newSession(session.lastLevel, Date.now())
		: undefined
	save()
	void sample()
}

export interface PluginBattery {
	id: string
	ms: number
	/** Estimated battery used, 0 to 1. */
	used: number
}

/** Each plugin's share of the battery used while Discord was open, biggest first. */
export function estimate(session: BatterySession): PluginBattery[] {
	if (session.openMs <= 0) return []
	return Object.entries(session.plugins)
		.map(([id, ms]) => ({
			id,
			ms,
			used: session.openUsed * Math.min(1, ms / session.openMs),
		}))
		.sort((a, b) => b.used - a.used)
}

/** Reads the battery every minute while Discord is in the foreground. */
export function startBattery() {
	load()
	// Times from before this start belong to no reading.
	for (const entry of stats.values()) lastMs.set(entry.id, entry.ms)
	let timer: ReturnType<typeof setInterval> | undefined
	const run = () => {
		if (timer) return
		void sample()
		timer = setInterval(() => void sample(), SAMPLE_MS)
	}
	const pause = () => {
		if (timer) clearInterval(timer)
		timer = undefined
	}
	if (AppState.currentState === 'active') run()
	const listener = AppState.addEventListener('change', state => {
		if (state === 'active') run()
		else {
			// One last reading, so the time up to now counts as open.
			void sample()
			pause()
		}
	})
	return () => {
		pause()
		listener.remove()
	}
}
