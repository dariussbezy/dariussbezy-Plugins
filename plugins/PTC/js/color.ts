import type { Pixels } from './png'

export type Rgb = [number, number, number]

export interface Swatch {
	hex: string
	/** Share of the banner's pixels, in percent. */
	percent: number
}

export interface Analysis {
	/** The color the profile body has to continue: the banner's bottom edge. */
	edge: string
	average: string
	/** Main colors of the banner, strongest first. */
	palette: Swatch[]
	/** The most common colors of the bottom edge, with their share of it. */
	edgeClusters: Swatch[]
	/** Bottom-edge color in the left, middle and right third of the banner. */
	zones: string[]
	/** Average color of five horizontal bands, top to bottom. */
	vertical: string[]
	/** Bottom-edge color of each sampled frame of an animated banner (empty for a still one). */
	frames: string[]
	/** How many frames the banner has in all (1 for a still banner). */
	frameCount: number
	/**
	 * A coarse picture of the lower part of the banner, as hex colors: for each sampled frame,
	 * 4 rows by 8 columns, top row first. This is what lets the AI see the banner, not only totals.
	 */
	grids: string[][]
	/** True when the banner has no usable pixels. */
	empty: boolean
}

const hex2 = (value: number) =>
	Math.max(0, Math.min(255, Math.round(value)))
		.toString(16)
		.padStart(2, '0')

export const toHex = ([r, g, b]: Rgb) => `#${hex2(r)}${hex2(g)}${hex2(b)}`

/** Reads #rgb or #rrggbb, with or without the #. */
export function parseHex(text: string): Rgb | null {
	const clean = text.trim().replace(/^#/, '')
	const full =
		clean.length === 3
			? clean
					.split('')
					.map(char => char + char)
					.join('')
			: clean
	if (!/^[0-9a-fA-F]{6}$/.test(full)) return null
	const value = Number.parseInt(full, 16)
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** The color as the integer Discord stores in a profile. */
export const toInt = ([r, g, b]: Rgb) =>
	(Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)

export const fromInt = (value: number): Rgb => [
	(value >> 16) & 255,
	(value >> 8) & 255,
	value & 255,
]

export function toHsl([r, g, b]: Rgb): [number, number, number] {
	const red = r / 255
	const green = g / 255
	const blue = b / 255
	const max = Math.max(red, green, blue)
	const min = Math.min(red, green, blue)
	const light = (max + min) / 2
	const delta = max - min
	if (delta === 0) return [0, 0, light]
	const sat = delta / (1 - Math.abs(2 * light - 1))
	const hue =
		max === red
			? ((green - blue) / delta) % 6
			: max === green
				? (blue - red) / delta + 2
				: (red - green) / delta + 4
	return [(hue * 60 + 360) % 360, sat, light]
}

export function fromHsl([hue, sat, light]: [number, number, number]): Rgb {
	const chroma = (1 - Math.abs(2 * light - 1)) * sat
	const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
	const m = light - chroma / 2
	const [r, g, b] =
		hue < 60
			? [chroma, x, 0]
			: hue < 120
				? [x, chroma, 0]
				: hue < 180
					? [0, chroma, x]
					: hue < 240
						? [0, x, chroma]
						: hue < 300
							? [x, 0, chroma]
							: [chroma, 0, x]
	return [(r + m) * 255, (g + m) * 255, (b + m) * 255]
}

/** How far apart two colors look, from 0 (same) to about 441. */
export const distance = (a: Rgb, b: Rgb) =>
	Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

interface Bin {
	r: number
	g: number
	b: number
	n: number
}

/** Counts colors in buckets, so close shades are treated as one color. */
class Bins {
	readonly map = new Map<number, Bin>()
	n = 0
	private r = 0
	private g = 0
	private b = 0
	private readonly bits: number
	constructor(bits: number) {
		this.bits = bits
	}
	add(r: number, g: number, b: number) {
		this.n++
		this.r += r
		this.g += g
		this.b += b
		const shift = 8 - this.bits
		const key =
			((r >> shift) << (2 * this.bits)) |
			((g >> shift) << this.bits) |
			(b >> shift)
		const bin = this.map.get(key) ?? { r: 0, g: 0, b: 0, n: 0 }
		bin.r += r
		bin.g += g
		bin.b += b
		bin.n++
		this.map.set(key, bin)
	}
	mean(): Rgb {
		return this.n === 0
			? [0, 0, 0]
			: [this.r / this.n, this.g / this.n, this.b / this.n]
	}
	/** The most common color if it clearly leads, otherwise the plain average. */
	dominant(minShare: number): Rgb {
		let best: Bin | null = null
		for (const bin of this.map.values()) if (!best || bin.n > best.n) best = bin
		return best && best.n / this.n >= minShare
			? [best.r / best.n, best.g / best.n, best.b / best.n]
			: this.mean()
	}
}

/**
 * Reads the banner's bottom edge and main colors from every image given: one for a still
 * banner, several frames spread over the animation for an animated one.
 */
export function analyze(images: Pixels[], total = images.length): Analysis {
	const all = new Bins(4)
	const edge = new Bins(3)
	const zones = [new Bins(3), new Bins(3), new Bins(3)]
	const bands = [0, 1, 2, 3, 4].map(() => new Bins(4))
	const frames: string[] = []
	const grids: string[][] = []
	const gridFrames = new Set(
		[0, 1, 2, 3].map(i => Math.floor((i * images.length) / 4)),
	)
	for (const [frameIndex, { width, height, data }] of images.entries()) {
		const cells = gridFrames.has(frameIndex)
			? Array.from({ length: 32 }, () => new Bins(4))
			: null
		const edgeRows = Math.max(2, Math.round(height * 0.06))
		const frameEdge = new Bins(3)
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const at = (y * width + x) * 4
				if (data[at + 3] < 128) continue
				const r = data[at]
				const g = data[at + 1]
				const b = data[at + 2]
				all.add(r, g, b)
				// The lower 45% of the banner, in 4 rows by 8 columns.
				if (cells && y >= height * 0.55) {
					const row = Math.min(
						3,
						Math.floor(((y - height * 0.55) * 4) / (height * 0.45)),
					)
					cells[row * 8 + Math.min(7, Math.floor((x * 8) / width))].add(r, g, b)
				}
				bands[Math.min(4, Math.floor((y * 5) / height))].add(r, g, b)
				if (y >= height - edgeRows) {
					edge.add(r, g, b)
					frameEdge.add(r, g, b)
					zones[Math.min(2, Math.floor((x * 3) / width))].add(r, g, b)
				}
			}
		}
		if (cells) grids.push(cells.map(cell => toHex(cell.mean())))
		if (images.length > 1 && frameEdge.n > 0)
			frames.push(toHex(frameEdge.dominant(0.4)))
	}
	if (all.n === 0 || edge.n === 0)
		return {
			edge: '#000000',
			average: '#000000',
			palette: [],
			edgeClusters: [],
			zones: [],
			vertical: [],
			frames: [],
			grids: [],
			frameCount: total,
			empty: true,
		}
	const palette = [...all.map.values()]
		.sort((a, b) => b.n - a.n)
		.slice(0, 6)
		.map(bin => ({
			hex: toHex([bin.r / bin.n, bin.g / bin.n, bin.b / bin.n]),
			percent: Math.round((bin.n / all.n) * 100),
		}))
	return {
		edge: toHex(edge.dominant(0.4)),
		average: toHex(all.mean()),
		palette,
		edgeClusters: [...edge.map.values()]
			.sort((a, b) => b.n - a.n)
			.slice(0, 3)
			.map(bin => ({
				hex: toHex([bin.r / bin.n, bin.g / bin.n, bin.b / bin.n]),
				percent: Math.round((bin.n / edge.n) * 100),
			})),
		zones: zones.map(zone => toHex(zone.dominant(0.4))),
		vertical: bands.map(band => toHex(band.mean())),
		frames,
		grids,
		frameCount: total,
		empty: false,
	}
}

/** Text on a profile is white, so the colors must stay dark enough to read it. */
const MAX_LIGHTNESS = 0.5

/** Pulls a color's lightness down to what white text can sit on, keeping its hue. */
export function readable(color: Rgb): Rgb {
	const [hue, sat, light] = toHsl(color)
	return light <= MAX_LIGHTNESS ? color : fromHsl([hue, sat, MAX_LIGHTNESS])
}

/**
 * Picks the two colors without AI. The primary continues the banner's bottom edge, so the
 * banner flows into the profile; the secondary is a deeper version of it that leans toward
 * the banner's strongest other hue, if there is one.
 */
export function suggest(analysis: Analysis): {
	primary: string
	secondary: string
} {
	const primary = anchorOf(analysis)
	const [hue, sat, light] = toHsl(primary)
	let targetHue = hue
	// Another clearly colored, clearly different hue in the banner tints the bottom color.
	for (const swatch of analysis.palette) {
		const color = parseHex(swatch.hex)
		if (!color || swatch.percent < 10) continue
		const [otherHue, otherSat, otherLight] = toHsl(color)
		const gap = ((otherHue - hue + 540) % 360) - 180
		if (
			otherSat > 0.35 &&
			otherLight > 0.12 &&
			Math.abs(gap) > 30 &&
			sat > 0.12
		) {
			targetHue = hue + gap * 0.35
			break
		}
	}
	const secondary = fromHsl([
		(targetHue + 360) % 360,
		Math.min(1, sat * 0.95),
		Math.max(0.02, light * 0.45),
	])
	return { primary: toHex(primary), secondary: toHex(secondary) }
}

/**
 * The color the profile body should start from. It follows the banner's bottom edge as closely
 * as it can: the most common color there when one clearly leads (a dark frame around a bright
 * picture must continue as the dark frame, not as the muddy average), otherwise the edge average.
 */
export function anchorOf(analysis: Analysis): Rgb {
	const mean = parseHex(analysis.edge) ?? [0, 0, 0]
	const lead = analysis.edgeClusters[0]
	const led = lead && lead.percent >= 30 ? parseHex(lead.hex) : null
	return readable(led ?? mean)
}
