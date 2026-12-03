import {
	exists,
	existsSync,
	getConstants,
	readFile,
	readFileSync,
	rm,
	writeFile,
} from '@valenced/modules/native/fs'
import { JournalLimit, MaxCacheSize, MinCacheSize } from './engine'
import { DefaultSettings } from './types'
import type { Data, Entry, Settings, Snapshot } from './types'

const Day = 24 * 60 * 60 * 1000
const SaveDelay = 1000
/** The message cache can be large, so a change to it alone is saved less often. */
const CacheSaveDelay = 15_000
const BackupDelay = 30_000

type Backup = { at: number; settings?: Settings; entries: Entry[] }

/**
 * A second copy of the settings and the journal, in two files written in turn, so one is always
 * whole even when the app is killed while saving. Used only when the plugin's storage comes back
 * empty, so removed entries never return from it.
 */
function backupPath(slot: number) {
	const { data } = getConstants()
	return `${data.replace(/\/$/, '')}/dariuss-aml-backup-${slot}.json`
}

/** Size of a text saved as UTF-8, without copying it. */
export function byteLength(text: string) {
	let bytes = 0
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		if (code < 0x80) bytes++
		else if (code < 0x800) bytes += 2
		else if (code >= 0xd800 && code < 0xdc00) {
			// A pair of surrogates is one 4-byte character.
			bytes += 4
			i++
		} else bytes += 3
	}
	return bytes
}

/** The numbers of the saved cache files. */
export async function readIndex(path: string): Promise<number[]> {
	try {
		if (!(await exists(path))) return []
		const list = JSON.parse(await readFile(path)) as unknown
		return Array.isArray(list)
			? list.filter((chunk): chunk is number => Number.isInteger(chunk))
			: []
	} catch {
		return []
	}
}

/** Whether a backup copy exists to fill empty storage from. */
export const hasBackup = () => !!readBackup()?.entries

/** The saved message cache. A file that cannot be read is deleted, so the next start is clean. */
export async function readCache(
	path: string,
	sized?: (bytes: number) => void,
): Promise<Snapshot[]> {
	try {
		if (!(await exists(path))) return []
		const text = await readFile(path)
		sized?.(byteLength(text))
		const list = JSON.parse(text) as unknown
		return Array.isArray(list) ? (list as Snapshot[]) : []
	} catch {
		await rm(path).catch(() => false)
		return []
	}
}

function readBackup(): Backup | undefined {
	let best: Backup | undefined
	for (const slot of [0, 1]) {
		try {
			const path = backupPath(slot)
			if (!existsSync(path)) continue
			const backup = JSON.parse(readFileSync(path)) as Backup
			if (
				typeof backup?.at === 'number' &&
				Array.isArray(backup.entries) &&
				(!best || backup.at > best.at)
			)
				best = backup
		} catch {
			// A half-written copy; the other one is used.
		}
	}
	return best
}

type JournalState = { settings: Settings; entries: Entry[] }

type Storage = { set(data: Data, replace: true): Promise<unknown> }

/** Turns whatever was saved by an older version into valid settings. */
function normalizeSettings(saved: Partial<Settings> | undefined): Settings {
	const settings = { ...DefaultSettings, ...saved }
	// 3.3.2 set everyone's cache to 50000 messages once; a limit changed after that is kept.
	if (saved && saved.cacheLimitSet !== 2) {
		settings.cacheLimit = DefaultSettings.cacheLimit
		settings.cacheLimitSet = 2
	}
	if (typeof settings.ignoredIds !== 'string') settings.ignoredIds = ''
	if (![0, 1, 7, 30].includes(settings.retentionDays))
		settings.retentionDays = 7
	if (settings.captureMode !== 'loaded') settings.captureMode = 'all'
	if (settings.quoteAuthorAs !== 'name') settings.quoteAuthorAs = 'mention'
	for (const key of ['iosDeletedHighlight', 'iosEditedHighlight'] as const)
		if (!['red', 'yellow', 'blurple'].includes(settings[key]))
			settings[key] = DefaultSettings[key]
	if (!['highlight', 'box', 'text'].includes(settings.messageStyle))
		settings.messageStyle = 'highlight'
	for (const key of ['deletedHighlightColor', 'editedHighlightColor'] as const)
		if (!/^#[0-9a-f]{6}$/i.test(String(settings[key])))
			settings[key] = DefaultSettings[key]
	if (
		typeof settings.cacheLimit !== 'number' ||
		!Number.isFinite(settings.cacheLimit)
	) {
		settings.cacheLimit = DefaultSettings.cacheLimit
	} else {
		// Values saved by older versions (25-50000) are kept, raised to the new minimum.
		settings.cacheLimit = Math.min(
			MaxCacheSize,
			Math.max(MinCacheSize, Math.round(settings.cacheLimit)),
		)
	}
	settings.serverIds = Array.isArray(settings.serverIds)
		? settings.serverIds.filter(id => typeof id === 'string')
		: []
	settings.onlySelectedServers = settings.onlySelectedServers === true
	settings.keepDMs = settings.keepDMs !== false
	if (!Array.isArray(settings.savedFilters)) settings.savedFilters = []
	if (!settings.ignoredTargets || typeof settings.ignoredTargets !== 'object')
		settings.ignoredTargets = {}
	return settings
}

/** Older entries stored the text after an edit as a plain string. */
function normalizeEntry(entry: Entry): Entry {
	const after = entry.after as Entry['after'] | string | undefined
	if (typeof after !== 'string') return entry
	return {
		...entry,
		after: {
			content: after,
			mentioned: false,
			mentions: [],
			roles: [],
			everyone: false,
			replyTo: '',
		},
	}
}

/** Settings and the journal of edits and deletions, saved to disk a moment after each change. */
export function createJournal(options: {
	storage: Storage
	/** The message cache, saved in files of at most ChunkSize messages. */
	cache: {
		take(): { changed: Map<number, Snapshot[]>; used: number[] }
		markAll(): void
		file(chunk: number): string
		index: string
	}
	report(error: unknown): void
}) {
	const listeners = new Set<() => void>()
	let state: JournalState = { settings: DefaultSettings, entries: [] }
	let timer: ReturnType<typeof setTimeout> | undefined
	let writes: Promise<unknown> = Promise.resolve()
	let backedUpAt = 0
	let slot = 0
	let backupTimer: ReturnType<typeof setTimeout> | undefined
	/** Bytes of each saved cache file, by its number. */
	const cacheSizes = new Map<number, number>()

	/** Writes the cache files that changed, removes emptied ones, then the list of files. */
	function saveCache() {
		const { changed, used } = options.cache.take()
		if (!changed.size) return
		const keep = state.settings.rememberReceived
		writes = writes
			.then(async () => {
				for (const [chunk, list] of changed) {
					const path = options.cache.file(chunk)
					if (keep && list.length) {
						const text = JSON.stringify(list)
						await writeFile(path, text)
						cacheSizes.set(chunk, byteLength(text))
					} else {
						await rm(path).catch(() => false)
						cacheSizes.delete(chunk)
					}
				}
				await writeFile(options.cache.index, JSON.stringify(keep ? used : []))
			})
			.catch(options.report)
	}

	function backup() {
		if (backupTimer !== undefined) {
			clearTimeout(backupTimer)
			backupTimer = undefined
		}
		backedUpAt = Date.now()
		slot = slot ? 0 : 1
		const { settings, entries } = state
		const copy: Backup = {
			at: backedUpAt,
			settings,
			entries: settings.persist ? prune(entries) : [],
		}
		try {
			void writeFile(backupPath(slot), JSON.stringify(copy)).catch(
				options.report,
			)
		} catch (error) {
			options.report(error)
		}
	}
	/** At most every 30 seconds, except right away when asked (going to the background, removals). */
	function scheduleBackup(now = false) {
		if (now) return backup()
		const wait = backedUpAt + BackupDelay - Date.now()
		if (wait <= 0) return backup()
		backupTimer ??= setTimeout(backup, wait)
	}

	const prune = (entries: Entry[], settings = state.settings) => {
		const cutoff = settings.retentionDays
			? Date.now() - settings.retentionDays * Day
			: 0
		return entries
			.filter(entry => entry?.before?.id && entry.at >= cutoff)
			.slice(0, JournalLimit)
	}
	const emit = () => {
		for (const listener of listeners) listener()
	}

	let due = Number.POSITIVE_INFINITY

	function flush(backupNow = false) {
		if (timer !== undefined) {
			clearTimeout(timer)
			timer = undefined
		}
		due = Number.POSITIVE_INFINITY
		const { settings, entries } = state
		const data: Data = {
			settings,
			entries: settings.persist ? prune(entries) : [],
		}
		writes = writes
			.then(() => options.storage.set(data, true))
			.catch(options.report)
		saveCache()
		scheduleBackup(backupNow)
		return writes
	}

	/** Saves after `delay`, or sooner when a save is already due sooner. */
	function schedule(delay = SaveDelay) {
		const at = Date.now() + delay
		if (timer !== undefined) {
			if (due <= at) return
			clearTimeout(timer)
		}
		due = at
		timer = setTimeout(() => void flush(), delay)
	}

	return {
		state: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener)
			return () => void listeners.delete(listener)
		},
		load(stored: Partial<Data> | undefined) {
			let data = stored
			// Storage that came back empty (lost while saving) is filled from the backup copy. A journal
			// the user cleared was backed up empty too, so nothing removed comes back.
			if (!data?.entries?.length) {
				const copy = readBackup()
				if (copy?.entries.length) {
					const untouched =
						!data?.settings ||
						JSON.stringify(data.settings) === JSON.stringify(DefaultSettings)
					data = {
						...data,
						settings: untouched
							? (copy.settings ?? data?.settings)
							: data?.settings,
						entries: copy.entries,
					} as Partial<Data>
				}
			}
			const settings = normalizeSettings(data?.settings)
			// Caches saved before "remember new messages" existed implied it.
			if (data?.settings?.rememberReceived === undefined && settings.persist)
				settings.rememberReceived = true
			const saved = Array.isArray(data?.entries)
				? data.entries.map(normalizeEntry)
				: []
			state = {
				settings,
				entries: settings.persist ? prune(saved, settings) : [],
			}
			emit()
			return Array.isArray(data?.recent) ? data.recent : []
		},
		update(patch: Partial<Settings>) {
			const before = state.settings
			const settings = { ...before, ...patch }
			state = { settings, entries: prune(state.entries, settings) }
			emit()
			if (before.rememberReceived && !settings.rememberReceived)
				options.cache.markAll()
			if (
				(before.persist && !settings.persist) ||
				(before.rememberReceived && !settings.rememberReceived)
			)
				void flush()
			else schedule()
		},
		record(entry: Entry) {
			state = { ...state, entries: prune([entry, ...state.entries]) }
			emit()
			schedule()
		},
		remove(entries: readonly Entry[]) {
			if (!entries.length) return
			const selected = new Set(entries)
			state = {
				...state,
				entries: state.entries.filter(entry => !selected.has(entry)),
			}
			emit()
			void flush(true)
		},
		/** Records the size of a cache file read at the start. */
		cacheFileRead(chunk: number, bytes: number) {
			cacheSizes.set(chunk, bytes)
		},
		/** How much the saved cache takes on the phone. */
		cacheFiles() {
			let bytes = 0
			for (const size of cacheSizes.values()) bytes += size
			return { bytes, files: cacheSizes.size }
		},
		/** The cache changed; save it if it is being remembered. */
		touched() {
			if (state.settings.persist || state.settings.rememberReceived)
				schedule(CacheSaveDelay)
		},
		/** Saves now; `backupNow` also writes the backup copy (when the app goes to the background). */
		flush,
		reset() {
			state = { settings: state.settings, entries: [] }
			emit()
		},
	}
}

export type Journal = ReturnType<typeof createJournal>
