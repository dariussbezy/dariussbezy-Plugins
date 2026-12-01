import { FileModule } from '@valenced/discord/native'
import { fromBase64, toBase64 } from './codecs/base64'
import { isGif, readGif, writeGif } from './codecs/gif'
import { decodeJpeg, encodeJpeg, isJpeg } from './codecs/jpeg'
import { decodePng, encodePng, isPng } from './codecs/png'
import { normalize, PIXEL_CELLS, strokesOf } from './marks'
import { composite, crop, drawStrokes, pixelate, resize } from './raster'
import type { Mark } from './marks'
import type { Area, Bitmap } from './raster'

export interface Rendered {
	/** Full path, without `file://`. */
	path: string
	mime: string
	width: number
	height: number
}

/** Lets the spinner and the progress text draw between the heavy steps. */
const breathe = () => new Promise<void>(resolve => setTimeout(resolve, 0))

const filePath = (uri: string) =>
	decodeURIComponent(uri.replace(/^file:\/\//, '').split('?')[0])

/** A read that never answers fails instead of keeping the editor busy forever. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('timed out')), ms)
		promise.then(
			value => {
				clearTimeout(timer)
				resolve(value)
			},
			error => {
				clearTimeout(timer)
				reject(error)
			},
		)
	})
}

async function readWithFetch(uri: string): Promise<string> {
	const blob = await (await fetch(uri)).blob()
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			const url = String(reader.result ?? '')
			resolve(url.slice(url.indexOf(',') + 1))
		}
		reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
		reader.readAsDataURL(blob)
	})
}

/** Reads a picked file: file paths through Discord's file module, other URIs (content://) through fetch. */
export async function readBytes(uri: string): Promise<Uint8Array> {
	const local = uri.startsWith('file://') || uri.startsWith('/')
	const attempts = local
		? [
				() => FileModule.readFile(filePath(uri), 'base64'),
				() => readWithFetch(uri),
			]
		: [
				() => readWithFetch(uri),
				() => FileModule.readFile(filePath(uri), 'base64'),
			]
	let failure: unknown
	for (const attempt of attempts) {
		try {
			const base64 = await withTimeout(attempt(), 20_000)
			if (base64) return fromBase64(base64)
		} catch (error) {
			failure = error
		}
	}
	throw new Error(
		`This file could not be read (${String(failure ?? 'empty')}).`,
	)
}

export type Kind = 'jpeg' | 'png' | 'gif'

export const kindOf = (bytes: Uint8Array): Kind | null =>
	isJpeg(bytes) ? 'jpeg' : isPng(bytes) ? 'png' : isGif(bytes) ? 'gif' : null

const ascii = (bytes: Uint8Array, from: number, to: number) =>
	String.fromCharCode(...bytes.subarray(from, to))

/** Names the formats that cannot be edited, so the message says what the file really is. */
export function describe(bytes: Uint8Array): string {
	if (ascii(bytes, 4, 8) === 'ftyp') {
		const brand = ascii(bytes, 8, 12)
		if (/avi[fs]/.test(brand)) return 'AVIF'
		return 'HEIC'
	}
	if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP')
		return 'WebP'
	if (ascii(bytes, 0, 2) === 'BM') return 'BMP'
	if (ascii(bytes, 0, 4) === 'II*\0' || ascii(bytes, 0, 4) === 'MM\0*')
		return 'TIFF'
	const head = Array.from(bytes.subarray(0, 8), byte =>
		byte.toString(16).padStart(2, '0'),
	).join(' ')
	return `an unknown format (${head || 'empty file'})`
}

/** Reads the picture once to tell whether it can be drawn on. */
export async function inspect(
	uri: string,
): Promise<{ kind: Kind | null; label: string }> {
	const bytes = await readBytes(uri)
	const kind = kindOf(bytes)
	return { kind, label: kind ?? describe(bytes) }
}

const EXTENSIONS: Record<Kind, string> = { jpeg: 'jpg', png: 'png', gif: 'gif' }
const MIMES: Record<Kind, string> = {
	jpeg: 'image/jpeg',
	png: 'image/png',
	gif: 'image/gif',
}

let counter = 0

/** Writes into Discord's cache folder; the file name becomes the attachment's name. */
async function save(bytes: Uint8Array, name: string, kind: Kind) {
	const base =
		name.replace(/\.[^./]*$/, '').replace(/[^\w.-]+/g, '_') || 'image'
	const folder = `image-editor/${Date.now()}-${counter++}`
	const path = await withTimeout(
		FileModule.writeFile(
			'cache',
			`${folder}/${base}.${EXTENSIONS[kind]}`,
			toBase64(bytes),
			'base64',
		),
		60_000,
	)
	return path.replace(/^file:\/\//, '')
}

/** Pixelation under the drawing, then the drawing, then the crop: one frame at a time. */
function editor(marks: readonly Mark[], area: Area | null) {
	const areas = marks.flatMap(mark =>
		mark.type === 'pixelate' ? [normalize(mark)] : [],
	)
	let overlay: ReturnType<typeof drawStrokes> | undefined
	return (frame: Bitmap) => {
		if (overlay === undefined) {
			const aspect = frame.width / frame.height
			overlay = drawStrokes(
				marks.flatMap(mark => strokesOf(mark, aspect)),
				frame.width,
				frame.height,
			)
		}
		return crop(composite(pixelate(frame, areas, PIXEL_CELLS), overlay), area)
	}
}

/**
 * Applies the marks and the crop to the image at `uri`, keeping its format
 * (GIFs stay animated), and saves the result as a new file.
 */
export async function render(
	uri: string,
	name: string,
	marks: readonly Mark[],
	area: Area | null,
	progress: (text: string) => void,
): Promise<Rendered> {
	progress('Reading the image…')
	await breathe()
	const bytes = await readBytes(uri)
	const kind = kindOf(bytes)
	if (!kind)
		throw new Error(
			`This picture is ${describe(bytes)}. Only JPEG, PNG and GIF can be drawn on: tap Convert to JPEG first.`,
		)
	const edit = editor(marks, area)

	if (kind === 'gif') {
		const gif = readGif(bytes)
		const writer = writeGif(gif.repeat)
		let size = { width: gif.width, height: gif.height }
		let index = 0
		for (const frame of gif.frames()) {
			progress(`Frame ${++index} of ${gif.count}…`)
			await breathe()
			const out = edit(frame)
			size = { width: out.width, height: out.height }
			writer.add({ ...out, delay: frame.delay })
		}
		progress('Saving…')
		await breathe()
		const path = await save(writer.finish(), name, kind)
		return { path, mime: MIMES[kind], ...size }
	}

	progress('Decoding…')
	await breathe()
	const decoded: Bitmap = kind === 'jpeg' ? decodeJpeg(bytes) : decodePng(bytes)
	progress('Drawing…')
	await breathe()
	const image = edit(decoded)
	progress('Saving…')
	await breathe()
	const encoded = kind === 'jpeg' ? encodeJpeg(image) : encodePng(image)
	const path = await save(encoded, name, kind)
	return { path, mime: MIMES[kind], width: image.width, height: image.height }
}

/** A small copy of the picture (first frame for GIFs), for the pixelation preview. */
export async function previewBitmap(
	uri: string,
	longest = 480,
): Promise<Bitmap> {
	const bytes = await readBytes(uri)
	const kind = kindOf(bytes)
	if (!kind) throw new Error(`This picture is ${describe(bytes)}.`)
	await breathe()
	let image: Bitmap
	if (kind === 'gif') {
		const first = readGif(bytes).frames().next().value
		if (!first) throw new Error('This GIF has no frames.')
		image = first
	} else image = kind === 'jpeg' ? decodeJpeg(bytes) : decodePng(bytes)
	const scale = Math.min(1, longest / Math.max(image.width, image.height))
	return resize(
		image,
		Math.max(1, Math.round(image.width * scale)),
		Math.max(1, Math.round(image.height * scale)),
	)
}
