import { unzlibSync, zlibSync } from 'fflate'
import type { Bitmap } from '../raster'

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

export const isPng = (bytes: Uint8Array) =>
	SIGNATURE.every((value, i) => bytes[i] === value)

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

function paeth(a: number, b: number, c: number) {
	const p = a + b - c
	const pa = Math.abs(p - a)
	const pb = Math.abs(p - b)
	const pc = Math.abs(p - c)
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** Decodes a non interlaced PNG of any color type and bit depth to RGBA. */
export function decodePng(bytes: Uint8Array): Bitmap {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	let width = 0
	let height = 0
	let depth = 8
	let type = 6
	let interlaced = false
	let palette: Uint8Array | null = null
	let alpha: Uint8Array | null = null
	const parts: Uint8Array[] = []
	let p = 8
	while (p + 8 <= bytes.length) {
		const length = view.getUint32(p)
		const name = String.fromCharCode(
			bytes[p + 4],
			bytes[p + 5],
			bytes[p + 6],
			bytes[p + 7],
		)
		const data = bytes.subarray(p + 8, p + 8 + length)
		if (name === 'IHDR') {
			width = view.getUint32(p + 8)
			height = view.getUint32(p + 12)
			depth = data[8]
			type = data[9]
			interlaced = data[12] === 1
		} else if (name === 'PLTE') palette = data
		else if (name === 'tRNS') alpha = data
		else if (name === 'IDAT') parts.push(data)
		else if (name === 'IEND') break
		p += 12 + length
	}
	if (interlaced) throw new Error('Interlaced PNG images cannot be edited.')
	const channels = CHANNELS[type]
	if (!width || !height || !channels) throw new Error('This PNG is damaged.')

	let size = 0
	for (const part of parts) size += part.length
	const packed = new Uint8Array(size)
	size = 0
	for (const part of parts) {
		packed.set(part, size)
		size += part.length
	}
	const raw = unzlibSync(packed)

	const bitsPerPixel = channels * depth
	const bpp = Math.max(1, bitsPerPixel >> 3)
	const stride = Math.ceil((width * bitsPerPixel) / 8)
	const rows = new Uint8Array(stride * height)
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)]
		const src = y * (stride + 1) + 1
		const row = y * stride
		const up = row - stride
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? rows[row + x - bpp] : 0
			const b = y > 0 ? rows[up + x] : 0
			const c = x >= bpp && y > 0 ? rows[up + x - bpp] : 0
			const value = raw[src + x]
			rows[row + x] =
				filter === 1
					? value + a
					: filter === 2
						? value + b
						: filter === 3
							? value + ((a + b) >> 1)
							: filter === 4
								? value + paeth(a, b, c)
								: value
		}
	}

	const out = new Uint8Array(width * height * 4)
	const max = (1 << depth) - 1
	// Reads sample i of a row as 0..255, for every bit depth (16 bit keeps the high byte).
	const sample = (row: number, i: number) => {
		if (depth === 8) return rows[row + i]
		if (depth === 16) return rows[row + i * 2]
		const bit = i * depth
		const value = (rows[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & max
		return type === 3 ? value : Math.round((value * 255) / max)
	}
	// Raw value of a sample, for matching the tRNS key color.
	const key = (row: number, i: number) =>
		depth === 16
			? (rows[row + i * 2] << 8) | rows[row + i * 2 + 1]
			: depth === 8
				? rows[row + i]
				: (rows[row + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) &
					max
	const keyAt = (i: number) =>
		alpha && alpha.length >= i * 2 + 2
			? (alpha[i * 2] << 8) | alpha[i * 2 + 1]
			: -1

	for (let y = 0; y < height; y++) {
		const row = y * stride
		for (let x = 0; x < width; x++) {
			const o = (y * width + x) * 4
			if (type === 6) {
				out[o] = sample(row, x * 4)
				out[o + 1] = sample(row, x * 4 + 1)
				out[o + 2] = sample(row, x * 4 + 2)
				out[o + 3] = sample(row, x * 4 + 3)
			} else if (type === 2) {
				out[o] = sample(row, x * 3)
				out[o + 1] = sample(row, x * 3 + 1)
				out[o + 2] = sample(row, x * 3 + 2)
				out[o + 3] =
					alpha &&
					key(row, x * 3) === keyAt(0) &&
					key(row, x * 3 + 1) === keyAt(1) &&
					key(row, x * 3 + 2) === keyAt(2)
						? 0
						: 255
			} else if (type === 3) {
				const index = sample(row, x)
				out[o] = palette?.[index * 3] ?? 0
				out[o + 1] = palette?.[index * 3 + 1] ?? 0
				out[o + 2] = palette?.[index * 3 + 2] ?? 0
				out[o + 3] = alpha && index < alpha.length ? alpha[index] : 255
			} else if (type === 4) {
				const gray = sample(row, x * 2)
				out[o] = out[o + 1] = out[o + 2] = gray
				out[o + 3] = sample(row, x * 2 + 1)
			} else {
				const gray = sample(row, x)
				out[o] = out[o + 1] = out[o + 2] = gray
				out[o + 3] = alpha && key(row, x) === keyAt(0) ? 0 : 255
			}
		}
	}
	return { width, height, data: out }
}

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
	let c = n
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	CRC_TABLE[n] = c >>> 0
}

function chunk(name: string, data: Uint8Array) {
	const out = new Uint8Array(data.length + 12)
	const view = new DataView(out.buffer)
	view.setUint32(0, data.length)
	for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i)
	out.set(data, 8)
	let crc = 0xffffffff
	for (let i = 4; i < data.length + 8; i++)
		crc = CRC_TABLE[(crc ^ out[i]) & 255] ^ (crc >>> 8)
	view.setUint32(data.length + 8, (crc ^ 0xffffffff) >>> 0)
	return out
}

/** Encodes RGBA as a PNG, dropping the alpha channel when every pixel is opaque. */
export function encodePng({ width, height, data }: Bitmap): Uint8Array {
	let opaque = true
	for (let i = 3; i < data.length; i += 4)
		if (data[i] !== 255) {
			opaque = false
			break
		}
	const channels = opaque ? 3 : 4
	const stride = width * channels
	const raw = new Uint8Array((stride + 1) * height)
	for (let y = 0; y < height; y++) {
		const row = y * (stride + 1)
		raw[row] = 1 // Sub filter: each byte minus the same byte of the pixel to its left.
		for (let x = 0; x < width; x++) {
			const s = (y * width + x) * 4
			const d = row + 1 + x * channels
			for (let c = 0; c < channels; c++)
				raw[d + c] = data[s + c] - (x > 0 ? data[s + c - 4] : 0)
		}
	}
	const header = new Uint8Array(13)
	const view = new DataView(header.buffer)
	view.setUint32(0, width)
	view.setUint32(4, height)
	header[8] = 8
	header[9] = opaque ? 2 : 6
	const parts = [
		Uint8Array.from(SIGNATURE),
		chunk('IHDR', header),
		chunk('IDAT', zlibSync(raw, { level: 6 })),
		chunk('IEND', new Uint8Array(0)),
	]
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
	let o = 0
	for (const part of parts) {
		out.set(part, o)
		o += part.length
	}
	return out
}
