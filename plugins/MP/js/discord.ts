import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { DMS } from './shared'
import type { ImageMedia, ReplyInfo } from './shared'

interface Channel {
	id: string
	guild_id?: string | null
	getGuildId?(): string | null | undefined
}

interface PendingReply {
	channel: Channel
	message: {
		id: string
		content?: string
		author?: {
			id?: string
			username?: string
			globalName?: string | null
			global_name?: string | null
		}
	}
	shouldMention?: boolean
}

type AppStores = {
	UserStore: {
		getCurrentUser(): { id?: string; username?: string } | undefined
	}
	ChannelStore: { getChannel(id: string): Channel | undefined }
	SelectedChannelStore: { getChannelId(): string | undefined }
	GuildStore: { getGuilds(): Record<string, { id: string; name: string }> }
	PendingReplyStore: {
		getPendingReply(channelId: string): PendingReply | undefined
	}
	GuildMemberStore: {
		getNick(guildId: string, userId: string): string | null | undefined
	}
}

const stores = () => Stores as unknown as Partial<AppStores>

/** Read on use: a module that is not loaded yet may be loaded later. */
function lookup<T extends Record<string, unknown>>(
	...props: string[]
): T | undefined {
	try {
		const [module, id] = lookupModule(withProps<T>(...(props as [string])))
		return id === undefined ? undefined : (module as T)
	} catch {
		return undefined
	}
}

type MessageActions = {
	sendMessage(
		channelId: string,
		message: object,
		waitForChannel?: boolean,
		options?: object,
	): Promise<unknown>
	getSendMessageOptionsForReply(reply: PendingReply): object
}
type Parser = { parse(channel: Channel, content: string): object }
type ReplyActions = { deletePendingReply(channelId: string): void }
type ChatInput = {
	setText?(text: string): void
	getText?(): string
	focus?(): void
	handleSend?(): void
}
type UploadActions = {
	addFiles(options: {
		files: object[]
		channelId: string
		draftType: number
	}): void
}
type ChatInputs = {
	getBestActiveInputForChannelId(channelId: string): ChatInput | undefined
}

export const me = () => {
	try {
		return stores().UserStore?.getCurrentUser()
	} catch {
		return undefined
	}
}

/** The server of the chat on screen, or DMS for direct messages; undefined when unknown. */
export function currentPlace() {
	try {
		const id = stores().SelectedChannelStore?.getChannelId()
		if (!id) return undefined
		const channel = stores().ChannelStore?.getChannel(id)
		if (!channel) return undefined
		return (channel.getGuildId?.() ?? channel.guild_id) || DMS
	} catch {
		return undefined
	}
}

export function guilds() {
	try {
		return Object.values(stores().GuildStore?.getGuilds() ?? {})
			.map(guild => ({ id: guild.id, name: guild.name }))
			.sort((a, b) => a.name.localeCompare(b.name))
	} catch {
		return []
	}
}

export const guildName = (id: string) => guilds().find(g => g.id === id)?.name

export const pendingReply = (channelId: string) => {
	try {
		return stores().PendingReplyStore?.getPendingReply(channelId)
	} catch {
		return undefined
	}
}

/** Who wrote the message you are replying to, and what it says, for the reply fill-ins. */
export function replyInfo(channelId: string): ReplyInfo | undefined {
	try {
		const { message, channel } = pendingReply(channelId) ?? {}
		const author = message?.author
		if (!message || !author?.id) return undefined
		const guildId = channel?.getGuildId?.() ?? channel?.guild_id
		const nick = guildId
			? stores().GuildMemberStore?.getNick(guildId, author.id)
			: undefined
		return {
			authorId: author.id,
			name:
				nick ||
				author.globalName ||
				author.global_name ||
				author.username ||
				'someone',
			text: message.content ?? '',
		}
	} catch {
		return undefined
	}
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Sends the messages one after the other, the way Discord sends typed ones (formatting, emojis,
 * @silent). The first answers `reply` when given.
 */
export async function send(
	channelId: string,
	contents: string[],
	reply?: PendingReply,
) {
	const actions = lookup<MessageActions>(
		'sendMessage',
		'getSendMessageOptionsForReply',
	)
	// parsePreprocessor: Discord's markdown module also has parse and unparse, but takes only text.
	const parser = lookup<Parser>('parse', 'unparse', 'parsePreprocessor')
	const channel = stores().ChannelStore?.getChannel(channelId)
	if (!actions || !parser || !channel)
		throw new Error("Discord's message sending was not found.")
	if (reply)
		lookup<ReplyActions>(
			'createPendingReply',
			'deletePendingReply',
		)?.deletePendingReply(channelId)
	for (const [index, content] of contents.entries()) {
		if (index) await wait(700)
		const options =
			index === 0 && reply ? actions.getSendMessageOptionsForReply(reply) : {}
		await actions.sendMessage(
			channelId,
			parser.parse(channel, content),
			true,
			options,
		)
	}
}

/** Discord's normal message draft. */
const CHANNEL_MESSAGE_DRAFT = 0
/** Discord's UploadPlatform.REACT_NATIVE. */
const REACT_NATIVE_UPLOAD = 0

type Dispatcher = { dispatch(event: object): unknown }

/** The photos as files picked in the chat bar, so Discord uploads them like any other. */
function attach(channelId: string, photos: ImageMedia[]) {
	if (!photos.length) return
	// The same item Discord builds for a photo from its own picker or cropper.
	const files = photos.map((photo, index) => {
		const uri = photo.path.startsWith('file://')
			? photo.path
			: `file://${photo.path}`
		return {
			id: `${Date.now()}${index}${Math.floor(Math.random() * 1e6)}`,
			uri,
			originalUri: uri,
			mimeType: photo.mime,
			width: photo.width,
			height: photo.height,
			filename: photo.name,
			platform: REACT_NATIVE_UPLOAD,
		}
	})
	const uploads = lookup<UploadActions>('addFiles', 'addFile')
	if (uploads) {
		uploads.addFiles({ channelId, draftType: CHANNEL_MESSAGE_DRAFT, files })
		return
	}
	// Its action module loads only once a file is picked in a chat: send its event directly.
	const flux = lookup<
		Dispatcher & { subscribe: unknown; unsubscribe: unknown }
	>('dispatch', 'subscribe', 'unsubscribe')
	if (!flux) throw new Error("Discord's file upload was not found.")
	flux.dispatch({
		type: 'UPLOAD_ATTACHMENT_ADD_FILES',
		channelId,
		files,
		draftType: CHANNEL_MESSAGE_DRAFT,
	})
}

/**
 * Puts the text and photos in the chat bar, then sends them with Discord's own send button
 * when `sendNow`, so the photos are uploaded the usual way (and a reply stays a reply).
 */
export function withPhotos(
	channelId: string,
	text: string,
	photos: ImageMedia[],
	sendNow: boolean,
	onFail: (reason: string) => void,
) {
	const inputs = lookup<ChatInputs>('getBestActiveInputForChannelId')
	if (!inputs) throw new Error("Discord's chat bar was not found.")
	setTimeout(() => {
		try {
			const input = inputs.getBestActiveInputForChannelId(channelId)
			input?.setText?.(text)
			attach(channelId, photos)
			if (!sendNow) {
				input?.focus?.()
				return
			}
			// Discord prepares picked files for a moment before they can be sent.
			setTimeout(() => {
				if (input?.handleSend) input.handleSend()
				else onFail('Tap send to post the photos.')
			}, 700)
		} catch (error) {
			onFail(error instanceof Error ? error.message : String(error))
		}
	}, 150)
}

export function toChatBar(channelId: string, text: string) {
	const inputs = lookup<ChatInputs>('getBestActiveInputForChannelId')
	if (!inputs) throw new Error("Discord's chat bar was not found.")
	setTimeout(() => {
		const input = inputs.getBestActiveInputForChannelId(channelId)
		input?.setText?.(text)
		input?.focus?.()
	}, 150)
}
