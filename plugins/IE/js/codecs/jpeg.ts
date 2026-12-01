import jpeg from 'jpeg-js'
import type { Bitmap } from '../raster'

export const isJpeg = (bytes: Uint8Array) =>
	bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

/** The EXIF orientation (1 to 8) of a JPEG, 1 when it has none. */
export function jpegOrientation(b: Uint8Array): number {
	let p = 2
	while (p + 10 < b.length && b[p] === 0xff) {
		const marker = b[p + 1]
		if (marker === 0xda || marker === 0xd9) break
		const length = (b[p + 2] << 8) | b[p + 3]
		const exif =
			marker === 0xe1 &&
			b[p + 4] === 0x45 &&
			b[p + 5] === 0x78 &&
			b[p + 6] === 0x69 &&
			b[p + 7] === 0x66
		if (exif) {
			const t = p + 10
			const little = b[t] === 0x49
			const u16 = (o: number) =>
				little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]
			const u32 = (o: number) =>
				little
					? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
					: ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
			const ifd = t + u32(t + 4)
			if (ifd + 2 > b.length) return 1
			const count = u16(ifd)
			for (let i = 0; i < count; i++) {
				const entry = ifd + 2 + i * 12
				if (entry + 12 > b.length) return 1
				if (u16(entry) === 0x0112) {
					const value = u16(entry + 8)
					return value >= 1 && value <= 8 ? value : 1
				}
			}
			return 1
		}
		p += 2 + length
	}
	return 1
}

/** Turns the pixels the way the EXIF orientation says, as photo viewers show them. */
export function orient(image: Bitmap, orientation: number): Bitmap {
	if (orientation <= 1) return image
	const { width: w, height: h } = image
	const swap = orientation >= 5
	const width = swap ? h : w
	const height = swap ? w : h
	const src = new Uint32Array(
		image.data.buffer,
		image.data.byteOffset,
		image.data.byteLength >> 2,
	)
	const out = new Uint8Array(width * height * 4)
	const dst = new Uint32Array(out.buffer)
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let sx = x
			let sy = y
			if (orientation === 2) sx = w - 1 - x
			else if (orientation === 3) {
				sx = w - 1 - x
				sy = h - 1 - y
			} else if (orientation === 4) sy = h - 1 - y
			else if (orientation === 5) {
				sx = y
				sy = x
			} else if (orientation === 6) {
				sx = y
				sy = h - 1 - x
			} else if (orientation === 7) {
				sx = w - 1 - y
				sy = h - 1 - x
			} else if (orientation === 8) {
				sx = w - 1 - y
				sy = x
			}
			dst[y * width + x] = src[sy * w + sx]
		}
	return { width, height, data: out }
}

export function decodeJpeg(bytes: Uint8Array): Bitmap {
	const image = jpeg.decode(bytes, {
		useTArray: true,
		formatAsRGBA: true,
		maxMemoryUsageInMB: 1024,
	})
	const decoded = {
		width: image.width,
		height: image.height,
		data: image.data as Uint8Array,
	}
	return orient(decoded, jpegOrientation(bytes))
}

export function encodeJpeg(image: Bitmap, quality = 92): Uint8Array {
	const global = globalThis as { Buffer?: unknown }
	// jpeg-js returns `Buffer.from(bytes)` when bundled; Hermes has no Buffer, so lend it a minimal one.
	const lent = global.Buffer === undefined
	if (lent)
		global.Buffer = { from: (bytes: number[]) => Uint8Array.from(bytes) }
	try {
		return new Uint8Array(jpeg.encode(image, quality).data)
	} finally {
		if (lent) global.Buffer = undefined
	}
}
