import { unzlibSync } from 'fflate'

export interface Pixels {
	width: number
	height: number
	/** RGBA, 4 bytes per pixel. */
	data: Uint8Array
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

const u32 = (bytes: Uint8Array, at: number) =>
	((bytes[at] << 24) |
		(bytes[at + 1] << 16) |
		(bytes[at + 2] << 8) |
		bytes[at + 3]) >>>
	0

function paeth(a: number, b: number, c: number) {
	const p = a + b - c
	const pa = Math.abs(p - a)
	const pb = Math.abs(p - b)
	const pc = Math.abs(p - c)
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** Reads a PNG of 8-bit samples that is not interlaced, which is what Discord's image server sends. */
export function decodePng(bytes: Uint8Array): Pixels {
	if (SIGNATURE.some((value, index) => bytes[index] !== value))
		throw new Error('The banner is not a PNG image')
	let width = 0
	let height = 0
	let depth = 0
	let colorType = 0
	let interlace = 0
	let palette: Uint8Array | undefined
	let alpha: Uint8Array | undefined
	const parts: Uint8Array[] = []
	let at = 8
	while (at + 8 <= bytes.length) {
		const length = u32(bytes, at)
		const type = String.fromCharCode(
			bytes[at + 4],
			bytes[at + 5],
			bytes[at + 6],
			bytes[at + 7],
		)
		const body = bytes.subarray(at + 8, at + 8 + length)
		if (type === 'IHDR') {
			width = u32(body, 0)
			height = u32(body, 4)
			depth = body[8]
			colorType = body[9]
			interlace = body[12]
		} else if (type === 'PLTE') palette = body
		else if (type === 'tRNS') alpha = body
		else if (type === 'IDAT') parts.push(body)
		else if (type === 'IEND') break
		at += 12 + length
	}
	const channels = CHANNELS[colorType]
	if (!width || !height || !channels || depth !== 8 || interlace !== 0)
		throw new Error('This kind of PNG cannot be read')
	if (colorType === 3 && !palette) throw new Error('The PNG has no palette')

	const joined = new Uint8Array(
		parts.reduce((sum, part) => sum + part.length, 0),
	)
	let offset = 0
	for (const part of parts) {
		joined.set(part, offset)
		offset += part.length
	}
	const raw = unzlibSync(joined)
	const stride = width * channels
	const rows = new Uint8Array(stride * height)
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)]
		const source = y * (stride + 1) + 1
		const out = y * stride
		for (let x = 0; x < stride; x++) {
			const left = x >= channels ? rows[out + x - channels] : 0
			const up = y > 0 ? rows[out - stride + x] : 0
			const upLeft =
				y > 0 && x >= channels ? rows[out - stride + x - channels] : 0
			const value = raw[source + x]
			rows[out + x] =
				filter === 0
					? value
					: filter === 1
						? value + left
						: filter === 2
							? value + up
							: filter === 3
								? value + ((left + up) >> 1)
								: value + paeth(left, up, upLeft)
		}
	}

	const data = new Uint8Array(width * height * 4)
	for (let index = 0; index < width * height; index++) {
		const from = index * channels
		const to = index * 4
		if (colorType === 6) {
			data.set(rows.subarray(from, from + 4), to)
		} else if (colorType === 2) {
			data[to] = rows[from]
			data[to + 1] = rows[from + 1]
			data[to + 2] = rows[from + 2]
			data[to + 3] = 255
		} else if (colorType === 0 || colorType === 4) {
			data[to] = data[to + 1] = data[to + 2] = rows[from]
			data[to + 3] = colorType === 4 ? rows[from + 1] : 255
		} else {
			const entry = rows[from]
			data[to] = palette?.[entry * 3] ?? 0
			data[to + 1] = palette?.[entry * 3 + 1] ?? 0
			data[to + 2] = palette?.[entry * 3 + 2] ?? 0
			data[to + 3] = alpha?.[entry] ?? 255
		}
	}
	return { width, height, data }
}
