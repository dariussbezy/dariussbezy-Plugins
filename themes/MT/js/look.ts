import {
	callNativeMethod,
	callNativeMethodSync,
} from '@valenced/modules/native'
import {
	existsSync,
	getConstants,
	readFileSync,
	writeFileSync,
} from '@valenced/modules/native/fs'

/**
 * The look options. The wallpaper is given to Valenced when the theme registers, before plugin
 * storage is ready, so the options live in a small file read at startup; changes need a restart.
 */
/**
 * Wallpaper colors. Blue is the original wallpaper, bundled with the theme; the others are
 * downloaded when picked. The palette turns to the same color: `hue` and `saturation` are measured
 * from each wallpaper, so the accents and panels match it.
 */
export const Colors = [
	{ id: 'blue', name: 'Blue', hue: 219, saturation: 1 },
	{ id: 'indigo', name: 'Indigo', hue: 247, saturation: 0.83 },
	{ id: 'purple', name: 'Purple', hue: 270, saturation: 0.85 },
	{ id: 'lavender', name: 'Lavender', hue: 258, saturation: 0.61 },
	{ id: 'pink', name: 'Pink', hue: 323, saturation: 0.86 },
	{ id: 'red', name: 'Red', hue: 360, saturation: 0.85 },
	{ id: 'coral', name: 'Coral', hue: 357, saturation: 0.71 },
	{ id: 'orange', name: 'Orange', hue: 21, saturation: 0.98 },
	{ id: 'gold', name: 'Gold', hue: 40, saturation: 0.97 },
	{ id: 'lime', name: 'Lime', hue: 94, saturation: 0.93 },
	{ id: 'green', name: 'Green', hue: 133, saturation: 0.86 },
	{ id: 'mint', name: 'Mint', hue: 168, saturation: 0.83 },
	{ id: 'cyan', name: 'Cyan', hue: 177, saturation: 0.93 },
	{ id: 'silver', name: 'Silver', hue: 219, saturation: 0.15 },
] as const

export type ColorId = (typeof Colors)[number]['id']

const WallpaperBase =
	'https://raw.githubusercontent.com/dariussbezy/dariussbezy-Plugins/main/themes/MT/wallpapers'

/** The bundled wallpaper for blue, a download for the other colors. */
export const wallpaperPath = (color: ColorId) =>
	color === 'blue' ? 'assets/wallpaper.png' : `${WallpaperBase}/${color}.png`

export type Look = {
	color: ColorId
	wallpaper: boolean
	/** Wallpaper blur radius, like desktop's panel blur. */
	blur: number
	/** How opaque the surfaces over the wallpaper are (desktop: 0.6). */
	dimming: number
	/** Wallpaper brightness. */
	brightness: number
	/** Channel names one step lighter, so they stay readable over the wallpaper. */
	brightChannels: boolean
}

export const DefaultLook: Look = {
	color: 'blue',
	wallpaper: true,
	blur: 8,
	dimming: 0.6,
	brightness: 1,
	brightChannels: true,
}

export const Limits = {
	blur: { min: 0, max: 20, step: 2 },
	dimming: { min: 0.3, max: 0.95, step: 0.05 },
	brightness: { min: 0.2, max: 1, step: 0.1 },
} as const

const clamp = (
	value: unknown,
	{ min, max }: { min: number; max: number },
	fallback: number,
) =>
	typeof value === 'number' && Number.isFinite(value)
		? Math.min(max, Math.max(min, value))
		: fallback

function file() {
	const { data } = getConstants()
	return `${data.replace(/\/$/, '')}/dariuss-midnight-look.json`
}

export function readLook(): Look {
	try {
		const path = file()
		if (!existsSync(path)) return { ...DefaultLook }
		const saved = JSON.parse(readFileSync(path)) as Partial<Look>
		return {
			color: Colors.some(c => c.id === saved.color)
				? (saved.color as ColorId)
				: DefaultLook.color,
			wallpaper: saved.wallpaper !== false,
			blur: clamp(saved.blur, Limits.blur, DefaultLook.blur),
			dimming: clamp(saved.dimming, Limits.dimming, DefaultLook.dimming),
			brightness: clamp(
				saved.brightness,
				Limits.brightness,
				DefaultLook.brightness,
			),
			brightChannels: saved.brightChannels !== false,
		}
	} catch {
		return { ...DefaultLook }
	}
}

export function writeLook(look: Look) {
	writeFileSync(file(), JSON.stringify(look))
}

/** Dark-theme channel colors, one step lighter (desktop text-3 for names, text-4 when muted). */
const BrightChannels: Record<string, string> = {
	CHANNELS_DEFAULT: '#91A6CA',
	CHANNEL_ICON: '#91A6CA',
	REDESIGN_CHANNEL_NAME_TEXT: '#91A6CA',
	MESSAGES_ITEM_CHANNEL_TEXT_DEFAULT: '#91A6CA',
	REDESIGN_CHANNEL_NAME_MUTED_TEXT: '#566C9F',
	// Read channels and other quiet text: halfway between desktop text-4 and text-3.
	TEXT_MUTED: '#748AB5',
}

/** Blue palette colors (accents, panels, bluish text) turned to the chosen color; status colors stay. */
function recolor(hex: string, hue: number, saturation: number) {
	const value = Number.parseInt(hex.slice(1, 7), 16)
	const r = (value >> 16) / 255
	const g = ((value >> 8) & 255) / 255
	const b = (value & 255) / 255
	const max = Math.max(r, g, b)
	const min = Math.min(r, g, b)
	const l = (max + min) / 2
	const d = max - min
	if (d < 0.02) return hex
	const s = d / (1 - Math.abs(2 * l - 1))
	let h =
		max === r
			? ((g - b) / d) % 6
			: max === g
				? (b - r) / d + 2
				: (r - g) / d + 4
	h = (h * 60 + 360) % 360
	if (h < 180 || h > 275) return hex
	// 209 is the hue of the blue accent, so the accent lands exactly on the wallpaper's color.
	const nh = (h - 209 + hue + 360) % 360
	const ns = Math.min(1, s * saturation)
	const c = (1 - Math.abs(2 * l - 1)) * ns
	const x = c * (1 - Math.abs(((nh / 60) % 2) - 1))
	const m = l - c / 2
	const [rr, gg, bb] =
		nh < 60
			? [c, x, 0]
			: nh < 120
				? [x, c, 0]
				: nh < 180
					? [0, c, x]
					: nh < 240
						? [0, x, c]
						: nh < 300
							? [x, 0, c]
							: [c, 0, x]
	const part = (v: number) =>
		Math.round((v + m) * 255)
			.toString(16)
			.padStart(2, '0')
			.toUpperCase()
	return `#${part(rr)}${part(gg)}${part(bb)}${hex.slice(7)}`
}

const recolorAll = (
	colors: Record<string, string>,
	hue: number,
	saturation: number,
) =>
	Object.fromEntries(
		Object.entries(colors).map(([key, hex]) => [
			key,
			recolor(hex, hue, saturation),
		]),
	)

export function applyLook<
	P extends {
		semantic: Record<string, Record<string, string>>
		raw?: Record<string, string>
	},
>(palette: P, look: Look): P {
	const { hue, saturation } = Colors.find(c => c.id === look.color) ?? Colors[0]
	const tint = look.color !== 'blue'
	const semantic: Record<string, Record<string, string>> = {}
	for (const [base, colors] of Object.entries(palette.semantic)) {
		const merged =
			base !== 'light' && look.brightChannels
				? { ...colors, ...BrightChannels }
				: colors
		semantic[base] = tint ? recolorAll(merged, hue, saturation) : merged
	}
	const raw =
		tint && palette.raw ? recolorAll(palette.raw, hue, saturation) : palette.raw
	return { ...palette, semantic, ...(raw ? { raw } : {}) }
}

/**
 * Valenced keeps the colors a theme had when it was picked, so a new palette or a changed option
 * would only show after picking Midnight again. This rewrites the saved colors while Midnight is
 * the selected theme; Discord shows them after its next restart.
 */
export async function refreshColors(
	id: string,
	palette: { semantic: Record<string, Record<string, string>> },
) {
	try {
		const state = JSON.parse(
			(
				callNativeMethodSync as unknown as (
					name: string,
					args: unknown[],
				) => string
			)('valenced.themes.getState', []),
		)
		const colors = state?.colors
		if (colors?.plugin !== id) return
		const values = applyLook(palette, readLook())
		if (JSON.stringify(colors.values) === JSON.stringify(values)) return
		await (
			callNativeMethod as unknown as (
				name: string,
				args: unknown[],
			) => Promise<unknown>
		)('valenced.themes.setColors', [JSON.stringify({ ...colors, values })])
	} catch {
		// The colors stay as they were picked.
	}
}
