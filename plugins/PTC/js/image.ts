import { zlibSync } from 'fflate'
import type { Pixels } from './png'

const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	return c >>> 0
})

function crc32(bytes: Uint8Array) {
	let c = 0xffffffff
	for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array) {
	const out = new Uint8Array(12 + data.length)
	const view = new DataView(out.buffer)
	view.setUint32(0, data.length)
	for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
	out.set(data, 8)
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
	return out
}

const ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64(bytes: Uint8Array) {
	let out = ''
	for (let i = 0; i < bytes.length; i += 3) {
		const a = bytes[i]
		const b = bytes[i + 1]
		const c = bytes[i + 2]
		out += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]
		out +=
			b === undefined
				? '=='
				: ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)] +
					(c === undefined ? '=' : ALPHABET[c & 63])
	}
	return out
}

/** The picture as a PNG data address, the form an AI model with vision accepts. */
export function pngDataUrl({ width, height, data }: Pixels) {
	const rowBytes = width * 3
	const raw = new Uint8Array((rowBytes + 1) * height)
	for (let y = 0; y < height; y++) {
		raw[y * (rowBytes + 1)] = 0
		for (let x = 0; x < width; x++) {
			const from = (y * width + x) * 4
			const to = y * (rowBytes + 1) + 1 + x * 3
			raw[to] = data[from]
			raw[to + 1] = data[from + 1]
			raw[to + 2] = data[from + 2]
		}
	}
	const header = new Uint8Array(13)
	const view = new DataView(header.buffer)
	view.setUint32(0, width)
	view.setUint32(4, height)
	header[8] = 8
	header[9] = 2
	const parts = [
		new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', header),
		chunk('IDAT', zlibSync(raw, { level: 6 })),
		chunk('IEND', new Uint8Array(0)),
	]
	const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
	let at = 0
	for (const part of parts) {
		png.set(part, at)
		at += part.length
	}
	return `data:image/png;base64,${base64(png)}`
}
