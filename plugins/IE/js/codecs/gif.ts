import { applyPalette, GIFEncoder, quantize } from 'gifenc'
import { GifReader } from 'omggif'
import type { Bitmap } from '../raster'

export const isGif = (bytes: Uint8Array) =>
	bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46

export interface GifFrame extends Bitmap {
	/** How long the frame shows, in ms. */
	delay: number
}

export interface GifSource {
	width: number
	height: number
	count: number
	/** 0 loops forever, -1 plays once. */
	repeat: number
	/** Every frame drawn in full, one at a time, so only one frame is in memory. */
	frames(): Generator<GifFrame>
}

export function readGif(bytes: Uint8Array): GifSource {
	const reader = new GifReader(bytes)
	const { width, height } = reader
	const loop = reader.loopCount()
	return {
		width,
		height,
		count: reader.numFrames(),
		repeat: loop === null ? -1 : loop,
		*frames() {
			const canvas = new Uint8Array(width * height * 4)
			let restore: Uint8Array | null = null
			let previous: ReturnType<GifReader['frameInfo']> | null = null
			for (let i = 0; i < reader.numFrames(); i++) {
				const info = reader.frameInfo(i)
				if (previous?.disposal === 2) {
					for (let y = previous.y; y < previous.y + previous.height; y++)
						canvas.fill(
							0,
							(y * width + previous.x) * 4,
							(y * width + previous.x + previous.width) * 4,
						)
				} else if (previous?.disposal === 3 && restore) canvas.set(restore)
				if (info.disposal === 3) restore = canvas.slice()
				reader.decodeAndBlitFrameRGBA(i, canvas)
				yield {
					width,
					height,
					data: canvas.slice(),
					delay: Math.max(20, info.delay * 10),
				}
				previous = info
			}
		},
	}
}

export interface GifWriter {
	add(frame: GifFrame): void
	finish(): Uint8Array
}

export function writeGif(repeat: number): GifWriter {
	const encoder = GIFEncoder()
	return {
		add({ width, height, data, delay }) {
			let transparent = false
			for (let i = 3; i < data.length; i += 4)
				if (data[i] < 128) {
					transparent = true
					break
				}
			const format = transparent ? 'rgba4444' : 'rgb565'
			const palette = quantize(data, 256, { format, oneBitAlpha: true })
			const index = applyPalette(data, palette, format)
			const transparentIndex = palette.findIndex(color => color[3] === 0)
			// Every frame is a full picture, so clearing it after it shows never reveals an older one.
			encoder.writeFrame(index, width, height, {
				palette,
				delay,
				repeat,
				transparent: transparentIndex >= 0,
				transparentIndex: Math.max(0, transparentIndex),
				dispose: 2,
			})
		},
		finish() {
			encoder.finish()
			return encoder.bytesView()
		},
	}
}
