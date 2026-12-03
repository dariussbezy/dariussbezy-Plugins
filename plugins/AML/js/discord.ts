import { Dispatcher } from '@valenced/discord/common/flux'
import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import type { IgnoreScope } from './types'

type Named = { username?: string; globalName?: string; global_name?: string }

export type Channel = {
	id?: string
	guild_id?: string
	guildId?: string
	name?: string
	type?: number
	recipients?: string[]
}

export type RawMessage = {
	id?: string
	channel_id?: string
	channelId?: string
	guild_id?: string
	guildId?: string
	author?: { id?: string; username?: string; bot?: boolean }
	content?: string
	mentions?: (
		| string
		| { id?: string; username?: string; global_name?: string }
	)[]
	mentioned?: boolean
	mention_roles?: string[]
	mentionRoles?: string[]
	mention_everyone?: boolean
	mentionEveryone?: boolean
	message_reference?: { message_id?: string; channel_id?: string } | null
	messageReference?: { messageId?: string; channelId?: string } | null
	referenced_message?: { author?: { id?: string } } | null
	referencedMessage?: { author?: { id?: string } } | null
}

type AppStores = {
	ChannelStore: { getChannel(id: string): Channel | undefined }
	UserStore: {
		getCurrentUser(): { id: string } | undefined
		getUser(id: string): Named | undefined
	}
	GuildStore: { getGuild(id: string): { name?: string } | undefined }
	MessageStore: {
		getMessage(
			channelId: string,
			id: string,
		): (RawMessage & { state?: string; flags?: number }) | undefined
		getMessages(channelId: string): ChannelMessages | undefined
	}
	SelectedChannelStore: { getChannelId(): string | undefined }
}

type ChannelMessages = {
	length?: number
	ready?: boolean
	cached?: boolean
	loadingMore?: boolean
	hasMoreBefore?: boolean
	hasMoreAfter?: boolean
	toArray?(): RawMessage[]
}

const stores = () => Stores as unknown as Partial<AppStores>

/**
 * The messages Discord holds for a channel, as a page like LOAD_MESSAGES_SUCCESS: one unbroken run.
 * `fromServer` is false while they only come from the phone's cache.
 */
export function heldPage(channelId: string) {
	try {
		const bucket = stores().MessageStore?.getMessages(channelId)
		if (!bucket?.ready || bucket.loadingMore || !bucket.length) return
		const messages = bucket.toArray?.()
		if (!Array.isArray(messages) || !messages.length) return
		return {
			fromServer: bucket.cached === false,
			event: {
				type: 'LOAD_MESSAGES_SUCCESS',
				channelId,
				messages,
				hasMoreBefore: bucket.hasMoreBefore,
				hasMoreAfter: bucket.hasMoreAfter,
			},
		}
	} catch {
		return undefined
	}
}

export const getChannel = (id: string) => stores().ChannelStore?.getChannel(id)
export const getMessage = (channelId: string, id: string) =>
	stores().MessageStore?.getMessage(channelId, id)
export const getGuildName = (id: string) =>
	stores().GuildStore?.getGuild(id)?.name
export const getCurrentUserId = () => stores().UserStore?.getCurrentUser()?.id

const isDirect = (channel: Channel | undefined) =>
	channel?.type === 1 || channel?.type === 3

export function userName(id: string) {
	const user = stores().UserStore?.getUser(id)
	return user?.globalName ?? user?.global_name ?? user?.username
}

/** Whether Discord currently holds messages for this channel. */
export function isLoaded(channelId: string) {
	if (stores().SelectedChannelStore?.getChannelId() === channelId) return true
	const bucket = stores().MessageStore?.getMessages(channelId)
	return typeof bucket?.length === 'number' && bucket.length > 0
}

/** A display name for something that can be ignored: user, DM, channel or server. */
export function describeTarget(id: string, requested?: IgnoreScope) {
	const channel = getChannel(id)
	const guildName = getGuildName(id)
	const user = userName(id)
	const scope =
		requested ??
		(channel
			? isDirect(channel)
				? 'DM'
				: 'channel'
			: guildName
				? 'server'
				: user
					? 'user'
					: undefined)
	const recipients = channel?.recipients
		?.map(userName)
		.filter(Boolean)
		.join(', ')
	const name =
		scope === 'DM'
			? (channel?.name ?? recipients)
			: scope === 'channel'
				? channel?.name
				: scope === 'server'
					? guildName
					: user
	return { scope, name }
}

type Router = {
	transitionTo(...args: unknown[]): void
	transitionToGuild(
		guildId: string,
		channelId: string,
		messageId?: string,
		options?: { openChannel?: boolean },
	): void
}

type MessageActions = {
	fetchMessages(options: unknown): unknown
	jumpToMessage(options: {
		channelId: string
		messageId: string
		flash?: boolean
		jumpType?: string
	}): void
}

type LoadedMessages = {
	jumpTargetId?: string | null
	ready?: boolean
	loadingMore?: boolean
	has?(id: string): boolean
}

const JUMP_STEP = 400
/** About 20 seconds of checking: long enough for a slow load of old messages. */
const JUMP_TRIES = 50
/** Discord's jump is asked again at most this many times. */
const JUMP_MAX = 8
/** How long the message must stay the jump target before the check stops. */
const JUMP_STABLE_MS = 2000
let jumpTimer: ReturnType<typeof setTimeout> | undefined

/** Discord's own message route (notifications, message links): right server for threads too. */
type Routing = {
	transitionToMessage(
		channelId: string,
		messageId: string,
		options?: Record<string, unknown>,
	): void
	transitionToStaticChannelRoute(...args: unknown[]): void
}
const routing = () =>
	lookupModule(
		withProps<Routing>('transitionToMessage', 'transitionToStaticChannelRoute'),
	)[0]

const messageActions = () =>
	lookupModule(withProps<MessageActions>('jumpToMessage', 'fetchMessages'))[0]

const loadedIn = (channelId: string) =>
	(
		stores().MessageStore as unknown as
			| { getMessages?(id: string): LoadedMessages | undefined }
			| undefined
	)?.getMessages?.(channelId)

/** The chat is loaded and settled, but this message is not in it. */
const isMissing = (channelId: string, messageId: string) => {
	const loaded = loadedIn(channelId)
	return (
		!!loaded &&
		loaded.ready !== false &&
		!loaded.loadingMore &&
		loaded.has?.(messageId) === false
	)
}

type RestApi = {
	getAPIBaseURL(): string
	get(options: {
		url: string
		query?: Record<string, unknown>
	}): Promise<{ body?: unknown }>
}
const restApi = () =>
	lookupModule(withProps<RestApi>('getAPIBaseURL', 'get'))[0]

/** Messages Discord asks for around a message it jumps to. */
const PAGE = 50

/**
 * Discord jumps inside the messages it already holds without asking the server, so a deleted
 * message that left them is never put back. This loads the page around it from the server, as
 * Discord does for a message it does not hold, and the logger adds the deleted message to it.
 */
async function loadAround(channelId: string, messageId: string) {
	const api = restApi()
	if (typeof api?.get !== 'function') return
	const requestStartTime = Date.now()
	const { body } = await api.get({
		url: `/channels/${channelId}/messages`,
		query: { around: messageId, limit: PAGE },
	})
	if (!Array.isArray(body)) return
	const messages = body as { id?: string }[]
	const ids = [
		...new Set([
			messageId,
			...messages.flatMap(message =>
				typeof message?.id === 'string' ? [message.id] : [],
			),
		]),
	]
		.filter(id => /^\d+$/.test(id))
		.sort((a, b) =>
			BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
		)
	// Discord's own guess of whether the page reaches the first or newest message.
	const at = ids.indexOf(messageId)
	const half = Math.floor(PAGE / 2)
	const channel = getChannel(channelId) as
		| (Channel & { lastMessageId?: string; last_message_id?: string })
		| undefined
	const newest = channel?.lastMessageId ?? channel?.last_message_id
	Dispatcher.dispatch({
		type: 'LOAD_MESSAGES_SUCCESS',
		channelId,
		messages,
		isBefore: false,
		isAfter: false,
		hasMoreBefore: at >= half + (PAGE % 2) - 1,
		hasMoreAfter: messages.length - at >= half && messages[0]?.id !== newest,
		limit: PAGE,
		jump: { messageId, flash: true, jumpType: 'ANIMATED' },
		isStale: false,
		requestStartTime,
	} as never)
}

const isLanded = (channelId: string, messageId: string) => {
	const loaded = loadedIn(channelId)
	if (!loaded || loaded.ready === false || loaded.loadingMore) return false
	if (!loaded.has?.(messageId)) return false
	return 'jumpTargetId' in loaded ? loaded.jumpTargetId === messageId : true
}

/**
 * Opens a message in its chat. The guild always comes from the channel itself:
 * a guild id saved with the message can be empty or stale and would otherwise
 * open the right message id inside the wrong place.
 * The channel is opened first and Discord's own jump runs once it is showing, repeated until the
 * message is loaded and is the jump target, so old messages land exactly too.
 * @returns false when the channel or Discord's router is unavailable.
 */
export function jumpToMessage(channelId: string, messageId: string) {
	const channel = getChannel(channelId)
	const [router] = lookupModule(
		withProps<Router>('transitionToGuild', 'transitionTo'),
	)
	if (!channel || typeof router?.transitionToGuild !== 'function') return false
	const guildId = isDirect(channel)
		? '@me'
		: (channel.guild_id ?? channel.guildId ?? '@me')
	const jump = () =>
		messageActions()?.jumpToMessage({
			channelId,
			messageId,
			flash: true,
			jumpType: 'ANIMATED',
		})
	// Discord's own route carries the message, so its chat screen jumps natively, as it does for a
	// notification. The check below repeats Discord's jump only if the message did not load.
	const route = routing()
	if (typeof route?.transitionToMessage === 'function')
		route.transitionToMessage(channelId, messageId)
	else
		router.transitionToGuild(guildId, channelId, messageId, {
			openChannel: true,
		})
	if (!messageActions()) return true
	clearTimeout(jumpTimer)
	let tries = 0
	let jumps = 0
	let fetched = false
	let landedSince = 0
	let lastJump = Date.now()
	const next = () => {
		jumpTimer = setTimeout(() => {
			tries++
			const selected = (
				stores().SelectedChannelStore as unknown as
					| { getChannelId(): string | null | undefined }
					| undefined
			)?.getChannelId()
			if (selected === channelId) {
				if (isLanded(channelId, messageId)) {
					// Stop only once it stays put: a late load of the latest messages can still move it.
					landedSince ||= Date.now()
					if (Date.now() - landedSince >= JUMP_STABLE_MS) return
				} else {
					landedSince = 0
					// Older messages take longer to fetch, so each new try waits a little more.
					if (
						jumps < JUMP_MAX &&
						Date.now() - lastJump >= JUMP_STEP * (3 + jumps)
					) {
						if (!fetched && isMissing(channelId, messageId)) {
							fetched = true
							void loadAround(channelId, messageId).catch(() => jump())
						} else jump()
						lastJump = Date.now()
						jumps++
					}
				}
			}
			if (tries < JUMP_TRIES) next()
		}, JUMP_STEP)
	}
	next()
	return true
}

type GuildInfo = { id: string; name: string; icon?: { uri: string } }

type RawGuild = {
	id?: string
	name?: string
	icon?: string | null
	getIconURL?(size?: number): string | number | undefined
}

/** Every server the user is in, sorted by name, with its icon when it has one. */
export function listGuilds(size = 64): GuildInfo[] {
	const store = stores().GuildStore as unknown as
		| { getGuilds?(): Record<string, RawGuild> }
		| undefined
	const guilds: GuildInfo[] = []
	for (const guild of Object.values(store?.getGuilds?.() ?? {})) {
		if (!guild?.id) continue
		let uri: string | undefined
		try {
			const url = guild.getIconURL?.(size)
			if (typeof url === 'string') uri = url
		} catch {
			// Fall back to the CDN address below.
		}
		if (!uri && guild.icon)
			uri = `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=${size}`
		guilds.push({
			id: guild.id,
			name: guild.name ?? guild.id,
			icon: uri ? { uri } : undefined,
		})
	}
	return guilds.sort((a, b) => a.name.localeCompare(b.name))
}
