import type { JsonStorage } from '@valenced/json-storage'

export type TransparencyLevel = 'low' | 'medium' | 'high'
export const TransparencyLevels: TransparencyLevel[] = ['low', 'medium', 'high']

/** How the status starts: "Listening to", "Playing" or "Watching". */
export type StatusType = 'listening' | 'playing' | 'watching'
export const StatusTypes: StatusType[] = ['listening', 'playing', 'watching']

/** An Android app that played media, as the Music Controls app reported it. */
export interface MediaApp {
	/** The app's name, as it reports it. */
	name: string
	/** Shown in the player. */
	player: boolean
	/** Counts for the listening status. */
	status: boolean
	/** Name in the status instead of the app's own; empty keeps it. */
	label: string
}

/** Most apps remembered, so the list stays short. */
export const MaxApps = 30

export interface Settings {
	compact: boolean
	closed: boolean
	alwaysShow: boolean
	animatedWave: boolean
	/** Transparent card, buttons and progress. */
	transparent: boolean
	/** How see-through the transparent look is. */
	transparency: TransparencyLevel
	/** Frosted: blurred, whitish glass. Off: clear glass that only tints what is behind it. */
	frosted: boolean
	/** Show "Listening to <app>" on the Discord profile for music apps other than Spotify. */
	listeningStatus: boolean
	/** Every app that plays media counts, not only music apps. */
	anyMedia: boolean
	statusType: StatusType
	/** Name after "Listening to" for every app; empty uses the app's name. */
	statusName: string
	/** First and second status line; empty uses the song and the artist. Placeholders: {title} {artist} {album} {app}. */
	statusDetails: string
	statusState: string
	statusCover: boolean
	statusTime: boolean
	/** Apps seen or added, by package name. */
	apps: Record<string, MediaApp>
	expandedShuffle: boolean
	expandedPrevious: boolean
	expandedPlay: boolean
	expandedNext: boolean
	expandedRepeat: boolean
	expandedSearch: boolean
	compactShuffle: boolean
	compactPrevious: boolean
	compactPlay: boolean
	compactNext: boolean
	compactRepeat: boolean
	compactSearch: boolean
}

export const DefaultSettings: Settings = {
	compact: false,
	closed: false,
	alwaysShow: false,
	animatedWave: true,
	transparent: true,
	transparency: 'medium',
	frosted: false,
	listeningStatus: false,
	anyMedia: false,
	statusType: 'listening',
	statusName: '',
	statusDetails: '',
	statusState: '',
	statusCover: true,
	statusTime: true,
	apps: {},
	expandedShuffle: true,
	expandedPrevious: true,
	expandedPlay: true,
	expandedNext: true,
	expandedRepeat: true,
	expandedSearch: true,
	compactShuffle: false,
	compactPrevious: true,
	compactPlay: true,
	compactNext: true,
	compactRepeat: false,
	compactSearch: false,
}

export type ButtonId =
	| 'Shuffle'
	| 'Previous'
	| 'Play'
	| 'Next'
	| 'Repeat'
	| 'Search'

export const ButtonIds: ButtonId[] = [
	'Shuffle',
	'Previous',
	'Play',
	'Next',
	'Repeat',
	'Search',
]

export type PlayerMode = 'expanded' | 'compact'
export type DockMode = 'closed' | 'collapsed' | 'expanded'

export const dockModeOf = (settings: Settings): DockMode =>
	settings.closed ? 'closed' : settings.compact ? 'collapsed' : 'expanded'

let storage: JsonStorage<Settings> | undefined

export function setStorage(next: JsonStorage<Settings> | undefined) {
	storage = next
}

/** Keeps only known boolean keys, so a corrupted storage file cannot break the player. */
function normalize(raw: Record<string, unknown> | undefined): Settings {
	const settings = { ...DefaultSettings }
	if (!raw) return settings
	for (const key of Object.keys(DefaultSettings) as (keyof Settings)[]) {
		const value = raw[key]
		if (typeof settings[key] === 'boolean' && typeof value === 'boolean')
			(settings as Record<string, unknown>)[key] = value
	}
	// "Transparent" was called "Liquid glass" before 1.4.0: keep the choice users made.
	if (
		typeof raw.transparent !== 'boolean' &&
		typeof raw.liquidGlass === 'boolean'
	)
		settings.transparent = raw.liquidGlass
	if (TransparencyLevels.includes(raw.transparency as TransparencyLevel))
		settings.transparency = raw.transparency as TransparencyLevel
	if (StatusTypes.includes(raw.statusType as StatusType))
		settings.statusType = raw.statusType as StatusType
	for (const key of ['statusName', 'statusDetails', 'statusState'] as const)
		if (typeof raw[key] === 'string')
			settings[key] = (raw[key] as string).slice(0, 128)
	settings.apps = normalizeApps(raw.apps)
	// Migrate the beta flag that was replaced by `animatedWave`
	if (raw.waveShape === false && typeof raw.animatedWave !== 'boolean')
		settings.animatedWave = false
	return settings
}

function normalizeApps(raw: unknown): Record<string, MediaApp> {
	const apps: Record<string, MediaApp> = {}
	if (!raw || typeof raw !== 'object') return apps
	for (const [pkg, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!/^[\w.]{1,200}$/.test(pkg) || !value || typeof value !== 'object')
			continue
		const app = value as Partial<MediaApp>
		apps[pkg] = {
			name: typeof app.name === 'string' && app.name ? app.name : pkg,
			player: app.player !== false,
			status: app.status === true,
			label: typeof app.label === 'string' ? app.label.slice(0, 128) : '',
		}
		if (Object.keys(apps).length >= MaxApps) break
	}
	return apps
}

/** Changes one app's choices, adding it when it is new. */
export function setApp(pkg: string, patch: Partial<MediaApp>) {
	const apps = getSettings().apps
	const app = apps[pkg] ?? { name: pkg, player: true, status: false, label: '' }
	setSetting('apps', { ...apps, [pkg]: { ...app, ...patch } })
}

export function forgetApp(pkg: string) {
	const { [pkg]: _, ...apps } = getSettings().apps
	setSetting('apps', apps)
}

/** Current settings outside React. */
export const getSettings = (): Settings =>
	normalize(storage?.cache as Record<string, unknown> | undefined)

/** React hook: current settings, re-renders when they change. */
export function useSettings(): Settings {
	return normalize(storage?.use() as Record<string, unknown> | undefined)
}

export function setSetting<K extends keyof Settings>(
	key: K,
	value: Settings[K],
) {
	storage?.set({ [key]: value }).catch(() => {})
}

export function setDockMode(mode: DockMode) {
	storage
		?.set({ closed: mode === 'closed', compact: mode !== 'expanded' })
		.catch(() => {})
}

/** Discord's design API only exists after init, so styles are created on first use rather than at import. */
export function lazyStyles<T>(create: () => () => T) {
	let hook: (() => T) | undefined
	return () => (hook ??= create())()
}
