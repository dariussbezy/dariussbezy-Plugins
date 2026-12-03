import { ToastActionCreators } from '@valenced/discord/actions'
import { getModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import {
	currentPlace,
	me,
	pendingReply,
	replyInfo,
	send,
	toChatBar,
	withPhotos,
} from './discord'
import { setGifPicker, setModals } from './gif-picker'
import SettingsComponent from './settings'
import {
	cleanName,
	DefaultSettings,
	fieldsOf,
	hasContent,
	pick,
	pickMedia,
	presetsOf,
} from './shared'
import type { Modals } from './gif-picker'
import type { ImageMedia, Preset, Settings } from './shared'

/** Discord's ApplicationCommandType.CHAT and InputType.BUILT_IN_TEXT. */
const CHAT = 1
const BUILT_IN_TEXT = 1
/** Discord's option types. */
const STRING = 3
const USER = 6
/** The section of Discord's own commands (/shrug, /tableflip...). */
const BUILT_IN_APP = '-1'

interface CommandOption {
	name: string
	displayName: string
	description: string
	displayDescription: string
	type: number
	required: boolean
}

interface Command {
	id: string
	applicationId: string
	type: number
	inputType: number
	name: string
	untranslatedName: string
	displayName: string
	description: string
	untranslatedDescription: string
	displayDescription: string
	options: CommandOption[]
	execute: (
		args: { name: string; value?: unknown }[],
		context: { channel?: { id?: string } },
	) => { content: string } | undefined
}

type CommandsModule = {
	getBuiltInCommands: (
		types: number[] | number,
		...rest: unknown[]
	) => Command[]
}

const toast = (text: string) => {
	try {
		ToastActionCreators.open('message-presets', { text })
	} catch {
		// Nothing else can show it.
	}
}

function run(
	preset: Preset,
	values: Record<string, string | undefined>,
	channelId: string | undefined,
): { content: string } | undefined {
	const user = me()
	const contents = pick(preset, {
		values,
		userId: user?.id,
		username: user?.username,
		channelId,
		reply: channelId ? replyInfo(channelId) : undefined,
	})
	const media = pickMedia(preset)
	const photos = media.filter(
		(item): item is ImageMedia => item.kind === 'image',
	)
	// A GIF is sent as its link, on its own, which Discord shows as the GIF.
	const gifs = media.flatMap(item => (item.kind === 'gif' ? [item.url] : []))
	if (!contents.length && !media.length) {
		toast('This command has nothing to send: its message is empty.')
		return undefined
	}
	const silent = (content: string) =>
		preset.silent ? `@silent ${content}` : content
	if (!channelId)
		return contents[0] ? { content: silent(contents[0]) } : undefined
	if (photos.length) {
		// Photos go through the chat bar, so Discord uploads them like picked files.
		withPhotos(
			channelId,
			silent([...contents, ...gifs].join('\n\n')),
			photos,
			preset.action === 'send',
			reason => toast(reason),
		)
		return undefined
	}
	if (preset.action === 'chatbar') {
		toChatBar(channelId, silent([...contents, ...gifs].join('\n\n')))
		return undefined
	}
	const messages = [...contents, ...gifs].map(silent)
	return sendAll(preset, messages, channelId)
}

function sendAll(
	preset: Preset,
	contents: string[],
	channelId: string,
): { content: string } | undefined {
	const reply = preset.reply ? pendingReply(channelId) : undefined
	// One plain message: Discord sends what a built-in text command returns.
	if (contents.length === 1 && !reply) return { content: contents[0] }
	send(channelId, contents, reply).catch((error: unknown) =>
		toast(
			`Could not send: ${error instanceof Error ? error.message : String(error)}`,
		),
	)
	return undefined
}

function toCommand(preset: Preset, index: number): Command | null {
	const name = cleanName(preset.name)
	if (!preset.enabled || !name || !hasContent(preset)) return null
	const description = preset.description.trim() || 'Send a saved message'
	const fields = fieldsOf(preset)
	const options: CommandOption[] = fields.map(field => {
		const about =
			field.kind === 'user'
				? 'Who gets mentioned in the message'
				: 'Goes into the message'
		return {
			name: field.name,
			displayName: field.name,
			description: about,
			displayDescription: about,
			type: field.kind === 'user' ? USER : STRING,
			required: preset.required.includes(field.name),
		}
	})
	// Discord lists required options first.
	options.sort((a, b) => Number(b.required) - Number(a.required))
	return {
		id: String(-(7000 + index)),
		applicationId: BUILT_IN_APP,
		type: CHAT,
		inputType: BUILT_IN_TEXT,
		name,
		untranslatedName: name,
		displayName: name,
		description,
		untranslatedDescription: description,
		displayDescription: description,
		options,
		execute(args, context) {
			try {
				const values: Record<string, string | undefined> = {}
				for (const field of fields) {
					const value = args?.find(arg => arg.name === field.name)?.value
					values[field.token] = value == null ? undefined : String(value)
				}
				return run(preset, values, context?.channel?.id)
			} catch (error) {
				toast(`Could not run /${name}: ${String(error)}`)
				return undefined
			}
		},
	}
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	async start({ cleanup, jsonStorage, logger }) {
		await jsonStorage.get()
		const commands = () => {
			const place = currentPlace()
			const seen = new Set<string>()
			const list: Command[] = []
			presetsOf(jsonStorage.cache).forEach((preset, index) => {
				// Limited to some places: shown only there (and when the chat is not known).
				if (place && preset.places.length && !preset.places.includes(place))
					return
				const command = toCommand(preset, index)
				if (!command || seen.has(command.name)) return
				seen.add(command.name)
				list.push(command)
			})
			return list
		}
		cleanup(
			getModules(
				withProps<Modals>('pushLazy', 'popWithKey', 'popAboveKey'),
				setModals,
				{ max: 1 },
			),
			// Discord loads its GIF menu the first time it opens in a chat.
			getModuleWithImportedPath<{ default?: unknown }>(
				'modules/gif_picker/native/GIFPicker.tsx',
				module => setGifPicker(module?.default),
			),
			() => setModals(undefined),
			getModules(
				withProps<CommandsModule>('getBuiltInCommands'),
				module => {
					cleanup(
						instead(module, 'getBuiltInCommands', function (args, original) {
							const result = Reflect.apply(original, this, args) as Command[]
							try {
								const [types] = args
								const wanted = Array.isArray(types) ? types : [types]
								if (!Array.isArray(result) || !wanted.includes(CHAT))
									return result
								const taken = new Set(
									result.map(command => command.untranslatedName),
								)
								return [
									...result,
									...commands().filter(command => !taken.has(command.name)),
								]
							} catch (error) {
								logger.error('Could not add the presets:', error)
								return result
							}
						}),
					)
				},
				{ max: 1 },
			),
		)
	},
	SettingsComponent,
})
