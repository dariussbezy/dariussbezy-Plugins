export interface Bitmap {
	width: number
	height: number
	/** RGBA, 4 bytes per pixel, not premultiplied. */
	data: Uint8Array
}

export interface Stroke {
	/** `#rrggbb` */
	color: string
	opacity: number
	/** Thickness as a fraction of the image width, so it scales with the output size. */
	width: number
	/** x0, y0, x1, y1, ... as fractions of the image width and height. */
	points: number[]
}

/** Shrinks by averaging the source pixels each output pixel covers, one axis at a time. */
export function resize(image: Bitmap, width: number, height: number): Bitmap {
	if (width === image.width && height === image.height) return image
	const horizontal = shrinkAxis(
		image.data,
		image.width,
		image.height,
		width,
		true,
	)
	const data = shrinkAxis(horizontal, width, image.height, height, false)
	return { width, height, data }
}

function shrinkAxis(
	src: Uint8Array,
	w: number,
	h: number,
	size: number,
	horizontal: boolean,
): Uint8Array {
	const from = horizontal ? w : h
	const lines = horizontal ? h : w
	const out = new Uint8Array((horizontal ? size * h : w * size) * 4)
	const ratio = from / size
	// For each output pixel along the axis: the source pixels it covers and how much of each.
	const starts = new Int32Array(size)
	const counts = new Int32Array(size)
	const weights: number[] = []
	const offsets = new Int32Array(size)
	for (let i = 0; i < size; i++) {
		const start = i * ratio
		const end = Math.min(from, start + ratio)
		const first = Math.floor(start)
		const last = Math.min(from - 1, Math.ceil(end) - 1)
		starts[i] = first
		counts[i] = last - first + 1
		offsets[i] = weights.length
		for (let s = first; s <= last; s++)
			weights.push(
				(Math.min(end, s + 1) - Math.max(start, s)) / Math.max(ratio, 1e-6),
			)
	}
	const step = horizontal ? 4 : w * 4
	for (let line = 0; line < lines; line++) {
		const base = horizontal ? line * w * 4 : line * 4
		for (let i = 0; i < size; i++) {
			let r = 0
			let g = 0
			let b = 0
			let a = 0
			let p = base + starts[i] * step
			const offset = offsets[i]
			for (let k = 0; k < counts[i]; k++, p += step) {
				// Weighting the color by alpha keeps transparent pixels from darkening the edges.
				const weight = weights[offset + k]
				const alpha = src[p + 3] * weight
				r += src[p] * alpha
				g += src[p + 1] * alpha
				b += src[p + 2] * alpha
				a += alpha
			}
			const o = horizontal ? (line * size + i) * 4 : (i * w + line) * 4
			if (a > 0) {
				out[o] = r / a + 0.5
				out[o + 1] = g / a + 0.5
				out[o + 2] = b / a + 0.5
			}
			out[o + 3] = a + 0.5
		}
	}
	return out
}

export interface Overlay extends Bitmap {
	x: number
	y: number
}

const hex = (color: string) => {
	const value = Number.parseInt(color.slice(1), 16)
	return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/**
 * Draws the strokes, in order, on a transparent layer covering only the area they touch.
 * Each stroke is anti-aliased and keeps one opacity even where it crosses itself, like a marker.
 */
export function drawStrokes(
	strokes: readonly Stroke[],
	width: number,
	height: number,
): Overlay | null {
	let minX = width
	let minY = height
	let maxX = 0
	let maxY = 0
	for (const stroke of strokes) {
		const r = (stroke.width * width) / 2 + 1
		for (let i = 0; i < stroke.points.length; i += 2) {
			const x = stroke.points[i] * width
			const y = stroke.points[i + 1] * height
			minX = Math.min(minX, x - r)
			minY = Math.min(minY, y - r)
			maxX = Math.max(maxX, x + r)
			maxY = Math.max(maxY, y + r)
		}
	}
	const x0 = Math.max(0, Math.floor(minX))
	const y0 = Math.max(0, Math.floor(minY))
	const x1 = Math.min(width, Math.ceil(maxX))
	const y1 = Math.min(height, Math.ceil(maxY))
	if (x1 <= x0 || y1 <= y0) return null
	const ow = x1 - x0
	const oh = y1 - y0
	const data = new Uint8Array(ow * oh * 4)
	const mask = new Uint8Array(ow * oh)

	for (const stroke of strokes) {
		const radius = Math.max(0.5, (stroke.width * width) / 2)
		const [cr, cg, cb] = hex(stroke.color)
		const points = stroke.points
		let sx0 = ow
		let sy0 = oh
		let sx1 = 0
		let sy1 = 0
		const segments = Math.max(1, points.length / 2 - 1)
		for (let s = 0; s < segments; s++) {
			const ax = points[s * 2] * width - x0
			const ay = points[s * 2 + 1] * height - y0
			const bx = (points[s * 2 + 2] ?? points[s * 2]) * width - x0
			const by = (points[s * 2 + 3] ?? points[s * 2 + 1]) * height - y0
			const left = Math.max(0, Math.floor(Math.min(ax, bx) - radius - 1))
			const top = Math.max(0, Math.floor(Math.min(ay, by) - radius - 1))
			const right = Math.min(ow, Math.ceil(Math.max(ax, bx) + radius + 1))
			const bottom = Math.min(oh, Math.ceil(Math.max(ay, by) + radius + 1))
			sx0 = Math.min(sx0, left)
			sy0 = Math.min(sy0, top)
			sx1 = Math.max(sx1, right)
			sy1 = Math.max(sy1, bottom)
			const dx = bx - ax
			const dy = by - ay
			const length = dx * dx + dy * dy
			for (let y = top; y < bottom; y++) {
				const py = y + 0.5 - ay
				for (let x = left; x < right; x++) {
					const px = x + 0.5 - ax
					const t =
						length > 0
							? Math.max(0, Math.min(1, (px * dx + py * dy) / length))
							: 0
					const ex = px - t * dx
					const ey = py - t * dy
					const coverage = radius + 0.5 - Math.sqrt(ex * ex + ey * ey)
					if (coverage <= 0) continue
					const value = coverage >= 1 ? 255 : (coverage * 255) | 0
					const m = y * ow + x
					if (value > mask[m]) mask[m] = value
				}
			}
		}
		for (let y = sy0; y < sy1; y++)
			for (let x = sx0; x < sx1; x++) {
				const m = y * ow + x
				if (!mask[m]) continue
				const a = (stroke.opacity * mask[m]) / 255
				mask[m] = 0
				const o = m * 4
				const da = data[o + 3] / 255
				const outA = a + da * (1 - a)
				const keep = (da * (1 - a)) / outA
				data[o] = cr * (a / outA) + data[o] * keep + 0.5
				data[o + 1] = cg * (a / outA) + data[o + 1] * keep + 0.5
				data[o + 2] = cb * (a / outA) + data[o + 2] * keep + 0.5
				data[o + 3] = outA * 255 + 0.5
			}
	}
	return { x: x0, y: y0, width: ow, height: oh, data }
}

/** Lays the overlay over the image, in place. */
export function composite(image: Bitmap, overlay: Overlay | null): Bitmap {
	if (!overlay) return image
	const { data } = image
	for (let y = 0; y < overlay.height; y++)
		for (let x = 0; x < overlay.width; x++) {
			const s = (y * overlay.width + x) * 4
			const a = overlay.data[s + 3] / 255
			if (!a) continue
			const o = ((overlay.y + y) * image.width + overlay.x + x) * 4
			const da = data[o + 3] / 255
			const outA = a + da * (1 - a)
			const keep = (da * (1 - a)) / outA
			data[o] = overlay.data[s] * (a / outA) + data[o] * keep + 0.5
			data[o + 1] = overlay.data[s + 1] * (a / outA) + data[o + 1] * keep + 0.5
			data[o + 2] = overlay.data[s + 2] * (a / outA) + data[o + 2] * keep + 0.5
			data[o + 3] = outA * 255 + 0.5
		}
	return image
}

export interface Area {
	x1: number
	y1: number
	x2: number
	y2: number
}

/**
 * Replaces every cell of a grid (`cells` across the width, square) that the areas touch with the
 * cell's average color, in place. Areas are fractions of the picture.
 */
export function pixelate(image: Bitmap, areas: readonly Area[], cells: number) {
	if (!areas.length) return image
	const { width, height, data } = image
	const size = Math.max(2, Math.round(width / cells))
	const columns = Math.ceil(width / size)
	const rows = Math.ceil(height / size)
	const marked = new Uint8Array(columns * rows)
	for (const area of areas) {
		const c1 = Math.max(0, Math.floor((area.x1 * width) / size))
		const c2 = Math.min(columns - 1, Math.floor((area.x2 * width) / size))
		const r1 = Math.max(0, Math.floor((area.y1 * height) / size))
		const r2 = Math.min(rows - 1, Math.floor((area.y2 * height) / size))
		for (let r = r1; r <= r2; r++)
			for (let c = c1; c <= c2; c++) marked[r * columns + c] = 1
	}
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < columns; c++) {
			if (!marked[r * columns + c]) continue
			const x1 = c * size
			const y1 = r * size
			const x2 = Math.min(width, x1 + size)
			const y2 = Math.min(height, y1 + size)
			let red = 0
			let green = 0
			let blue = 0
			let alpha = 0
			let count = 0
			for (let y = y1; y < y2; y++)
				for (let x = x1; x < x2; x++) {
					const o = (y * width + x) * 4
					red += data[o]
					green += data[o + 1]
					blue += data[o + 2]
					alpha += data[o + 3]
					count++
				}
			for (let y = y1; y < y2; y++)
				for (let x = x1; x < x2; x++) {
					const o = (y * width + x) * 4
					data[o] = red / count
					data[o + 1] = green / count
					data[o + 2] = blue / count
					data[o + 3] = alpha / count
				}
		}
	return image
}

/** The pixel rectangle an area (fractions) covers, at least 1 px. */
export function cropBox(width: number, height: number, area: Area) {
	const x = Math.max(0, Math.min(width - 1, Math.round(area.x1 * width)))
	const y = Math.max(0, Math.min(height - 1, Math.round(area.y1 * height)))
	return {
		x,
		y,
		width: Math.max(
			1,
			Math.min(width - x, Math.round((area.x2 - area.x1) * width)),
		),
		height: Math.max(
			1,
			Math.min(height - y, Math.round((area.y2 - area.y1) * height)),
		),
	}
}

export function crop(image: Bitmap, area: Area | null): Bitmap {
	if (!area) return image
	const box = cropBox(image.width, image.height, area)
	if (box.width === image.width && box.height === image.height) return image
	const data = new Uint8Array(box.width * box.height * 4)
	for (let y = 0; y < box.height; y++)
		data.set(
			image.data.subarray(
				((box.y + y) * image.width + box.x) * 4,
				((box.y + y) * image.width + box.x + box.width) * 4,
			),
			y * box.width * 4,
		)
	return { width: box.width, height: box.height, data }
}
