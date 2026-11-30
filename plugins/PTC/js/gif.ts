import type { Pixels } from './png'

/** Frames kept from an animated banner, spread over the whole animation. */
const MAX_FRAMES = 12

interface Frame {
	left: number
	top: number
	width: number
	height: number
	interlaced: boolean
	palette: Uint8Array
	transparent: number
	disposal: number
	minCode: number
	data: Uint8Array
}

/** Expands the GIF's LZW stream into one palette index per pixel. */
function lzw(minCode: number, data: Uint8Array, count: number) {
	const clear = 1 << minCode
	const end = clear + 1
	const prefix = new Uint16Array(4096)
	const suffix = new Uint8Array(4096)
	const stack = new Uint8Array(4097)
	const out = new Uint8Array(count)
	let size = minCode + 1
	let mask = (1 << size) - 1
	let next = end + 1
	let bits = 0
	let acc = 0
	let pos = 0
	let prev = -1
	let first = 0
	for (let i = 0; i < data.length && pos < count; i++) {
		acc |= data[i] << bits
		bits += 8
		while (bits >= size) {
			const code = acc & mask
			acc >>= size
			bits -= size
			if (code === clear) {
				size = minCode + 1
				mask = (1 << size) - 1
				next = end + 1
				prev = -1
				continue
			}
			if (code === end) return out
			if (prev === -1) {
				out[pos++] = code
				prev = code
				first = code
				continue
			}
			let current = code
			let top = 0
			if (code >= next) {
				stack[top++] = first
				current = prev
			}
			while (current >= clear) {
				stack[top++] = suffix[current]
				current = prefix[current]
			}
			first = current
			stack[top++] = first
			while (top > 0 && pos < count) out[pos++] = stack[--top]
			if (next < 4096) {
				prefix[next] = prev
				suffix[next] = first
				next++
				if ((next & mask) === 0 && size < 12) {
					size++
					mask = (1 << size) - 1
				}
			}
			prev = code
		}
	}
	return out
}

function readFrames(bytes: Uint8Array) {
	const head = String.fromCharCode(...bytes.subarray(0, 4))
	if (head !== 'GIF8') throw new Error('The banner is not a GIF.')
	const width = bytes[6] | (bytes[7] << 8)
	const height = bytes[8] | (bytes[9] << 8)
	let pos = 13
	let globalPalette: Uint8Array = new Uint8Array(0)
	if (bytes[10] & 0x80) {
		const length = 3 * (1 << ((bytes[10] & 7) + 1))
		globalPalette = bytes.subarray(pos, pos + length)
		pos += length
	}
	const frames: Frame[] = []
	let transparent = -1
	let disposal = 0
	const skipBlocks = () => {
		while (pos < bytes.length && bytes[pos] !== 0) pos += bytes[pos] + 1
		pos++
	}
	while (pos < bytes.length) {
		const block = bytes[pos++]
		if (block === 0x3b) break
		if (block === 0x21) {
			const label = bytes[pos++]
			if (label === 0xf9) {
				const flags = bytes[pos + 1]
				disposal = (flags >> 2) & 7
				transparent = flags & 1 ? bytes[pos + 4] : -1
			}
			skipBlocks()
		} else if (block === 0x2c) {
			const left = bytes[pos] | (bytes[pos + 1] << 8)
			const top = bytes[pos + 2] | (bytes[pos + 3] << 8)
			const frameWidth = bytes[pos + 4] | (bytes[pos + 5] << 8)
			const frameHeight = bytes[pos + 6] | (bytes[pos + 7] << 8)
			const flags = bytes[pos + 8]
			pos += 9
			let palette: Uint8Array = globalPalette
			if (flags & 0x80) {
				const length = 3 * (1 << ((flags & 7) + 1))
				palette = bytes.subarray(pos, pos + length)
				pos += length
			}
			const minCode = bytes[pos++]
			const parts: Uint8Array[] = []
			let total = 0
			while (pos < bytes.length && bytes[pos] !== 0) {
				const length = bytes[pos]
				parts.push(bytes.subarray(pos + 1, pos + 1 + length))
				total += length
				pos += length + 1
			}
			pos++
			const data = new Uint8Array(total)
			let at = 0
			for (const part of parts) {
				data.set(part, at)
				at += part.length
			}
			frames.push({
				left,
				top,
				width: frameWidth,
				height: frameHeight,
				interlaced: (flags & 0x40) !== 0,
				palette,
				transparent,
				disposal,
				minCode,
				data,
			})
			transparent = -1
			disposal = 0
		} else break
	}
	return { width, height, frames }
}

/**
 * Decodes an animated GIF and returns up to 12 fully drawn frames spread over the whole
 * animation, so every part of the banner is seen, not only its first frame.
 */
export function decodeGif(bytes: Uint8Array): {
	frames: Pixels[]
	total: number
} {
	const { width, height, frames } = readFrames(bytes)
	if (width === 0 || height === 0 || frames.length === 0)
		throw new Error('The banner GIF has no frames.')
	const keep = new Set<number>()
	const wanted = Math.min(MAX_FRAMES, frames.length)
	for (let i = 0; i < wanted; i++)
		keep.add(Math.floor((i * frames.length) / wanted))
	const canvas = new Uint8Array(width * height * 4)
	const snapshots: Pixels[] = []
	frames.forEach((frame, index) => {
		const saved = frame.disposal === 3 ? canvas.slice() : null
		const indices = lzw(frame.minCode, frame.data, frame.width * frame.height)
		const rows: number[] = []
		if (frame.interlaced) {
			for (const [start, step] of [
				[0, 8],
				[4, 8],
				[2, 4],
				[1, 2],
			])
				for (let y = start; y < frame.height; y += step) rows.push(y)
		} else for (let y = 0; y < frame.height; y++) rows.push(y)
		rows.forEach((targetRow, sourceRow) => {
			const y = frame.top + targetRow
			if (y >= height) return
			for (let x = 0; x < frame.width; x++) {
				const px = frame.left + x
				if (px >= width) break
				const color = indices[sourceRow * frame.width + x]
				if (color === frame.transparent) continue
				const to = (y * width + px) * 4
				canvas[to] = frame.palette[color * 3]
				canvas[to + 1] = frame.palette[color * 3 + 1]
				canvas[to + 2] = frame.palette[color * 3 + 2]
				canvas[to + 3] = 255
			}
		})
		if (keep.has(index)) snapshots.push({ width, height, data: canvas.slice() })
		if (frame.disposal === 2) {
			for (
				let y = frame.top;
				y < Math.min(height, frame.top + frame.height);
				y++
			)
				canvas.fill(
					0,
					(y * width + frame.left) * 4,
					(y * width + Math.min(width, frame.left + frame.width)) * 4,
				)
		} else if (saved) canvas.set(saved)
	})
	return { frames: snapshots, total: frames.length }
}
