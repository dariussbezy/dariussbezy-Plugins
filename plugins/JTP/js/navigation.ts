import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { isSnowflake } from './logic'

interface Router {
	transitionTo(path: string): void
	transitionToGuild(
		guildId: string,
		channelId?: string,
		messageId?: string,
		options?: { openChannel?: boolean },
	): void
}

interface MessageActions {
	fetchMessages(options: unknown): unknown
	jumpToMessage(options: {
		channelId: string
		messageId: string
		flash?: boolean
		jumpType?: string
	}): void
}

interface Channel {
	id: string
	guild_id?: string | null
}

interface LoadedMessages {
	jumpTargetId?: string | null
	ready?: boolean
	loadingMore?: boolean
	has?(id: string): boolean
}

export const SHEET_KEY = 'dariuss.jump-to-ping'
const SHEET_CLOSE_DELAY = 220

const timers = new Set<ReturnType<typeof setTimeout>>()

const channelStore = () =>
	Stores.ChannelStore as unknown as
		| { getChannel(id: string): Channel | undefined }
		| undefined
const selectedChannelStore = () =>
	Stores.SelectedChannelStore as unknown as
		| { getChannelId(): string | null | undefined }
		| undefined

const messageStore = () =>
	Stores.MessageStore as unknown as
		| { getMessages?(id: string): LoadedMessages | undefined }
		| undefined

/** How often, and how long, the chat is checked after a jump. */
const CHECK_EVERY = 500
const CHECK_FOR = 10_000
/** Discord's own jump gets this long before it is asked again. */
const GRACE = 2500

/** Discord's own message route (notifications, message links): right server for threads too. */
interface Routing {
	transitionToMessage(
		channelId: string,
		messageId: string,
		options?: Record<string, unknown>,
	): void
	transitionToStaticChannelRoute(...args: unknown[]): void
}
const findRouting = () =>
	lookupModule(
		withProps<Routing>('transitionToMessage', 'transitionToStaticChannelRoute'),
	)[0]

const findActions = () =>
	lookupModule(withProps<MessageActions>('jumpToMessage', 'fetchMessages'))[0]

/** Discord's own jump: loads the message window around the target, then scrolls and flashes. */
function discordJump(channelId: string, messageId: string) {
	findActions()?.jumpToMessage({
		channelId,
		messageId,
		flash: true,
		jumpType: 'ANIMATED',
	})
}

/** The chat settled without the message: Discord's jump did not reach it. */
function missing(channelId: string, messageId: string) {
	const loaded = messageStore()?.getMessages?.(channelId)
	return (
		!!loaded &&
		loaded.ready !== false &&
		!loaded.loadingMore &&
		loaded.has?.(messageId) === false
	)
}

/**
 * Discord's route jumps by itself, the way a notification does, and nothing must jump again after
 * it: Discord clears its jump target once it got there, and a second jump reloads the chat. Only
 * when the chat settled without the message is Discord's jump asked again, once.
 */
function watchJump(channelId: string, messageId: string) {
	const started = Date.now()
	const check = () => {
		const timer = setTimeout(() => {
			timers.delete(timer)
			const waited = Date.now() - started
			if (
				selectedChannelStore()?.getChannelId() === channelId &&
				waited >= GRACE &&
				missing(channelId, messageId)
			) {
				discordJump(channelId, messageId)
				return
			}
			if (waited < CHECK_FOR) check()
		}, CHECK_EVERY)
		timers.add(timer)
	}
	check()
}

/**
 * Navigates to a channel, optionally to a specific message.
 *
 * The guild always comes from the channel itself (never from a cached row), DMs
 * use `@me`, and the message id is only used when it is a valid snowflake.
 */
function navigate(channelId: string, messageId?: string) {
	const channel = channelStore()?.getChannel(channelId)
	if (!channel) throw new Error('The target channel is no longer available')
	const target = isSnowflake(messageId) ? messageId : undefined

	const [router] = lookupModule(
		withProps<Router>('transitionToGuild', 'transitionTo'),
	)
	if (!router) throw new Error('Discord channel routing is unavailable')
	// The channel is always routed to (the chat can be hidden behind the channel list even when it is
	// the selected one). A message goes through Discord's own route, the one its notifications use,
	// so the chat jumps natively.
	const routing = findRouting()
	if (target && typeof routing?.transitionToMessage === 'function')
		routing.transitionToMessage(channelId, target)
	else
		router.transitionToGuild(channel.guild_id || '@me', channelId, target, {
			openChannel: true,
		})
	if (target && findActions()) watchJump(channelId, target)
}

/** Closes the ping sheet first so its dismissal cannot swallow the navigation. */
export function closeSheetAndNavigate(
	channelId: string,
	messageId: string | undefined,
	onError: (error: unknown) => void,
) {
	ActionSheetActionCreators.hideActionSheet(SHEET_KEY)
	const timer = setTimeout(() => {
		timers.delete(timer)
		try {
			navigate(channelId, messageId)
		} catch (error) {
			onError(error)
		}
	}, SHEET_CLOSE_DELAY)
	timers.add(timer)
}

export function cancelNavigation() {
	for (const timer of timers) clearTimeout(timer)
	timers.clear()
}
