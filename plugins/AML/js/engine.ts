import type { Channel, RawMessage } from './discord'
import type { Entry, PingInfo, Settings, Snapshot } from './types'

export type FluxMessageEvent = {
	type: string
	message?: RawMessage
	id?: string
	ids?: string[]
	channelId?: string
	guildId?: string
	/** BACKGROUND_SYNC_CHANNEL_MESSAGES: what changed while the app was in the background. */
	changesByChannelId?: Record<string, SyncChanges | undefined>
	/** LOAD_MESSAGES_SUCCESS: one unbroken page of messages from the server. */
	messages?: RawMessage[]
	/** LOAD_MESSAGES_SUCCESS: a page of older (isBefore) or newer (isAfter) messages. */
	isBefore?: boolean
	isAfter?: boolean
	/** MESSAGE_DELETE: a message that only existed on this phone (failed send, dismissed). */
	local?: boolean
	/** MESSAGE_CREATE: shown before the server has it. */
	optimistic?: boolean
	/** LOAD_MESSAGES_SUCCESS: false when the page reaches the channel's first / newest message. */
	hasMoreBefore?: boolean
	hasMoreAfter?: boolean
	/** LOAD_MESSAGES_SUCCESS: when the page was asked for. */
	requestStartTime?: number
	/** LOAD_MESSAGES_SUCCESS: a page for the "In case you missed it" feed. */
	forICYMI?: boolean
}

type SyncChanges = {
	new_messages?: RawMessage[]
	modified_messages?: RawMessage[]
	deleted_message_ids?: string[]
}

export const MaxCacheSize = 200000
export const MinCacheSize = 100
export const JournalLimit = 2000
/** Messages per saved cache file: small enough for any phone to read at once. */
export const ChunkSize = 5000
const TextLimit = 1600
const FieldLimit = 3000
const SnapshotAge = 7 * 24 * 60 * 60 * 1000
const DiscordEpoch = 1420070400000n
/** Messages newer than this when a page arrives may simply have been sent after it was fetched. */
const PageSlack = 15000
const KeptFields = [
	'id',
	'channel_id',
	'guild_id',
	'author',
	'content',
	'attachments',
	'embeds',
	'mentions',
	'mention_roles',
	'mention_everyone',
	'message_reference',
	'referenced_message',
	'timestamp',
	'edited_timestamp',
	'type',
	'flags',
	'sticker_items',
]

type Env = {
	settings(): Settings
	currentUserId(): string | undefined
	channel(channelId: string): Channel | undefined
	/** A message as Discord's store currently has it. */
	stored(channelId: string, id: string): RawMessage | undefined
	loaded(channelId: string): boolean
	record(entry: Entry): void
	/** These messages were on the server at `at`: a deletion logged for them before then was wrong. */
	present(channelId: string, ids: readonly string[], at: number): void
}

const ids = (text: string, pattern: RegExp) =>
	Array.from(text.matchAll(pattern), match => match[1]).slice(0, 100)
const fresh = (snapshot: Snapshot) =>
	Date.now() - snapshot.seenAt <= SnapshotAge

function pingInfo(snapshot: Snapshot): PingInfo & { content: string } {
	const { content, mentioned, mentions, roles, everyone, replyTo } = snapshot
	return { content, mentioned, mentions, roles, everyone, replyTo }
}

export function createEngine(env: Env) {
	const recent = new Map<string, Snapshot>()
	// Each cached message belongs to one saved file (chunk), numbered in the order messages came,
	// so a save rewrites only the files whose messages changed.
	let seq = 0
	const chunkOf = new Map<string, number>()
	const dirty = new Set<number>()
	const put = (key: string, message: Snapshot) => {
		const old = chunkOf.get(key)
		if (old !== undefined) dirty.add(old)
		const chunk = Math.floor(seq++ / ChunkSize)
		recent.set(key, message)
		chunkOf.set(key, chunk)
		dirty.add(chunk)
	}
	const drop = (key: string) => {
		const chunk = chunkOf.get(key)
		if (chunk !== undefined) {
			dirty.add(chunk)
			chunkOf.delete(key)
		}
		return recent.delete(key)
	}
	const keyOf = (channelId: string, id: string) => `${channelId}:${id}`
	let ignoredSource = ''
	let ignored = new Set<string>()

	function isIgnored(id: string) {
		const source = env.settings().ignoredIds
		if (source !== ignoredSource) {
			ignoredSource = source
			ignored = new Set(source.split(/[\s,]+/).filter(Boolean))
		}
		return ignored.has(id)
	}

	/** Builds a snapshot from a gateway message, filling gaps from the previous one. */
	function toSnapshot(
		message: RawMessage,
		channelId: string,
		guildId = '',
		old?: Snapshot,
	): Snapshot | undefined {
		const author = message.author
		if (!message.id || !(author?.id || old?.authorId)) return
		let content =
			typeof message.content === 'string' ? message.content : undefined
		// An empty text that is not an edit (a partial copy of the message) keeps the known one.
		if (
			content === '' &&
			old?.content &&
			editedAt(message) === editedAt(old.original)
		)
			content = undefined
		const changed = content !== undefined && content !== old?.content
		const reference = message.message_reference
		const referenceId =
			reference?.message_id ?? message.messageReference?.messageId
		const referenceChannel =
			reference?.channel_id ?? message.messageReference?.channelId ?? channelId
		const repliedTo =
			message.referenced_message?.author?.id ??
			message.referencedMessage?.author?.id ??
			(referenceId
				? env.stored(referenceChannel, referenceId)?.author?.id
				: undefined)
		const roles = message.mention_roles ?? message.mentionRoles
		const channel = env.channel(channelId)
		const original = { ...old?.original }
		const source = message as Record<string, unknown>
		for (const field of KeptFields) {
			if (source[field] === undefined) continue
			try {
				const json = JSON.stringify(source[field])
				// Very large fields (long embeds, components) would make the saved cache huge.
				if (json !== undefined && json.length <= FieldLimit)
					original[field] = JSON.parse(json)
			} catch {
				// Transient fields that cannot be serialised are not needed.
			}
		}
		return {
			original,
			id: message.id,
			channelId,
			guildId:
				message.guild_id ??
				message.guildId ??
				(guildId ||
					old?.guildId ||
					channel?.guild_id ||
					channel?.guildId ||
					''),
			authorId: author?.id ?? old!.authorId,
			author: (author?.username ?? old?.author ?? 'Unknown user').slice(0, 80),
			bot: author?.bot ?? old?.bot ?? false,
			content: (content ?? old?.content ?? '').slice(0, TextLimit),
			mentions: Array.isArray(message.mentions)
				? message.mentions
						.flatMap(user =>
							typeof user === 'string' ? [user] : user?.id ? [user.id] : [],
						)
						.slice(0, 100)
				: changed
					? ids(content!, /<@!?(\d+)>/g)
					: (old?.mentions ?? []),
			mentioned:
				message.mentioned ??
				(!(changed || Array.isArray(message.mentions)) &&
					old?.mentioned === true),
			roles: Array.isArray(roles)
				? roles.slice(0, 100)
				: changed
					? ids(content!, /<@&(\d+)>/g)
					: (old?.roles ?? []),
			everyone:
				message.mention_everyone ??
				message.mentionEveryone ??
				(changed
					? old?.everyone === true && /@(everyone|here)\b/.test(content!)
					: (old?.everyone ?? false)),
			replyTo:
				reference === null || message.messageReference === null
					? ''
					: (repliedTo ?? old?.replyTo ?? ''),
			seenAt: Date.now(),
		}
	}

	let allowedSource: string[] | undefined
	let allowed = new Set<string>()

	function skipped(message: Snapshot) {
		const settings = env.settings()
		if (message.guildId) {
			if (settings.onlySelectedServers) {
				if (settings.serverIds !== allowedSource) {
					allowedSource = settings.serverIds
					allowed = new Set(allowedSource)
				}
				if (!allowed.has(message.guildId)) return true
			}
		} else if (!settings.keepDMs) {
			return true
		}
		return (
			(settings.skipBots && message.bot) ||
			(settings.skipSelf && message.authorId === env.currentUserId()) ||
			isIgnored(message.authorId) ||
			isIgnored(message.channelId) ||
			(!!message.guildId && isIgnored(message.guildId))
		)
	}

	function trim() {
		const limit = Math.max(
			MinCacheSize,
			Math.min(MaxCacheSize, env.settings().cacheLimit),
		)
		while (recent.size > limit) drop(recent.keys().next().value!)
	}

	function remember(message: Snapshot) {
		const key = keyOf(message.channelId, message.id)
		drop(key)
		if (!skipped(message)) put(key, message)
		trim()
	}

	/** The message as we last saw it, from the cache or from Discord's own store. */
	function known(channelId: string, id: string, guildId?: string) {
		const cached = recent.get(keyOf(channelId, id))
		if (cached && fresh(cached)) return cached
		return toSnapshot(env.stored(channelId, id) ?? {}, channelId, guildId)
	}

	/** Deletions already logged: Discord reports your own deletions twice, background sync again. */
	const gone = new Set<string>()

	function log(kind: Entry['kind'], before: Snapshot, after?: Snapshot) {
		const settings = env.settings()
		if (
			skipped(before) ||
			!(kind === 'edited' ? settings.logEdits : settings.logDeletes)
		)
			return
		if (kind === 'deleted') {
			const key = keyOf(before.channelId, before.id)
			if (gone.has(key)) return
			gone.add(key)
			if (gone.size > 2000) gone.delete(gone.values().next().value!)
		}
		env.record({
			kind,
			at: Date.now(),
			before,
			after: after && pingInfo(after),
		})
	}

	const isSnowflake = (id: unknown): id is string =>
		typeof id === 'string' && /^\d+$/.test(id)
	const createdAt = (id: string) => Number((BigInt(id) >> 22n) + DiscordEpoch)
	const editedAt = (
		message: RawMessage | Record<string, unknown> | undefined,
	) => {
		const raw = message as Record<string, unknown> | undefined
		return String(raw?.edited_timestamp ?? raw?.editedTimestamp ?? '')
	}
	/** Messages that only exist on this phone: not sent yet, failed, or only visible to you. */
	const localOnly = (message: RawMessage) => {
		const raw = message as Record<string, unknown>
		const state = raw.state
		return (
			(typeof state === 'string' && state !== 'SENT') ||
			Number(raw.flags ?? 0) & 64
		)
	}

	/**
	 * A page from the server has no gaps, so a message seen earlier whose id falls inside the page but
	 * is not in it was deleted while Discord was not connected (no MESSAGE_DELETE ever came). A page
	 * that reaches the newest (or first) message also covers what was seen after (or before) it.
	 */
	function findMissed(event: FluxMessageEvent) {
		const { channelId, messages } = event
		if (!channelId || !Array.isArray(messages) || event.forICYMI) return false
		const ids = messages.map(message => message?.id).filter(isSnowflake)
		if (!ids.length) return false
		const present = new Set(ids)
		const sorted = ids.map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		const low = sorted[0]
		const high = sorted[sorted.length - 1]
		const fetchedAt =
			typeof event.requestStartTime === 'number' && event.requestStartTime > 0
				? Math.min(event.requestStartTime, Date.now())
				: Date.now()
		let seen = false
		for (const snapshot of [...recent.values()]) {
			if (snapshot.channelId !== channelId || present.has(snapshot.id)) continue
			if (!isSnowflake(snapshot.id)) continue
			// Seen after the page was asked for: it may simply be newer than the page.
			if (!(snapshot.seenAt < fetchedAt)) continue
			// Ephemeral messages (only you can see them) are never in pages from the server.
			if (Number(snapshot.original?.flags ?? 0) & 64) continue
			const id = BigInt(snapshot.id)
			const inside = ids.length > 1 && id > low && id < high
			// Discord marks every page of older messages (scrolling up) as having nothing after it, and
			// every page of newer ones as having nothing before it: only the other kinds can say so.
			const newer =
				event.hasMoreAfter === false &&
				!event.isBefore &&
				id > high &&
				createdAt(snapshot.id) < fetchedAt - PageSlack
			const older = event.hasMoreBefore === false && !event.isAfter && id < low
			if (!(inside || newer || older)) continue
			log('deleted', snapshot)
			drop(keyOf(channelId, snapshot.id))
			seen = true
		}
		return seen
	}

	/**
	 * Remembers the messages of a loaded page, so a message that was only looked at (never received
	 * live) is still known when it is deleted later, also after a restart. A page from the server is
	 * the truth: a message whose text changed since it was seen was edited while the app was closed.
	 * Pages from the phone's cache never replace what was already seen.
	 */
	function learnPage(event: FluxMessageEvent, fromServer: boolean) {
		const { channelId, messages } = event
		if (!channelId || !Array.isArray(messages)) return false
		let seen = fromServer && findMissed(event)
		if (fromServer) {
			const ids = messages.map(message => message?.id).filter(isSnowflake)
			for (const id of ids) gone.delete(keyOf(channelId, id))
			const at =
				typeof event.requestStartTime === 'number' && event.requestStartTime > 0
					? Math.min(event.requestStartTime, Date.now())
					: Date.now()
			if (ids.length) env.present(channelId, ids, at)
		}
		for (const message of messages) {
			if (!message || !isSnowflake(message.id) || localOnly(message)) continue
			const key = keyOf(channelId, message.id)
			const old = recent.get(key)
			const known = old && fresh(old) ? old : undefined
			if (known && !fromServer) continue
			const next = toSnapshot(message, channelId, event.guildId, known)
			if (!next) continue
			if (known) {
				const edited =
					typeof message.content === 'string' &&
					message.content !== known.content &&
					!!editedAt(message) &&
					editedAt(message) !== editedAt(known.original)
				if (!edited) continue
				log('edited', known, next)
			}
			remember(next)
			seen = true
		}
		return seen
	}

	/** Reads one MESSAGE_* event. Must run before Discord's stores handle it. */
	function observe(event: FluxMessageEvent): boolean {
		if (event.type === 'BACKGROUND_SYNC_CHANNEL_MESSAGES') {
			let seen = false
			for (const [channelId, changes] of Object.entries(
				event.changesByChannelId ?? {},
			)) {
				if (!changes) continue
				const each = (type: string, messages: RawMessage[] | undefined) => {
					for (const message of Array.isArray(messages) ? messages : [])
						if (message?.id && observe({ type, message, channelId }))
							seen = true
				}
				each('MESSAGE_CREATE', changes.new_messages)
				each('MESSAGE_UPDATE', changes.modified_messages)
				const ids = changes.deleted_message_ids
				if (
					Array.isArray(ids) &&
					ids.length &&
					observe({ type: 'MESSAGE_DELETE_BULK', ids, channelId })
				)
					seen = true
			}
			return seen
		}
		if (event.type === 'LOAD_MESSAGES_SUCCESS') return learnPage(event, true)
		if (
			event.type === 'LOAD_MESSAGES_SUCCESS_CACHED' ||
			event.type === 'LOCAL_MESSAGES_LOADED'
		)
			return learnPage(event, false)
		const { message } = event
		const channelId =
			event.channelId ?? message?.channel_id ?? message?.channelId
		if (
			!channelId ||
			(env.settings().captureMode === 'loaded' && !env.loaded(channelId))
		)
			return false
		if (event.type === 'MESSAGE_CREATE' && message) {
			// Not on the server yet: the real message comes with another id.
			if (event.optimistic || localOnly(message)) return false
			const created = toSnapshot(message, channelId, event.guildId)
			if (created) remember(created)
		} else if (event.type === 'MESSAGE_UPDATE' && message?.id) {
			const before = known(channelId, message.id, event.guildId)
			const after = toSnapshot(message, channelId, event.guildId, before)
			if (before && after) {
				const attachments = (snapshot: Snapshot) =>
					JSON.stringify(snapshot.original?.attachments ?? [])
				if (
					before.content !== after.content ||
					attachments(before) !== attachments(after)
				)
					log('edited', before, after)
			}
			if (after) remember(after)
		} else if (
			event.type === 'MESSAGE_DELETE' ||
			event.type === 'MESSAGE_DELETE_BULK'
		) {
			for (const id of new Set(
				event.type === 'MESSAGE_DELETE' ? [event.id] : (event.ids ?? []),
			)) {
				if (!id) continue
				const before = known(channelId, id, event.guildId)
				// Removed only from this phone (a failed send, a dismissed "Only you can see this").
				const ephemeral = Number(before?.original?.flags ?? 0) & 64
				if (before && !event.local && !ephemeral) log('deleted', before)
				drop(keyOf(channelId, id))
			}
		} else {
			return false
		}
		return true
	}

	return {
		observe,
		learnPage,
		trim,
		/** Drops cached messages that the current filters would no longer keep. */
		prune() {
			for (const [key, message] of recent) {
				if (skipped(message)) drop(key)
			}
		},
		clear() {
			for (const chunk of chunkOf.values()) dirty.add(chunk)
			recent.clear()
			chunkOf.clear()
		},
		/** Every saved file is written again (or removed) at the next save. */
		markAll() {
			for (const chunk of chunkOf.values()) dirty.add(chunk)
		},
		/** The messages of each file that changed since the last call, and every file in use. */
		takeChanges() {
			const changed = new Map<number, Snapshot[]>()
			if (!dirty.size) return { changed, used: [] as number[] }
			for (const chunk of dirty) changed.set(chunk, [])
			dirty.clear()
			const used = new Set<number>()
			for (const [key, message] of recent) {
				const chunk = chunkOf.get(key)
				if (chunk === undefined) continue
				used.add(chunk)
				if (fresh(message)) changed.get(chunk)?.push(message)
			}
			return { changed, used: [...used].sort((a, b) => a - b) }
		},
		/** New messages go after the saved files, never into one of them. */
		startAfter(chunks: readonly number[]) {
			const last = chunks.reduce((max, chunk) => Math.max(max, chunk), -1)
			seq = Math.max(seq, (last + 1) * ChunkSize)
		},
		/** Puts the saved files back, as older than anything that came in since the start. */
		restoreSaved(files: readonly { chunk: number; messages: Snapshot[] }[]) {
			const live = [...recent]
			const liveKeys = new Set(live.map(([key]) => key))
			recent.clear()
			for (const { chunk, messages } of files) {
				for (const message of messages) {
					const key =
						message?.id && message.channelId
							? keyOf(message.channelId, message.id)
							: undefined
					if (
						!key ||
						liveKeys.has(key) ||
						!fresh(message) ||
						skipped(message)
					) {
						dirty.add(chunk)
						continue
					}
					const before = chunkOf.get(key)
					if (before !== undefined) dirty.add(before)
					recent.delete(key)
					recent.set(key, message)
					chunkOf.set(key, chunk)
				}
			}
			for (const [key, message] of live) recent.set(key, message)
			trim()
		},
		size: () => recent.size,
		/** How many messages the cache holds at most right now. */
		limit: () =>
			Math.max(MinCacheSize, Math.min(MaxCacheSize, env.settings().cacheLimit)),
		snapshot: () => [...recent.values()].filter(fresh),
		restore(messages: Snapshot[]) {
			for (const message of messages.slice(-MaxCacheSize)) {
				if (message?.id && message.channelId && fresh(message))
					remember(message)
			}
		},
	}
}
