import { FileModule } from '@valenced/discord/native'
import { pluginStoragePathFor } from '@valenced/json-storage'
import { exists, readFile, writeFile } from '@valenced/modules/native/fs'
import manifest from '../manifest.json'
import type { Entry } from './types'

/** Larger files are not saved: reading them in JavaScript would hold up Discord. */
export const MaxFileSize = 25 * 1024 * 1024
const Folder = 'dariuss-aml-attachments'
const SaveDelay = 2000

type RawAttachment = {
	id?: string
	filename?: string
	size?: number
	url?: string
	proxy_url?: string
	content_type?: string
	contentType?: string
	width?: number
	height?: number
}

/** An attachment of a deleted message, saved on the phone. */
export type SavedFile = {
	id: string
	/** Where Discord wrote it, used to attach it. */
	path: string
	/** Its place in Discord's documents folder, used to remove it. */
	file: string
	name: string
	bytes: number
	mime?: string
	width?: number
	height?: number
}

const keyOf = (channelId: string, id: string) => `${channelId}/${id}`
const urlOf = (file: RawAttachment) => file.url || file.proxy_url || ''
const safeName = (name: string) =>
	name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'file'

/** Bytes of a base64 text, without decoding it. */
const decodedSize = (data: string) =>
	Math.floor((data.length * 3) / 4) -
	(data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)

/** Downloads a file as base64: Discord's asset reader first, then fetch, since iOS's reader refuses CDN URLs. */
async function base64Of(url: string) {
	try {
		return await FileModule.readAsset(url, 'base64')
	} catch {
		const response = await fetch(url)
		if (!response.ok) throw new Error(`Download failed (${response.status})`)
		const blob = await response.blob()
		const dataUrl = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader()
			reader.onload = () => resolve(String(reader.result))
			reader.onerror = () => reject(new Error('Could not read the download'))
			reader.readAsDataURL(blob)
		})
		return dataUrl.slice(dataUrl.indexOf(',') + 1)
	}
}

/**
 * Discord removes the files of a deleted message from its servers soon after, so they are saved
 * the moment the deletion is logged and removed again with its journal entry.
 */
export function createFiles(options: {
	enabled(): boolean
	entries(): readonly Entry[]
	report(error: unknown): void
}) {
	const indexPath = pluginStoragePathFor(manifest.id, 'attachments.json')
	let saved = new Map<string, SavedFile[]>()
	/** Messages whose files could not all be saved: how many are missing. */
	const missing = new Map<string, number>()
	let queue: Promise<unknown> = Promise.resolve()
	let timer: ReturnType<typeof setTimeout> | undefined
	let stopped = false
	/** Nothing is removed before the saved list was read. */
	let loaded = false

	function persist() {
		if (timer !== undefined) clearTimeout(timer)
		timer = setTimeout(() => {
			timer = undefined
			void writeFile(indexPath, JSON.stringify([...saved])).catch(
				options.report,
			)
		}, SaveDelay)
	}

	async function removeFiles(files: SavedFile[]) {
		for (const file of files)
			await FileModule.removeFile('documents', file.file).catch(() => false)
	}

	async function save(entry: Entry) {
		const { channelId, id } = entry.before
		const key = keyOf(channelId, id)
		const list = entry.before.original?.attachments
		if (saved.has(key) || !Array.isArray(list) || !list.length) return
		const files: SavedFile[] = []
		let failed = 0
		for (const [index, raw] of (list as RawAttachment[]).entries()) {
			if (stopped) return
			const url = urlOf(raw)
			if (!url || (raw.size ?? 0) > MaxFileSize) {
				failed++
				continue
			}
			try {
				const data = await base64Of(url)
				const name = safeName(raw.filename ?? `attachment-${index + 1}`)
				const path = `${Folder}/${channelId}-${id}/${index}-${name}`
				const written = await FileModule.writeFile(
					'documents',
					path,
					data,
					'base64',
				)
				files.push({
					id: raw.id ?? String(index),
					// Discord's writer answers with the full path, needed to attach the file later.
					path: written || path,
					file: path,
					name,
					bytes: decodedSize(data),
					mime: raw.content_type ?? raw.contentType,
					width: raw.width,
					height: raw.height,
				})
			} catch {
				failed++
			}
		}
		if (failed) missing.set(key, failed)
		if (!files.length) return
		saved.set(key, files)
		persist()
	}

	/** Files whose journal entry is gone (removed, cleared or past the retention) are deleted. */
	function prune() {
		if (!loaded || !saved.size) return
		const kept = new Set(
			options
				.entries()
				.filter(entry => entry.kind === 'deleted')
				.map(entry => keyOf(entry.before.channelId, entry.before.id)),
		)
		const gone = [...saved].filter(([key]) => !kept.has(key))
		if (!gone.length) return
		for (const [key] of gone) {
			saved.delete(key)
			missing.delete(key)
		}
		persist()
		queue = queue
			.then(() => removeFiles(gone.flatMap(([, files]) => files)))
			.catch(options.report)
	}

	return {
		async load() {
			try {
				if (!(await exists(indexPath))) return
				const list = JSON.parse(await readFile(indexPath)) as unknown
				if (Array.isArray(list))
					saved = new Map(
						list.filter(
							(item): item is [string, SavedFile[]] =>
								Array.isArray(item) &&
								typeof item[0] === 'string' &&
								Array.isArray(item[1]),
						),
					)
			} catch (error) {
				options.report(error)
			}
			loaded = true
			prune()
		},
		/** A deletion was logged: its files are downloaded one message at a time. */
		logged(entry: Entry) {
			if (entry.kind !== 'deleted' || !options.enabled()) return
			queue = queue.then(() => save(entry)).catch(options.report)
		},
		prune,
		/** Removes every saved file; the journal keeps its entries. */
		clear() {
			const all = [...saved.values()].flat()
			saved.clear()
			missing.clear()
			persist()
			queue = queue.then(() => removeFiles(all)).catch(options.report)
		},
		get: (channelId: string, id: string) => saved.get(keyOf(channelId, id)),
		/** Attachments of this message that are not on the phone. */
		missing: (channelId: string, id: string) =>
			missing.get(keyOf(channelId, id)) ?? 0,
		stats() {
			let bytes = 0
			let files = 0
			for (const list of saved.values())
				for (const file of list) {
					bytes += file.bytes
					files++
				}
			return { bytes, files }
		},
		stop() {
			stopped = true
			if (timer !== undefined) {
				clearTimeout(timer)
				timer = undefined
				void writeFile(indexPath, JSON.stringify([...saved])).catch(
					options.report,
				)
			}
		},
	}
}

export type Files = ReturnType<typeof createFiles>
