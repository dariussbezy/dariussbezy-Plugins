import { useSyncExternalStore } from 'react'
import { AppState, Linking } from 'react-native'
import {
	androidBridge,
	bridgeArt,
	bridgeState,
	command,
	isPlaying,
	press,
} from './native'
import { clearPresence, listeningApp, updatePresence } from './presence'
import { getSettings, MaxApps, setSetting } from './shared'
import {
	getState as getSpotify,
	refresh as refreshSpotify,
	control as spotifyControl,
	startSpotify,
	subscribe as subscribeSpotify,
} from './spotify'
import type { BridgeState } from './native'
import type { Playback as SpotifyPlayback } from './spotify'

export type Repeat = 'off' | 'track' | 'context'
export type ControlAction =
	| 'play'
	| 'pause'
	| 'next'
	| 'previous'
	| 'seek'
	| 'shuffle'
	| 'repeat'

/** Where the song comes from: Discord's Spotify connection, Music Bridge, or media keys only. */
export type Source = 'spotify' | 'bridge' | 'keys'

export interface Playback {
	/** Changes with the song, for resets keyed on it. */
	id: string
	title: string
	artist: string
	/** Album name, when the player gives one (shown under the artist in the listening status). */
	album: string | null
	artwork: string | null
	/** A web address for the cover, when there is one (SoundCloud), for the listening status. */
	artworkUrl: string | null
	duration: number
	position: number
	updatedAt: number
	playing: boolean
	shuffle: boolean
	repeat: Repeat
	canShuffle: boolean
	canRepeat: boolean
	/** Whether the app takes these commands; missing means yes. */
	canPrevious?: boolean
	canNext?: boolean
	canSeek?: boolean
	/** Name and package of the app that plays. */
	app: string | null
	packageName: string | null
	source: Source
}

interface MusicState {
	playback: Playback | null
	/** Short summary for the preview. */
	status: string
	spotifyStatus: string
	bridgeStatus: string
	spotifyConnected: boolean
	bridgeConnected: boolean
	/** A Spotify request is running. */
	busy: boolean
	/** The player was swiped away for this music session. */
	dismissed: boolean
}

const SPOTIFY_PACKAGE = 'com.spotify.music'
/** android.media.session.PlaybackState action bits. */
const ACTION_PREVIOUS = 16
const ACTION_NEXT = 32
const ACTION_SEEK = 256
const POLL_MS = 1000
/** In the background only the listening status needs the state, and it changes at most every 15 seconds. */
const BACKGROUND_POLL_MS = 15_000
/** The newest version of the Music Controls app; the app has no internet access, so it learns it from here. */
const APP_VERSION_URL =
	'https://raw.githubusercontent.com/dariussbezy/Music-Controls/main/app/version.json'
const IDLE_HIDE_MS = 5 * 60 * 1000
/** Keeps an optimistic change visible until the player reports it, or this long. */
const OPTIMISTIC_MS = 2500
const REPEATS: Record<string, Repeat> = {
	off: 'off',
	one: 'track',
	all: 'context',
}
const NEXT_REPEAT: Record<Repeat, Repeat> = {
	off: 'context',
	context: 'track',
	track: 'off',
}

const listeners = new Set<() => void>()
let state: MusicState = {
	playback: null,
	status: 'Looking for music…',
	spotifyStatus: 'Connecting to Discord’s Spotify session…',
	bridgeStatus: androidBridge
		? 'Looking for the Music Controls app…'
		: 'Android only',
	spotifyConnected: false,
	bridgeConnected: false,
	busy: false,
	dismissed: false,
}
/** Last song from the Music Controls app (Music Bridge), or media keys. */
let bridgePlayback: Playback | null = null
let pausedSince = 0
let art: { key: string; uri: string | null } = { key: '', uri: null }
let optimistic: {
	until: number
	playing?: boolean
	shuffle?: boolean
	repeat?: Repeat
} | null = null

function setState(patch: Partial<MusicState>) {
	if ('playback' in patch) {
		const next = patch.playback
		if (!next) {
			patch.dismissed = false
			pausedSince = 0
		} else if (next.playing) {
			// A new listening session after a long pause shows the player again.
			if (pausedSince && Date.now() - pausedSince >= IDLE_HIDE_MS)
				patch.dismissed = false
			pausedSince = 0
		} else if (!pausedSince) pausedSince = Date.now()
	}
	state = { ...state, ...patch }
	for (const listener of listeners) listener()
}

export const getState = () => state

export function subscribe(listener: () => void) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

export function useMusic() {
	return useSyncExternalStore(subscribe, getState)
}

export function dismissPlayer() {
	if (state.playback) setState({ dismissed: true })
}

export function restorePlayer() {
	setState({ dismissed: false })
}

/** Playback position now, extrapolated from the last known position. */
export function positionOf(p: Playback, now = Date.now()) {
	const elapsed = p.playing ? Math.max(0, now - p.updatedAt) : 0
	const value = p.position + elapsed
	return Math.max(0, p.duration ? Math.min(p.duration, value) : value)
}

export function formatTime(ms: number) {
	const total = Math.max(0, Math.floor(ms / 1000))
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function fromSpotify(p: SpotifyPlayback): Playback {
	return {
		id: `spotify:${p.id}`,
		title: p.title,
		artist: p.artist,
		album: null,
		artwork: p.artwork,
		artworkUrl: p.artwork,
		duration: p.duration,
		position: p.position,
		updatedAt: p.updatedAt,
		playing: p.playing,
		shuffle: p.shuffle,
		repeat: p.repeat,
		canShuffle: true,
		canRepeat: true,
		app: 'Spotify',
		packageName: SPOTIFY_PACKAGE,
		source: 'spotify',
	}
}

/**
 * Spotify through Discord wins while it plays (it also works on iOS and can search);
 * Music Bridge covers every other app, and Spotify too when Discord's connection is missing.
 */
function combine() {
	const spotify = getSpotify()
	const sp = spotify.playback?.deviceId ? spotify.playback : null
	const bridge = bridgePlayback
	const bridgeIsSpotify = bridge?.packageName === SPOTIFY_PACKAGE
	let playback: Playback | null = null
	if (sp && (sp.playing || !bridge?.playing || bridgeIsSpotify))
		playback = fromSpotify(sp)
	else playback = bridge ?? (sp ? fromSpotify(sp) : null)

	const statuses = [
		spotify.connected ? `Spotify: ${spotify.status}` : null,
		androidBridge ? state.bridgeStatus : null,
	].filter(Boolean)
	setState({
		playback,
		busy: playback?.source === 'spotify' && spotify.busy,
		spotifyConnected: spotify.connected,
		spotifyStatus: spotify.status,
		status: statuses.join('\n') || spotify.status,
	})
	const current = state.playback
	updatePresence(
		current,
		getSettings().listeningStatus,
		current ? positionOf(current) : 0,
	)
}

function bridgeStatusOf(bridge: BridgeState | null, playing: boolean) {
	if (!bridge)
		return playing
			? 'Playing. Install the Music Controls app to see the song.'
			: 'Install the Music Controls app for music apps other than Spotify.'
	if (!bridge.access)
		return 'The Music Controls app has no notification access.'
	return bridge.active
		? `Connected to ${bridge.app ?? 'your player'}`
		: 'Connected. Nothing is playing.'
}

/**
 * The cover for the current song. Keyed on the song and the cover version together, since the
 * version starts over when the app restarts. A missing cover is asked for again on the next poll.
 */
async function artworkOf(bridge: BridgeState) {
	const key = `${bridge.artKey}|${bridge.artVersion}`
	if (key === art.key && art.uri) return art.uri
	const data = await bridgeArt()
	art = { key, uri: data ?? bridge.artUrl ?? null }
	return art.uri
}

/** Adds an app that plays to the list in the settings, the first time it is seen. */
function rememberApp(bridge: BridgeState) {
	const pkg = bridge.package
	if (!pkg || pkg === SPOTIFY_PACKAGE || !/^[\w.]{1,200}$/.test(pkg)) return
	const { apps } = getSettings()
	if (apps[pkg] || Object.keys(apps).length >= MaxApps) return
	setSetting('apps', {
		...apps,
		[pkg]: {
			name: bridge.app || pkg,
			player: true,
			status: !!listeningApp(pkg, bridge.app),
			label: '',
		},
	})
}

async function pollBridge() {
	const bridge = await bridgeState()
	const playing = await isPlaying()
	let playback: Playback | null = null
	if (bridge?.access && bridge.active) rememberApp(bridge)
	// Apps switched off for the player in the settings are left out.
	const hidden =
		!!bridge?.package && getSettings().apps[bridge.package]?.player === false

	if (bridge?.access && bridge.active && !hidden) {
		const now = Date.now()
		const hold = optimistic && optimistic.until > now ? optimistic : null
		const reported = {
			playing: bridge.playing,
			shuffle: bridge.shuffle,
			repeat: REPEATS[bridge.repeat] ?? 'off',
		}
		// Drop the optimistic value once the player agrees with it.
		if (
			hold &&
			(hold.playing ?? reported.playing) === reported.playing &&
			(hold.shuffle ?? reported.shuffle) === reported.shuffle &&
			(hold.repeat ?? reported.repeat) === reported.repeat
		)
			optimistic = null
		// SoundCloud keeps shuffle and repeat to itself, so their buttons are hidden for it.
		const modes = listeningApp(bridge.package, bridge.app) !== 'SoundCloud'
		playback = {
			id: bridge.artKey ?? `${bridge.package}|${bridge.title}`,
			title: bridge.title || 'Unknown song',
			artist: bridge.artist || bridge.app || '',
			album: bridge.album || null,
			artwork: await artworkOf(bridge),
			artworkUrl: bridge.artUrl?.startsWith('https://') ? bridge.artUrl : null,
			duration: bridge.duration,
			position: bridge.position,
			updatedAt: now,
			playing: hold?.playing ?? reported.playing,
			shuffle: hold?.shuffle ?? reported.shuffle,
			repeat: hold?.repeat ?? reported.repeat,
			canShuffle: modes && bridge.canShuffle,
			canRepeat: modes && bridge.canRepeat,
			// Android's PlaybackState actions. Some apps report none at all, then everything is offered.
			canPrevious: !bridge.actions || (bridge.actions & ACTION_PREVIOUS) !== 0,
			canNext: !bridge.actions || (bridge.actions & ACTION_NEXT) !== 0,
			canSeek: !bridge.actions || (bridge.actions & ACTION_SEEK) !== 0,
			app: bridge.app ?? null,
			packageName: bridge.package ?? null,
			source: 'bridge',
		}
	} else if (!bridge && playing && !hidden) {
		// No Music Controls app: something plays, so offer media keys without song details.
		playback = {
			id: 'media-keys',
			title: 'Music playing',
			artist: 'Install the Music Controls app to see the song',
			album: null,
			artwork: null,
			artworkUrl: null,
			duration: 0,
			position: 0,
			updatedAt: Date.now(),
			playing: true,
			shuffle: false,
			repeat: 'off',
			canShuffle: false,
			canRepeat: false,
			canSeek: false,
			app: null,
			packageName: null,
			source: 'keys',
		}
	}

	bridgePlayback = playback
	state = {
		...state,
		bridgeConnected: !!bridge?.access,
		bridgeStatus: bridgeStatusOf(bridge, playing),
	}
	combine()
}

export function refresh() {
	void refreshSpotify()
	if (!androidBridge) return Promise.resolve()
	void command('request')
	return pollBridge()
}

export async function control(action: ControlAction, seekMs?: number) {
	const playback = state.playback
	if (!playback) return
	if (playback.source === 'spotify') return spotifyControl(action, seekMs)

	if (playback.source === 'keys') {
		if (action === 'play' || action === 'pause') await press('playPause')
		else if (action === 'next' || action === 'previous') await press(action)
		return
	}

	const until = Date.now() + OPTIMISTIC_MS
	const show = (patch: Partial<Playback>) => {
		bridgePlayback = { ...playback, ...patch }
		combine()
	}
	switch (action) {
		case 'play':
		case 'pause':
			optimistic = { ...optimistic, until, playing: action === 'play' }
			show({ playing: action === 'play' })
			await command(action)
			break
		case 'shuffle':
			optimistic = { ...optimistic, until, shuffle: !playback.shuffle }
			show({ shuffle: !playback.shuffle })
			await command('shuffle')
			break
		case 'repeat': {
			const repeat = NEXT_REPEAT[playback.repeat]
			optimistic = { ...optimistic, until, repeat }
			show({ repeat })
			await command('repeat')
			break
		}
		case 'seek':
			show({ position: seekMs ?? 0, updatedAt: Date.now() })
			await command('seek', seekMs ?? 0)
			break
		default:
			await command(action)
	}
	setTimeout(() => void pollBridge(), 300)
}

/** Opens the song in Spotify, or the app that plays. */
export function openPlayer(playback: Playback) {
	const url =
		playback.source === 'spotify'
			? `https://open.spotify.com/track/${encodeURIComponent(playback.id.replace(/^spotify:/, ''))}`
			: playback.packageName
				? `intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${playback.packageName};end`
				: null
	if (url) Linking.openURL(url).catch(() => {})
}

/** Passes the newest app version to the Music Controls app, which then offers the update itself. */
async function tellAppLatestVersion() {
	try {
		const response = await fetch(APP_VERSION_URL)
		const { versionCode } = (await response.json()) as { versionCode?: unknown }
		if (typeof versionCode === 'number') await command('latest', versionCode)
	} catch {
		// Offline or GitHub unreachable: the next start tries again.
	}
}

/** Starts Spotify and, on Android, polls the Music Controls app while Discord is in the foreground. */
export function startMusic(): () => void {
	const stops = [startSpotify(), subscribeSpotify(combine)]
	if (androidBridge) {
		let timer: ReturnType<typeof setInterval> | null = null
		const halt = () => {
			if (timer) clearInterval(timer)
			timer = null
		}
		const run = (interval: number) => {
			halt()
			void command('request')
			void pollBridge()
			timer = setInterval(() => void pollBridge(), interval)
		}
		// In the background polling slows down, and only runs to keep the listening status current.
		const follow = (next: string) => {
			if (next === 'active') run(POLL_MS)
			else if (getSettings().listeningStatus) run(BACKGROUND_POLL_MS)
			else halt()
		}
		follow(AppState.currentState)
		const sub = AppState.addEventListener('change', follow)
		void tellAppLatestVersion()
		stops.push(() => {
			halt()
			sub.remove()
		})
	}
	return () => {
		for (const stop of stops) stop()
		bridgePlayback = null
		clearPresence()
	}
}
