// Minimal types for the GIF libraries, which ship none.

declare module 'omggif' {
	interface GifFrameInfo {
		x: number
		y: number
		width: number
		height: number
		delay: number
		disposal: number
		transparent_index: number | null
	}
	export class GifReader {
		constructor(buffer: Uint8Array)
		width: number
		height: number
		numFrames(): number
		loopCount(): number | null
		frameInfo(index: number): GifFrameInfo
		decodeAndBlitFrameRGBA(index: number, pixels: Uint8Array): void
	}
}

declare module 'gifenc' {
	type Palette = number[][]
	type Format = 'rgb565' | 'rgb444' | 'rgba4444'
	interface FrameOptions {
		palette?: Palette
		delay?: number
		repeat?: number
		transparent?: boolean
		transparentIndex?: number
		dispose?: number
	}
	interface Encoder {
		writeFrame(
			index: Uint8Array,
			width: number,
			height: number,
			options?: FrameOptions,
		): void
		finish(): void
		bytesView(): Uint8Array
	}
	export function GIFEncoder(): Encoder
	export function quantize(
		rgba: Uint8Array,
		maxColors: number,
		options?: { format?: Format; oneBitAlpha?: boolean | number },
	): Palette
	export function applyPalette(
		rgba: Uint8Array,
		palette: Palette,
		format?: Format,
	): Uint8Array
}
