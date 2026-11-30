import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { analyze, fromInt, parseHex, toHex, toInt } from './color'
import { decodeGif } from './gif'
import { decodePng } from './png'
import type { Analysis } from './color'
import type { Pixels } from './png'

interface CurrentUser {
	id: string
	banner?: string | null
	bannerColor?: string | null
	accentColor?: number | null
}

interface Profile {
	banner?: string | null
	themeColors?: number[] | null
}

interface RestApi {
	getAPIBaseURL(): string
	patch(request: { url: string; body: unknown }): Promise<unknown>
	get?(request: { url: string }): Promise<unknown>
}

const STILL_SIZE = 480
const GIF_SIZE = 320
/** Frames sent to the AI as pictures. */
const PICTURES = 3

/** The user's banner hash, if they have one, and the colors their profile has now. */
export function readProfile() {
	const user = (
		Stores.UserStore as unknown as { getCurrentUser(): CurrentUser | undefined }
	)?.getCurrentUser()
	if (!user) return null
	const profile = (
		Stores.UserProfileStore as unknown as {
			getUserProfile(id: string): Profile | undefined
		}
	)?.getUserProfile?.(user.id)
	const banner = profile?.banner ?? user.banner ?? null
	const colors = profile?.themeColors
	return {
		id: user.id,
		banner,
		animated: typeof banner === 'string' && banner.startsWith('a_'),
		/** Discord's plain banner color, used when there is no banner image. */
		bannerColor:
			user.bannerColor ??
			(typeof user.accentColor === 'number'
				? toHex(fromInt(user.accentColor))
				: null),
		current:
			Array.isArray(colors) && colors.length >= 2
				? ([toHex(fromInt(colors[0])), toHex(fromInt(colors[1]))] as const)
				: null,
	}
}

/**
 * Reads the banner's colors. The .png address of an animated banner is its first frame, so
 * animated and still banners are read the same way.
 */
export async function readBanner(): Promise<{
	analysis: Analysis
	source: string
	/** The banner as pictures (several frames for an animated one) for an AI that can see. */
	images: Pixels[]
	/** What was downloaded and in which format, for the user to read. */
	details: string
}> {
	const profile = readProfile()
	if (!profile) throw new Error('Could not find your account in Discord.')
	const notes: string[] = []
	const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`
	if (profile.banner) {
		const base = `https://cdn.discordapp.com/banners/${profile.id}/${profile.banner}`
		if (profile.animated) {
			// Every part of the animation counts: sample frames across the whole GIF.
			try {
				const response = await fetch(`${base}.gif?size=${GIF_SIZE}`)
				const type = response.headers?.get?.('content-type') ?? 'unknown type'
				if (!response.ok) {
					notes.push(`GIF request answered ${response.status}`)
				} else {
					const bytes = new Uint8Array(await response.arrayBuffer())
					notes.push(
						`GIF from cdn.discordapp.com (${type}, ${kb(bytes.length)})`,
					)
					const { frames, total } = decodeGif(bytes)
					const analysis = analyze(frames, total)
					notes.push(
						`${frames[0].width}x${frames[0].height}, ${total} frames, ${frames.length} read`,
					)
					if (!analysis.empty)
						return {
							details: notes.join('; '),
							analysis,
							images: Array.from(
								{ length: Math.min(PICTURES, frames.length) },
								(_, i) =>
									frames[
										Math.floor(
											(i * frames.length) / Math.min(PICTURES, frames.length),
										)
									],
							),
							source: `your animated banner (${frames.length} frames sampled of ${total})`,
						}
				}
			} catch (error) {
				notes.push(
					`GIF could not be read (${error instanceof Error ? error.message : String(error)}), using the still PNG`,
				)
			}
		}
		const response = await fetch(`${base}.png?size=${STILL_SIZE}`)
		if (!response.ok)
			throw new Error(
				`Discord did not send the banner (error ${response.status}).`,
			)
		const raw = new Uint8Array(await response.arrayBuffer())
		const image = decodePng(raw)
		notes.push(
			`PNG from cdn.discordapp.com (${kb(raw.length)}, ${image.width}x${image.height}, ${profile.animated ? 'first frame only' : 'still'})`,
		)
		const analysis = analyze([image])
		if (!analysis.empty)
			return {
				details: notes.join('; '),
				analysis,
				images: [image],
				source: profile.animated
					? 'your animated banner (first frame only: the animation could not be read)'
					: 'your banner',
			}
	}
	const flat = profile.bannerColor ? parseHex(profile.bannerColor) : null
	if (!flat)
		throw new Error(
			'You have no banner and no banner color. Set one in your profile first, or type the colors by hand.',
		)
	const hex = toHex(flat)
	return {
		analysis: {
			edge: hex,
			average: hex,
			palette: [{ hex, percent: 100 }],
			edgeClusters: [{ hex, percent: 100 }],
			zones: [hex, hex, hex],
			vertical: [hex, hex, hex, hex, hex],
			frames: [],
			grids: [],
			frameCount: 1,
			empty: false,
		},
		images: [],
		details: 'No banner image: only your banner color was used',
		source: 'your banner color (you have no banner image)',
	}
}

/** Saves the two colors to the user's own profile with Discord's own request client. */
export async function applyColors(primary: string, secondary: string) {
	const first = parseHex(primary)
	const second = parseHex(secondary)
	if (!first || !second)
		throw new Error('Both colors must be valid hex colors.')
	const [api] = lookupModule(
		withProps<RestApi>('getAPIBaseURL', 'patch'),
	) as unknown as [RestApi | undefined]
	if (!api) throw new Error("Could not find Discord's request client.")
	try {
		const wanted = [toInt(first), toInt(second)]
		const reply = (await api.patch({
			url: '/users/@me/profile',
			body: { theme_colors: wanted },
		})) as { body?: { theme_colors?: number[] | null } } | undefined
		const kept = reply?.body?.theme_colors
		// Check what Discord says it stored, so a silent no-op is not reported as saved.
		if (
			reply?.body &&
			(!Array.isArray(kept) || kept[0] !== wanted[0] || kept[1] !== wanted[1])
		)
			throw new Error('NOT_KEPT')
		// Ask the server what it really holds now.
		try {
			const me = (
				Stores.UserStore as unknown as {
					getCurrentUser(): { id: string } | undefined
				}
			)?.getCurrentUser()
			const check = me
				? ((await api.get?.({ url: `/users/${me.id}/profile` })) as
						| { body?: { user_profile?: { theme_colors?: number[] | null } } }
						| undefined)
				: undefined
			const held = check?.body?.user_profile?.theme_colors
			if (
				check?.body?.user_profile &&
				(!Array.isArray(held) || held[0] !== wanted[0] || held[1] !== wanted[1])
			)
				throw new Error('NOT_KEPT')
		} catch (error) {
			if (error instanceof Error && error.message === 'NOT_KEPT') throw error
			// The check itself failed: the save reply above already agreed.
		}
		refreshProfile(wanted)
		return [toHex(first), toHex(second)] as const
	} catch (error) {
		if (error instanceof Error && error.message === 'NOT_KEPT')
			throw new Error(
				'Discord answered but did not keep these colors. Profile colors need Nitro.',
			)
		const failure = error as { status?: number; body?: { message?: string } }
		if (failure.status === 429)
			throw new Error(
				'Discord is limiting profile changes. Wait a minute and try again.',
			)
		if (failure.status === 403 || failure.status === 400)
			throw new Error(
				`Discord did not accept the colors${failure.body?.message ? `: ${failure.body.message}` : ''}. Profile colors need Nitro.`,
			)
		throw new Error(
			`Could not save the colors${failure.status ? ` (error ${failure.status})` : ''}.`,
		)
	}
}

/** Asks Discord to load the user's profile again, so the new colors show without a restart. */
function refreshProfile(colors: number[]) {
	try {
		// Put the colors into the profile Discord holds in memory right away, then let every screen redraw.
		const store = Stores.UserProfileStore as unknown as {
			getUserProfile(id: string): { themeColors?: number[] } | undefined
			emitChange?(): void
		}
		const mine = (
			Stores.UserStore as unknown as {
				getCurrentUser(): { id: string } | undefined
			}
		)?.getCurrentUser()
		const held = mine ? store.getUserProfile(mine.id) : undefined
		if (held) {
			try {
				held.themeColors = colors
				store.emitChange?.()
			} catch {
				// A read-only profile: the fetch below replaces it instead.
			}
		}
	} catch {
		// Nothing more to do.
	}
	try {
		const user = (
			Stores.UserStore as unknown as {
				getCurrentUser(): { id: string } | undefined
			}
		)?.getCurrentUser()
		if (!user) return
		const [actions] = lookupModule(
			withProps<{
				fetchProfile(id: string, options?: Record<string, unknown>): unknown
			}>('fetchProfile'),
		) as unknown as [
			| { fetchProfile(id: string, options?: Record<string, unknown>): unknown }
			| undefined,
		]
		void actions?.fetchProfile(user.id, {
			withMutualGuilds: false,
			forceRefresh: true,
		})
	} catch {
		// The colors are saved anyway: a restart shows them.
	}
}
