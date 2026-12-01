import { GLYPHS } from './font-data'
import type { Stroke } from './raster'

export type ShapeKind = 'arrow' | 'rect' | 'ellipse' | 'line'

/** Everything placed on the picture. Coordinates are fractions of the picture's width and height. */
export type Mark =
	| { type: 'stroke'; stroke: Stroke }
	| {
			type: 'shape'
			shape: ShapeKind
			color: string
			/** Line thickness as a fraction of the picture width. */
			width: number
			x1: number
			y1: number
			x2: number
			y2: number
	  }
	| {
			type: 'text'
			text: string
			color: string
			/** Line height as a fraction of the picture width. */
			size: number
			/** Center of the text. */
			x: number
			y: number
	  }
	| { type: 'pixelate'; x1: number; y1: number; x2: number; y2: number }

export interface Rect {
	x1: number
	y1: number
	x2: number
	y2: number
}

export const normalize = (r: Rect): Rect => ({
	x1: Math.min(r.x1, r.x2),
	y1: Math.min(r.y1, r.y2),
	x2: Math.max(r.x1, r.x2),
	y2: Math.max(r.y1, r.y2),
})

/** Pixelation cells across the picture width. */
export const PIXEL_CELLS = 40

// --- Text, drawn with the single line Hershey font so the preview and the saved picture match.

interface Glyph {
	advance: number
	strokes: number[][]
}

let glyphs: Glyph[] | null = null
function glyphFor(code: number): Glyph | undefined {
	if (!glyphs)
		glyphs = GLYPHS.split('\n').map(line => {
			const [advance, body] = line.split(';')
			return {
				advance: Number(advance),
				strokes: body
					.split('|')
					.map(stroke => stroke.split(/[ ,]/).map(Number)),
			}
		})
	return glyphs[code - 33]
}

const SPACE = 16
const LINE = 32
/** Glyph units above the cap height (accents) that the line keeps room for. */
const TOP = 3

// Romanian letters: the base letter plus a mark, in glyph units relative to the letter's center.
const ACCENTS: Record<string, [string, 'breve' | 'hat' | 'comma']> = {
	ă: ['a', 'breve'],
	Ă: ['A', 'breve'],
	â: ['a', 'hat'],
	Â: ['A', 'hat'],
	î: ['i', 'hat'],
	Î: ['I', 'hat'],
	ș: ['s', 'comma'],
	ş: ['s', 'comma'],
	Ș: ['S', 'comma'],
	Ş: ['S', 'comma'],
	ț: ['t', 'comma'],
	ţ: ['t', 'comma'],
	Ț: ['T', 'comma'],
	Ţ: ['T', 'comma'],
}

function accentStrokes(
	kind: 'breve' | 'hat' | 'comma',
	center: number,
	upper: boolean,
): number[][] {
	const top = upper ? -3 : 3
	if (kind === 'hat')
		return [[center - 3, top + 3, center, top, center + 3, top + 3]]
	if (kind === 'breve')
		return [
			[
				center - 3,
				top,
				center - 2,
				top + 2,
				center,
				top + 3,
				center + 2,
				top + 2,
				center + 3,
				top,
			],
		]
	return [[center, 24, center, 26, center - 1, 28]]
}

/** The strokes of one line of text, in glyph units from its left edge, and its width. */
function layoutLine(line: string) {
	const strokes: number[][] = []
	let x = 0
	for (const char of line) {
		if (char === ' ') {
			x += SPACE
			continue
		}
		const accent = ACCENTS[char]
		const base = accent ? accent[0] : char
		const glyph = glyphFor(base.charCodeAt(0)) ?? glyphFor(63)
		if (!glyph) continue
		for (const stroke of glyph.strokes)
			strokes.push(stroke.map((value, i) => (i % 2 === 0 ? value + x : value)))
		if (accent)
			for (const stroke of accentStrokes(
				accent[1],
				glyph.advance / 2,
				base !== base.toLowerCase(),
			))
				strokes.push(
					stroke.map((value, i) => (i % 2 === 0 ? value + x : value)),
				)
		x += glyph.advance
	}
	return { strokes, width: x }
}

type TextMark = Extract<Mark, { type: 'text' }>

/** Text thickness follows its size, so big text is bold enough to read. */
const textWeight = (size: number) => size * 0.075

/** The text's strokes and bounds, in picture fractions. `aspect` is width / height. */
export function layoutText(mark: TextMark, aspect: number) {
	const lines = mark.text.split('\n').map(layoutLine)
	const scale = mark.size / LINE
	const widest = Math.max(1, ...lines.map(line => line.width))
	const width = widest * scale
	const height = lines.length * LINE * scale
	// Work in width units (x: 0..1, y: 0..1/aspect), then turn y back into a fraction of the height.
	const left = mark.x - width / 2
	const top = mark.y / aspect - height / 2
	const strokes: number[][] = []
	lines.forEach((line, row) => {
		const offset = (widest - line.width) / 2
		for (const stroke of line.strokes)
			strokes.push(
				stroke.map((value, i) =>
					i % 2 === 0
						? left + (value + offset) * scale
						: (top + (row * LINE + value + TOP) * scale) * aspect,
				),
			)
	})
	return {
		strokes,
		bounds: {
			x1: left,
			y1: top * aspect,
			x2: left + width,
			y2: (top + height) * aspect,
		},
	}
}

// --- Every mark as strokes, cached per mark and picture shape.

const cache = new WeakMap<Mark, { aspect: number; strokes: Stroke[] }>()

export function strokesOf(mark: Mark, aspect: number): Stroke[] {
	if (mark.type === 'stroke') return [mark.stroke]
	if (mark.type === 'pixelate') return []
	const hit = cache.get(mark)
	if (hit && hit.aspect === aspect) return hit.strokes
	let strokes: Stroke[]
	if (mark.type === 'text') {
		const width = textWeight(mark.size)
		strokes = layoutText(mark, aspect).strokes.map(points => ({
			color: mark.color,
			opacity: 1,
			width,
			points,
		}))
	} else strokes = shapeStrokes(mark, aspect)
	cache.set(mark, { aspect, strokes })
	return strokes
}

function shapeStrokes(
	mark: Extract<Mark, { type: 'shape' }>,
	aspect: number,
): Stroke[] {
	const stroke = (points: number[]): Stroke => ({
		color: mark.color,
		opacity: 1,
		width: mark.width,
		points,
	})
	const { x1, y1, x2, y2 } = mark
	if (mark.shape === 'line') return [stroke([x1, y1, x2, y2])]
	if (mark.shape === 'rect')
		return [stroke([x1, y1, x2, y1, x2, y2, x1, y2, x1, y1])]
	if (mark.shape === 'ellipse') {
		const cx = (x1 + x2) / 2
		const cy = (y1 + y2) / 2
		const rx = Math.abs(x2 - x1) / 2
		const ry = Math.abs(y2 - y1) / 2
		const points: number[] = []
		for (let i = 0; i <= 64; i++) {
			const angle = (i / 64) * Math.PI * 2
			points.push(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry)
		}
		return [stroke(points)]
	}
	// Arrow: the line and a head at its end, sized in width units so it keeps its shape.
	const dx = x2 - x1
	const dy = (y2 - y1) / aspect
	const length = Math.hypot(dx, dy)
	if (!length) return [stroke([x1, y1, x2, y2])]
	const head = Math.min(length * 0.45, Math.max(mark.width * 4, 0.035))
	const angle = Math.atan2(dy, dx)
	const wing = (side: number) => [
		x2 - Math.cos(angle + side * 0.5) * head,
		y2 - Math.sin(angle + side * 0.5) * head * aspect,
	]
	return [stroke([x1, y1, x2, y2]), stroke([...wing(1), x2, y2, ...wing(-1)])]
}

// --- Hit tests, in picture fractions, with the distance measured in width units.

const segmentDistance = (
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
) => {
	const dx = bx - ax
	const dy = by - ay
	const length = dx * dx + dy * dy
	const t = length
		? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length))
		: 0
	return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

export function textBounds(mark: TextMark, aspect: number): Rect {
	return layoutText(mark, aspect).bounds
}

/** Whether the point (picture fractions) is within `reach` width units of the mark. */
export function touches(
	mark: Mark,
	x: number,
	y: number,
	reach: number,
	aspect: number,
): boolean {
	if (mark.type === 'pixelate' || mark.type === 'text') {
		const r = mark.type === 'text' ? textBounds(mark, aspect) : normalize(mark)
		return (
			x >= r.x1 - reach &&
			x <= r.x2 + reach &&
			y >= r.y1 - reach * aspect &&
			y <= r.y2 + reach * aspect
		)
	}
	const py = y / aspect
	for (const stroke of strokesOf(mark, aspect)) {
		const p = stroke.points
		const near = reach + stroke.width / 2
		if (p.length === 2) {
			if (Math.hypot(x - p[0], py - p[1] / aspect) <= near) return true
			continue
		}
		for (let i = 0; i + 3 < p.length; i += 2)
			if (
				segmentDistance(
					x,
					py,
					p[i],
					p[i + 1] / aspect,
					p[i + 2],
					p[i + 3] / aspect,
				) <= near
			)
				return true
	}
	return false
}
