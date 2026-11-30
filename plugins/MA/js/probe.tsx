import { Stores } from '@valenced/discord/flux'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { lookupModule } from '@valenced/modules/finders'
import { withDependencies, withProps } from '@valenced/modules/finders/filters'
import { Component, isValidElement, useEffect, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'

/**
 * Finds every button of the long-press menu without opening it. Discord's own
 * showLongPressMessageActionSheet is called for real (or copied) messages of each kind. Every plugin
 * adds its rows as usual, Discord builds the final sheet and dispatches SHOW_ACTION_SHEET, and
 * Message Actions takes that sheet out of the dispatch instead of letting it open (see index.tsx).
 */

/** Marks a probe in the sheet's props; its value receives the final sheet component and props. */
export const ProbeKey = '__messageActionsProbe'

/**
 * Other plugins can offer messages whose menu has extra buttons (for example a logged deleted message)
 * by adding a function to this set. Each returns `{ label, channelId, messageId }` items.
 */
export const SampleProvidersKey = '__messageActionsSamples'

type SheetComponent = (props: object) => ReactNode
type SheetElement = ReactElement<{ children?: ReactNode }>
type User = { id?: string; bot?: boolean }
type Message = {
	id: string
	channel_id?: string
	content?: unknown
	flags?: number
	author?: User
	attachments?: { content_type?: string; filename?: string }[]
	embeds?: unknown[]
	poll?: unknown
	pinned?: boolean
	stickerItems?: unknown[]
	messageReference?: unknown
	messageSnapshots?: unknown[]
}
type Channel = {
	id: string
	guild_id?: string | null
	type?: number
	isPrivate?(): boolean
}
export type Sample = { label: string; message: Message; channel: Channel }
type Offered = { label: string; channelId: string; messageId: string }

const VoiceFlag = 1 << 13
const SheetPath =
	'modules/messages/native/long_press/showLongPressMessageActionSheet.tsx'

type Show = (props: object) => void
/** Never trust the finder's saved miss from an earlier run. */
const Fresh = { cached: false } as const
let found: Show | undefined

/**
 * Discord's showLongPressMessageActionSheet. Its module is only loaded once a chat needs it, so when
 * it is not loaded yet it is loaded here: it is the module that depends on the action sheet module and
 * on the sheet itself (the module right after it), and loading it only defines the function.
 */
function show(): Show | undefined {
	if (found) return found
	type Module = { showLongPressMessageActionSheet?: Show }
	const pick = (module: Module | undefined) =>
		typeof module?.showLongPressMessageActionSheet === 'function'
			? (found = module.showLongPressMessageActionSheet)
			: undefined
	try {
		const loaded =
			pick(lookupModuleWithImportedPath<Module>(SheetPath)[0]) ??
			pick(
				lookupModule(
					withProps<Module>('showLongPressMessageActionSheet'),
					Fresh,
				)[0] as Module | undefined,
			)
		if (loaded) return loaded
		const sheetsId = lookupModule(
			withProps('openLazy', 'hideActionSheet', 'hideAllActionSheets'),
			Fresh,
		)[1]
		if (sheetsId == null) return undefined
		const { relative } = withDependencies
		return pick(
			lookupModule(
				withProps<Module>('showLongPressMessageActionSheet').and(
					withDependencies([sheetsId, relative(1), null, 2]),
				),
				{ cached: false, initialize: true },
			)[0] as Module | undefined,
		)
	} catch {
		return undefined
	}
}

/** True while the plugin runs, since only then is the sheet stopped before it opens. */
export const probeState = { live: false }

export const canProbe = () => probeState.live && typeof show() === 'function'

type ChannelStore = {
	getChannel(id: string): Channel | undefined
	getSortedPrivateChannels?(): Channel[]
	getMutableGuildChannelsForGuild?(id: string): Record<string, Channel>
}
const stores = Stores as unknown as {
	ChannelStore?: ChannelStore
	SelectedChannelStore?: { getChannelId(): string | null | undefined }
	SelectedGuildStore?: { getGuildId(): string | null | undefined }
	UserStore?: { getCurrentUser(): User | undefined }
	MessageStore?: {
		getMessages?(id: string): { toArray?(): Message[] } | undefined
	}
}

const messagesOf = (channelId: string): Message[] => {
	try {
		return stores.MessageStore?.getMessages?.(channelId)?.toArray?.() ?? []
	} catch {
		return []
	}
}

const isDm = (channel: Channel) => {
	try {
		return channel.isPrivate?.() ?? !channel.guild_id
	} catch {
		return !channel.guild_id
	}
}

/** Channels whose messages may be loaded: the open one, DMs and the open server's channels. */
function knownChannels(): Channel[] {
	const ids = new Set<string>()
	const out: Channel[] = []
	const add = (channel: Channel | undefined) => {
		if (channel?.id && !ids.has(channel.id)) {
			ids.add(channel.id)
			out.push(channel)
		}
	}
	const store = stores.ChannelStore
	const selected = stores.SelectedChannelStore?.getChannelId()
	if (selected) add(store?.getChannel(selected))
	for (const channel of store?.getSortedPrivateChannels?.() ?? []) add(channel)
	const guild = stores.SelectedGuildStore?.getGuildId()
	if (guild)
		for (const channel of Object.values(
			store?.getMutableGuildChannelsForGuild?.(guild) ?? {},
		))
			add(channel)
	return out.slice(0, 120)
}

/**
 * A copy of a message with some fields changed. Fields are defined on the copy, so they also replace
 * values the original only exposes through getters. Only used to build a menu that is never shown.
 */
function variant<T extends object>(
	base: T,
	fields: Record<string, unknown>,
): T {
	const copy = Object.create(Object.getPrototypeOf(base)) as T
	for (const key of Reflect.ownKeys(base)) {
		const descriptor = Object.getOwnPropertyDescriptor(base, key)
		if (descriptor) Object.defineProperty(copy, key, descriptor)
	}
	for (const [key, value] of Object.entries(fields))
		Object.defineProperty(copy, key, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		})
	return copy
}

const file = (name: string, type: string, extra: object = {}) => {
	const url = `https://cdn.discordapp.com/attachments/0/0/${name}`
	return {
		id: '0',
		filename: name,
		content_type: type,
		size: 1024,
		url,
		proxy_url: url,
		...extra,
	}
}

type Kind = {
	label: string
	test(message: Message, me: string | undefined): boolean
	/** Fields that turn any message into this kind, when no real one is loaded. */
	make?(message: Message, me: User | undefined): Record<string, unknown> | null
}

const Kinds: Kind[] = [
	{
		label: 'voice message',
		test: m => ((m.flags ?? 0) & VoiceFlag) !== 0,
		make: m => ({
			flags: (m.flags ?? 0) | VoiceFlag,
			attachments: [
				file('voice-message.ogg', 'audio/ogg', {
					duration_secs: 3,
					waveform: 'AAAAAAAAAAAA',
				}),
			],
		}),
	},
	{
		label: 'image',
		test: m => !!m.attachments?.some(a => a.content_type?.startsWith('image/')),
		make: () => ({
			attachments: [file('image.png', 'image/png', { width: 64, height: 64 })],
		}),
	},
	{
		label: 'video',
		test: m => !!m.attachments?.some(a => a.content_type?.startsWith('video/')),
		make: () => ({
			attachments: [file('video.mp4', 'video/mp4', { width: 64, height: 64 })],
		}),
	},
	{
		label: 'file',
		test: m =>
			!!m.attachments?.some(
				a => !/^(image|video|audio)\//.test(a.content_type ?? ''),
			),
		make: () => ({ attachments: [file('file.pdf', 'application/pdf')] }),
	},
	{ label: 'link', test: m => !!m.embeds?.length },
	{ label: 'poll', test: m => !!m.poll },
	{
		label: 'sticker',
		test: m => !!m.stickerItems?.length,
		make: () => ({
			stickerItems: [{ id: '0', name: 'sticker', format_type: 1 }],
		}),
	},
	{
		label: 'pinned message',
		test: m => !!m.pinned,
		make: () => ({ pinned: true }),
	},
	{
		label: 'reply',
		test: m => !!m.messageReference,
		make: m => ({
			messageReference: { message_id: m.id, channel_id: m.channel_id },
		}),
	},
	{ label: 'forwarded message', test: m => !!m.messageSnapshots?.length },
	{
		label: 'bot message',
		test: m => !!m.author?.bot,
		make: m => (m.author ? { author: variant(m.author, { bot: true }) } : null),
	},
]

/** Messages offered by other plugins (see SampleProvidersKey). */
function offered(): Offered[] {
	const providers = (globalThis as Record<string, unknown>)[
		SampleProvidersKey
	] as Set<() => Offered[]> | undefined
	const out: Offered[] = []
	for (const provider of providers ?? [])
		try {
			out.push(...provider())
		} catch {}
	return out
}

/**
 * One message for each case that shows different buttons: yours and someone else's in a DM and in a
 * server, and each kind of content. Real loaded messages come first; a missing kind is made from a
 * copy of a loaded message, so buttons other plugins only add to that kind are found too.
 */
export function findSamples(): Sample[] {
	const me = stores.UserStore?.getCurrentUser()
	const channels = knownChannels()
	const byId = new Map(channels.map(channel => [channel.id, channel]))
	const samples = new Map<string, Sample>()
	const real = new Map<string, Sample>()
	let mine: Sample | undefined
	let theirs: Sample | undefined
	let anyone: Sample | undefined

	for (const channel of channels) {
		for (const message of messagesOf(channel.id)) {
			const sample = { label: '', message, channel }
			anyone ??= sample
			if (message.author?.id === me?.id) mine ??= sample
			else if (!message.author?.bot) theirs ??= sample
			for (const kind of Kinds)
				if (!real.has(kind.label) && kind.test(message, me?.id))
					real.set(kind.label, { ...sample, label: kind.label })
		}
		if (real.size === Kinds.length && mine && theirs) break
	}
	if (!anyone) return []

	const dm = channels.find(isDm)
	const server = channels.find(channel => !isDm(channel) && channel.type === 0)
	const place = (base: Sample, channel: Channel | undefined, label: string) => {
		if (!channel) return
		samples.set(label, {
			label,
			channel,
			message:
				base.channel.id === channel.id
					? base.message
					: variant(base.message, { channel_id: channel.id }),
		})
	}
	const own =
		mine ??
		(me
			? { ...anyone, message: variant(anyone.message, { author: me }) }
			: undefined)
	if (own) {
		place(own, dm, 'your message in a DM')
		place(own, server, 'your message in a server')
	}
	if (theirs) {
		place(theirs, dm, 'someone else’s message in a DM')
		place(theirs, server, 'someone else’s message in a server')
	}

	const base = theirs ?? anyone
	for (const kind of Kinds) {
		const sample = real.get(kind.label)
		if (sample) {
			samples.set(kind.label, sample)
			continue
		}
		const fields = kind.make?.(base.message, me)
		if (fields)
			samples.set(kind.label, {
				label: kind.label,
				channel: base.channel,
				message: variant(base.message, fields),
			})
	}

	for (const { label, channelId, messageId } of offered()) {
		const channel =
			byId.get(channelId) ?? stores.ChannelStore?.getChannel(channelId)
		if (!channel || samples.has(label)) continue
		samples.set(label, {
			label,
			channel,
			message: variant(base.message, { id: messageId, channel_id: channelId }),
		})
	}
	return [...samples.values()]
}

type Probed = { Sheet: SheetComponent; props: object }

/** Asks Discord for the sheet of one message; resolves to the final sheet with every plugin's rows. */
export function requestSheet(sample: Sample): Promise<Probed | null> {
	return new Promise(resolve => {
		const timer = setTimeout(() => resolve(null), 5000)
		try {
			const ask = show()
			if (!ask) throw new Error('no sheet')
			ask({
				message: sample.message,
				channel: sample.channel,
				disableHapticOnOpen: true,
				[ProbeKey]: (Sheet: unknown, props: object) => {
					clearTimeout(timer)
					resolve(
						typeof Sheet === 'function'
							? { Sheet: Sheet as SheetComponent, props }
							: null,
					)
				},
			})
		} catch {
			clearTimeout(timer)
			resolve(null)
		}
	})
}

const nameOf = (type: unknown) =>
	(type as { displayName?: string; name?: string } | null)?.displayName ??
	(type as { name?: string } | null)?.name

function findSheet(node: ReactNode, depth = 0): SheetElement | null {
	if (depth > 12) return null
	if (Array.isArray(node)) {
		for (const child of node) {
			const sheet = findSheet(child, depth + 1)
			if (sheet) return sheet
		}
		return null
	}
	if (!isValidElement<{ children?: ReactNode }>(node)) return null
	if (nameOf(node.type) === 'ActionSheet') return node
	return findSheet(node.props.children, depth + 1)
}

/** Thrown by Reader once it has the sheet, so the render is never committed and no effect runs. */
class Read {
	constructor(readonly sheet: SheetElement | null) {}
}

class Boundary extends Component<{
	children: ReactNode
	onRead(sheet: SheetElement | null): void
}> {
	state = { done: false }
	static getDerivedStateFromError() {
		return { done: true }
	}
	componentDidCatch(error: unknown) {
		this.props.onRead(error instanceof Read ? error.sheet : null)
	}
	render() {
		return this.state.done ? null : this.props.children
	}
}

/**
 * Runs the sheet's render inside this hidden component (so its hooks have the app's contexts) and
 * stops before anything is committed: nothing is drawn, opened or tracked. Wrappers that return an
 * element instead of calling the sheet are followed a few levels down.
 */
function Reader({ Sheet, props }: Probed): ReactNode {
	let tree: ReactNode = Sheet(props)
	for (let depth = 0; depth < 4; depth++) {
		if (!isValidElement(tree) || typeof tree.type !== 'function') break
		if (nameOf(tree.type) === 'ActionSheet') break
		tree = (tree.type as SheetComponent)(tree.props as object)
	}
	throw new Read(findSheet(tree))
}

/**
 * Scans the samples one by one and reports each sheet. custom: an invisible host, since reading the
 * sheet must not open it.
 */
export function Scanner({
	samples,
	onSheet,
	onDone,
}: {
	samples: Sample[]
	onSheet(sheet: SheetElement): void
	onDone(scanned: string[]): void
}) {
	const [index, setIndex] = useState(0)
	const [current, setCurrent] = useState<Probed | null>(null)
	const [scanned, setScanned] = useState<string[]>([])

	// biome-ignore lint/correctness/useExhaustiveDependencies: one request per sample index
	useEffect(() => {
		if (index >= samples.length) {
			onDone(scanned)
			return
		}
		let alive = true
		setCurrent(null)
		void requestSheet(samples[index]).then(probed => {
			if (!alive) return
			if (probed) setCurrent(probed)
			else setIndex(value => value + 1)
		})
		return () => {
			alive = false
		}
	}, [index])

	if (!current) return null
	return (
		<Boundary
			key={index}
			onRead={sheet => {
				if (sheet) {
					onSheet(sheet)
					setScanned(list => [...list, samples[index].label])
				}
				setCurrent(null)
				setIndex(value => value + 1)
			}}
		>
			<Reader Sheet={current.Sheet} props={current.props} />
		</Boundary>
	)
}
