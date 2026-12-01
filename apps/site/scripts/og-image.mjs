// Draws the site's preview image (the moon on the night sky) as a PNG, with no image library:
// Discord and other apps show it next to links, and they do not accept SVG.

import { deflateSync } from 'node:zlib'

const CRC = new Uint32Array(256).map((_, n) => {
	let c = n
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	return c >>> 0
})
function crc32(bytes) {
	let c = 0xffffffff
	for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
	const out = Buffer.alloc(12 + data.length)
	out.writeUInt32BE(data.length, 0)
	out.write(type, 4, 'ascii')
	data.copy(out, 8)
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
	return out
}

const mix = (a, b, t) => a + (b - a) * t
const NIGHT = [12, 21, 48]
const GLOW = [70, 92, 190]
const MOON_LIGHT = [223, 231, 255]
const MOON_DEEP = [127, 156, 255]

/** A square PNG of `size` pixels. */
export function ogImage(size = 512) {
	const rows = Buffer.alloc((size * 4 + 1) * size)
	const stars = [
		[0.18, 0.2, 0.006],
		[0.82, 0.16, 0.008],
		[0.12, 0.74, 0.005],
		[0.88, 0.8, 0.006],
		[0.7, 0.9, 0.004],
		[0.3, 0.88, 0.005],
		[0.76, 0.3, 0.012],
	]
	const S = 4 // samples per side, for smooth edges
	for (let y = 0; y < size; y++) {
		rows[y * (size * 4 + 1)] = 0
		for (let x = 0; x < size; x++) {
			let r = 0
			let g = 0
			let b = 0
			for (let sy = 0; sy < S; sy++)
				for (let sx = 0; sx < S; sx++) {
					const u = (x + (sx + 0.5) / S) / size
					const v = (y + (sy + 0.5) / S) / size
					// Sky: navy with a soft glow behind the moon.
					const glow = Math.max(0, 1 - Math.hypot(u - 0.55, v - 0.45) / 0.55) ** 2
					let c = NIGHT.map((n, i) => mix(n, GLOW[i], glow * 0.55))
					for (const [sx2, sy2, sr] of stars) if (Math.hypot(u - sx2, v - sy2) < sr) c = MOON_LIGHT
					// The crescent: inside the big circle, outside the one that bites it.
					const inMoon = Math.hypot(u - 0.48, v - 0.53) < 0.27 && Math.hypot(u - 0.62, v - 0.41) > 0.22
					if (inMoon) {
						const t = Math.min(1, Math.max(0, (u + v - 0.55) / 0.75))
						c = MOON_LIGHT.map((m, i) => mix(m, MOON_DEEP[i], t))
					}
					r += c[0]
					g += c[1]
					b += c[2]
				}
			const at = y * (size * 4 + 1) + 1 + x * 4
			rows[at] = Math.round(r / (S * S))
			rows[at + 1] = Math.round(g / (S * S))
			rows[at + 2] = Math.round(b / (S * S))
			rows[at + 3] = 255
		}
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(size, 0)
	header.writeUInt32BE(size, 4)
	header[8] = 8 // bit depth
	header[9] = 6 // RGBA
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(rows, { level: 9 })),
		chunk('IEND', Buffer.alloc(0)),
	])
}
