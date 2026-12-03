import { Stores } from '@valenced/discord/flux'
import { FileModule } from '@valenced/discord/native'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { getNativeModule } from '@valenced/modules/native'
import type { GifMedia, ImageMedia } from './shared'

/* ---------- photos from the gallery ---------- */

interface Picked {
	path: string
	mime?: string
	width?: number
	height?: number
	filename?: string
}

interface Picker {
	openPicker(options: object): Promise<Picked | Picked[]>
}

const EXTENSIONS: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/heic': 'heic',
}

const plainPath = (path: string) =>
	decodeURIComponent(path.replace(/^file:\/\//, '').split('?')[0])

/** Lets the person pick photos and keeps a copy of each in this plugin's folder. */
export async function pickPhotos(folder: string): Promise<ImageMedia[]> {
	const picker = getNativeModule<Picker>('RNCImageCropPicker')
	if (!picker?.openPicker)
		throw new Error("Discord's photo picker was not found.")
	let picked: Picked | Picked[]
	try {
		picked = await picker.openPicker({
			mediaType: 'photo',
			multiple: true,
			maxFiles: 10,
			// Keeps GIFs animated and photos at full quality.
			compressImageQuality: 1,
			forceJpg: false,
		})
	} catch (error) {
		// Closing the picker is not an error.
		if (/cancel/i.test(String((error as { code?: string })?.code ?? error)))
			return []
		throw error
	}
	const list = Array.isArray(picked) ? picked : [picked]
	const saved: ImageMedia[] = []
	for (const [index, item] of list.entries()) {
		const mime = item.mime || 'image/jpeg'
		const extension = EXTENSIONS[mime] ?? 'jpg'
		const base =
			(item.filename ?? '')
				.replace(/\.[^./]*$/, '')
				.replace(/[^\w.-]+/g, '_') || `photo-${index + 1}`
		const data = await FileModule.readFile(plainPath(item.path), 'base64')
		const path = await FileModule.writeFile(
			'documents',
			`message-presets/${folder}/${Date.now()}-${index}-${base}.${extension}`,
			data,
			'base64',
		)
		saved.push({
			kind: 'image',
			path: plainPath(path),
			name: `${base}.${extension}`,
			mime,
			width: item.width,
			height: item.height,
		})
	}
	return saved
}

/** Deletes this plugin's copy of a photo; a missing file is fine. */
export async function forgetPhoto(photo: ImageMedia) {
	try {
		const root = FileModule.getConstants().DocumentsDirPath.replace(/\/$/, '')
		const inside = photo.path.startsWith(`${root}/`)
			? photo.path.slice(root.length + 1)
			: undefined
		if (inside) await FileModule.removeFile('documents', inside)
	} catch {
		// Nothing else can be done about a file that cannot be removed.
	}
}

export const photoUri = (photo: ImageMedia) =>
	photo.path.startsWith('file://') ? photo.path : `file://${photo.path}`

/* ---------- GIFs from Discord's GIF picker ---------- */

interface Found {
	url: string
	src?: string
	gifSrc?: string
	width?: number
	height?: number
}

/** Turns a GIF from Discord's picker or search into what a command keeps. */
export const gifFrom = (item: Found) => toMedia(item)

/** A picture of a GIF that an image view can show: Tenor's small GIF when the source is a video. */
export function stillOf(src: string) {
	const tenor =
		/^(https:\/\/media\.tenor\.com\/[\w-]+?)AAAP[o\w]\/(.+)\.mp4$/.exec(src)
	if (tenor) return `${tenor[1]}AAAAM/${tenor[2]}.gif`
	return /\.(mp4|webm)(\?|$)/i.test(src) ? undefined : src
}

const toMedia = (item: Found): GifMedia => ({
	kind: 'gif',
	url: item.url,
	preview: item.gifSrc || item.src || item.url,
	width: item.width,
	height: item.height,
})

type RestApi = {
	get(options: { url: string; query?: object }): Promise<{ body?: unknown }>
}

type FoundRaw = {
	url?: string
	src?: string
	gif_src?: string
	width?: number
	height?: number
}

/** Searches GIFs with the same request Discord's GIF picker makes. */
export async function searchGifs(query: string): Promise<GifMedia[]> {
	const [api, id] = lookupModule(
		withProps<RestApi & { getAPIBaseURL: unknown }>('getAPIBaseURL', 'get'),
	)
	if (id === undefined || !api)
		throw new Error("Discord's request client was not found.")
	const reply = await api.get({
		url: '/gifs/search',
		query: {
			q: query,
			media_format: 'mp4',
			provider: 'tenor',
			locale: 'en-US',
			limit: 40,
		},
	})
	const list = Array.isArray(reply?.body) ? (reply.body as FoundRaw[]) : []
	return list
		.filter(item => item.url)
		.map(item =>
			toMedia({
				url: item.url as string,
				src: item.src,
				gifSrc: item.gif_src,
				width: item.width,
				height: item.height,
			}),
		)
}

type FavoriteGif = {
	src?: string
	width?: number
	height?: number
	order?: number
}

/** The GIFs starred in Discord's GIF picker, newest first. */
export function favoriteGifs(): GifMedia[] {
	try {
		const store = (
			Stores as unknown as {
				UserSettingsProtoStore?: {
					frecencyWithoutFetchingLatest?: {
						favoriteGifs?: { gifs?: Record<string, FavoriteGif> }
					}
				}
			}
		).UserSettingsProtoStore
		const gifs = store?.frecencyWithoutFetchingLatest?.favoriteGifs?.gifs ?? {}
		return Object.entries(gifs)
			.sort(([, a], [, b]) => (b.order ?? 0) - (a.order ?? 0))
			.map(([url, gif]) =>
				toMedia({ url, src: gif.src, width: gif.width, height: gif.height }),
			)
	} catch {
		return []
	}
}
