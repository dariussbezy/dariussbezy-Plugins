/** How a command with several messages uses them. */
export type Mode = 'random' | 'all'
/** Send right away, or put the text in the chat bar to edit first. */
export type Action = 'send' | 'chatbar'

/** Means "direct messages and group chats" in `Preset.places`. */
export const DMS = 'dms'

export interface Preset {
	/** Stable key, not shown. */
	key: string
	/** The command name typed after the slash. */
	name: string
	description: string
	/** Only for sorting the settings list. */
	group: string
	/** Sent as typed: Discord formatting, links and the fill-ins all work. At least one. */
	messages: string[]
	mode: Mode
	action: Action
	/** Answer the message you are replying to (Discord's reply bar), if there is one. */
	reply: boolean
	enabled: boolean
	/** Send without notifying the people in the chat (like Discord's @silent). */
	silent: boolean
	/** Name of the box for a plain {input}. */
	inputName: string
	/** Option names that must be filled in. */
	required: string[]
	/** Server ids (and DMS) where the command shows; empty = everywhere. */
	places: string[]
	/** GIFs and photos sent with the text. */
	media: Media[]
	/** Send every GIF and photo, or one of them at random. */
	mediaMode: Mode
}

/** A GIF from Discord's GIF picker: sent as its link, which Discord shows as the GIF. */
export interface GifMedia {
	kind: 'gif'
	/** What gets sent. */
	url: string
	/** A picture of it for the settings (may be a video for some GIFs). */
	preview: string
	width?: number
	height?: number
}

/** A photo from the gallery, copied into this plugin's folder so it stays available. */
export interface ImageMedia {
	kind: 'image'
	/** Full path of the copy. */
	path: string
	name: string
	mime: string
	width?: number
	height?: number
}

export type Media = GifMedia | ImageMedia

export interface Settings {
	presets: Preset[]
}

export const newKey = () =>
	`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export const blankPreset = (group = ''): Preset => ({
	key: newKey(),
	name: '',
	description: '',
	group,
	messages: [''],
	mode: 'random',
	action: 'send',
	reply: true,
	enabled: true,
	silent: false,
	inputName: 'text',
	required: [],
	places: [],
	media: [],
	mediaMode: 'all',
})

export const DefaultSettings: Settings = { presets: [] }

/** The /links example that versions before 1.3.0 added; dropped while nobody changed it. */
const OLD_EXAMPLE =
	'**My links**\n- [GitHub](https://github.com)\n- [Discord](https://discord.com)\n{input}'
const untouchedExample = (preset: Preset) =>
	preset.key === 'example' &&
	preset.name === 'links' &&
	preset.messages.length === 1 &&
	preset.messages[0] === OLD_EXAMPLE &&
	!preset.media.length

type Stored = Partial<Preset> & { message?: string; inputRequired?: boolean }

/** Fills what older versions did not save (1.0.0 had one `message`). */
export function normalize(raw: Stored): Preset {
	const base = blankPreset(raw.group ?? '')
	const messages = Array.isArray(raw.messages)
		? raw.messages.filter(item => typeof item === 'string')
		: typeof raw.message === 'string'
			? [raw.message]
			: []
	const preset: Preset & Stored = {
		...base,
		...raw,
		key: raw.key || base.key,
		messages: messages.length ? messages : [''],
		required: Array.isArray(raw.required) ? raw.required : [],
		places: Array.isArray(raw.places) ? raw.places : [],
		media: Array.isArray(raw.media)
			? raw.media.filter(
					item =>
						(item?.kind === 'gif' && typeof item.url === 'string') ||
						(item?.kind === 'image' && typeof item.path === 'string'),
				)
			: [],
		mediaMode: raw.mediaMode === 'random' ? 'random' : 'all',
	}
	if (raw.inputRequired && !Array.isArray(raw.required))
		preset.required = [cleanName(preset.inputName) || 'text']
	const { message: _message, inputRequired: _required, ...clean } = preset
	return clean
}

export const presetsOf = (settings: Partial<Settings> | undefined) =>
	(Array.isArray(settings?.presets)
		? settings.presets
		: DefaultSettings.presets
	)
		.map(normalize)
		.filter(preset => !untouchedExample(preset))

/** Discord's rule for command names: lowercase letters, numbers, - and _, up to 32. */
export const cleanName = (name: string) =>
	name
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '-')
		.replace(/[^\p{L}\p{N}_-]/gu, '')
		.slice(0, 32)

export interface Field {
	kind: 'text' | 'user'
	/** Option name shown in Discord. */
	name: string
	/** The fill-in as written, lowercased: `input`, `input:reason`, `user`, `user:target`. */
	token: string
}

const FIELD = /\{(input|user)(?::([^}]*))?\}/gi

/** The fill-in for one more box of this kind, named so it is not one the messages already use. */
export function nextField(kind: 'input' | 'user', messages: string[]) {
	const used = new Set(
		fieldsOf({ messages, inputName: '' }).map(field => field.token),
	)
	if (!used.has(kind)) return `{${kind}}`
	const base = kind === 'user' ? 'member' : 'text'
	let n = 2
	while (used.has(`${kind}:${base}-${n}`)) n++
	return `{${kind}:${base}-${n}}`
}

/** Renames a box: its fill-in in every message gets the new name. */
export function renameField(messages: string[], token: string, name: string) {
	const kind = token.split(':')[0]
	return messages.map(message =>
		message.replace(FIELD, (whole, found: string, label?: string) => {
			const key = `${found.toLowerCase()}${label?.trim() ? `:${label.trim().toLowerCase()}` : ''}`
			return key === token ? `{${kind}:${name}}` : whole
		}),
	)
}

/** The boxes the command asks for, from the fill-ins in its messages, in order. */
export function fieldsOf(preset: Pick<Preset, 'messages' | 'inputName'>) {
	const fields: Field[] = []
	const tokens = new Set<string>()
	const names = new Set<string>()
	for (const message of preset.messages)
		for (const match of message.replace(/\\\{/g, '').matchAll(FIELD)) {
			const kind = match[1].toLowerCase() === 'user' ? 'user' : 'text'
			const label = match[2]?.trim() ?? ''
			const token = `${match[1].toLowerCase()}${label ? `:${label.toLowerCase()}` : ''}`
			if (tokens.has(token)) continue
			tokens.add(token)
			let name =
				cleanName(label) ||
				(kind === 'user' ? 'user' : cleanName(preset.inputName) || 'text')
			// Two boxes cannot share a name.
			for (let n = 2; names.has(name); n++) name = `${name.slice(0, 29)}-${n}`
			names.add(name)
			fields.push({ kind, name, token })
		}
	return fields
}

export interface FillContext {
	/** Value per field token (`input:reason`): text, or a user id for user fields. */
	values?: Record<string, string | undefined>
	userId?: string
	username?: string
	channelId?: string
	/** The message you are replying to (Discord's reply bar), if any. */
	reply?: ReplyInfo
}

export interface ReplyInfo {
	authorId: string
	/** The name shown in the chat: server nickname, display name or username. */
	name: string
	text: string
}

/** Most characters of the replied message a fill-in puts in. */
const REPLY_TEXT = 100

/** The replied message as one short line. */
function snippet(text: string) {
	const line = text.replace(/\s+/g, ' ').trim()
	return line.length > REPLY_TEXT
		? `${line.slice(0, REPLY_TEXT - 1).trimEnd()}…`
		: line
}

const two = (n: number) => String(n).padStart(2, '0')
/** Stands for an escaped brace while the fill-ins are replaced. */
const KEEP = String.fromCharCode(0xe000)

/** Replaces the fill-ins; `\{` keeps a brace as typed. */
export function fill(message: string, context: FillContext) {
	const now = new Date()
	return message
		.replace(/\\\{/g, KEEP)
		.replace(
			/\{([a-z]+)(?::([^}]*))?\}/gi,
			(whole, name: string, arg?: string) => {
				const key = name.toLowerCase()
				const token = `${key}${arg?.trim() ? `:${arg.trim().toLowerCase()}` : ''}`
				switch (key) {
					case 'input':
						return context.values?.[token] ?? ''
					case 'user': {
						const id = context.values?.[token]
						return id ? `<@${id}>` : ''
					}
					case 'me':
						return context.userId ? `<@${context.userId}>` : whole
					case 'username':
						return context.username ?? whole
					case 'channel':
						return context.channelId ? `<#${context.channelId}>` : whole
					case 'replyto':
						return context.reply ? `<@${context.reply.authorId}>` : ''
					case 'replyname':
						return context.reply?.name ?? ''
					case 'replytext':
						return context.reply ? snippet(context.reply.text) : ''
					case 'date':
						return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
					case 'time':
						return `${two(now.getHours())}:${two(now.getMinutes())}`
					case 'timestamp':
						return `<t:${Math.floor(now.getTime() / 1000)}:${arg?.trim() || 'f'}>`
					case 'random': {
						const choices = (arg ?? '').split('|')
						return choices[Math.floor(Math.random() * choices.length)] ?? ''
					}
					default:
						return whole
				}
			},
		)
		.replace(new RegExp(KEEP, 'g'), '{')
		.trim()
}

/** The messages a run of the command produces, already filled in. */
export function pick(preset: Preset, context: FillContext) {
	const filled = preset.messages
		.map(message => fill(message, context))
		.filter(Boolean)
	if (preset.mode === 'all' || filled.length < 2) return filled
	return [filled[Math.floor(Math.random() * filled.length)]]
}

/** The GIFs and photos a run of the command sends. */
export function pickMedia(preset: Preset) {
	if (preset.mediaMode === 'all' || preset.media.length < 2) return preset.media
	return [preset.media[Math.floor(Math.random() * preset.media.length)]]
}

/** A command that sends something: text, a GIF or a photo. */
export const hasContent = (preset: Preset) =>
	preset.media.length > 0 || preset.messages.some(message => message.trim())

/** What export writes and import reads. */
export interface Backup {
	plugin: 'message-presets'
	version: 1
	presets: Preset[]
}

export const toBackup = (presets: Preset[]): string =>
	JSON.stringify({
		plugin: 'message-presets',
		version: 1,
		presets: presets.map(preset => ({
			...preset,
			media: preset.media.filter(item => item.kind === 'gif'),
		})),
	} satisfies Backup)

/** Presets from copied text: a backup, or a bare list. Throws a readable error. */
export function fromBackup(text: string): Preset[] {
	let data: unknown
	try {
		data = JSON.parse(text.trim())
	} catch {
		throw new Error('The clipboard does not hold exported commands.')
	}
	const list = Array.isArray(data)
		? data
		: (data as Partial<Backup> | null)?.presets
	if (!Array.isArray(list))
		throw new Error('The clipboard does not hold exported commands.')
	const presets = list
		.filter(item => item && typeof item === 'object')
		.map(item => normalize(item as Stored))
		.filter(preset => cleanName(preset.name))
	if (!presets.length) throw new Error('No commands with a name were found.')
	return presets
}
