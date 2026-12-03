import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { ToastActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Clipboard } from '@valenced/externals/react-native-clipboard'
import { useState } from 'react'
import { ScrollView } from 'react-native'
import manifest from '../manifest.json'
import { guildName, guilds } from './discord'
import { InsertBar } from './insert-bar'
import { Preview } from './markdown'
import { MediaEditor } from './media-editor'
import {
	blankPreset,
	cleanName,
	DMS,
	fieldsOf,
	fill,
	fromBackup,
	presetsOf,
	renameField,
	toBackup,
} from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Selection } from './insert-bar'
import type { Action, Mode, Preset, Settings } from './shared'

const icon = (name: string) => <TableRowAssetIcon name={name} />

const toast = (text: string) => {
	try {
		ToastActionCreators.open('message-presets', { text })
	} catch {
		// The settings still show the change.
	}
}

const HELP = [
	'The buttons under each message add everything: text boxes and members the command asks for, your name, the channel, the date and time, and formatting.',
	'Who I reply to, Their name and Their message come from the message you tapped Reply on; without a reply they stay empty.',
	'Select some text first to make it bold, a link and so on.',
	'Discord formatting typed by hand works too, like **bold** or [text](https://link).',
].join('\n')

function placesText(places: string[]) {
	if (!places.length) return 'Everywhere'
	const names = places.map(id =>
		id === DMS ? 'Direct messages' : (guildName(id) ?? 'A server you left'),
	)
	return names.length > 3
		? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
		: names.join(', ')
}

/** Stands for the replied message in the preview. */
const SAMPLE_REPLY = {
	authorId: '0',
	name: '(their name)',
	text: '(their message)',
}

function Editor({
	preset,
	taken,
	groups,
	first,
	last,
	onSave,
	onMove,
	onDelete,
}: {
	preset: Preset
	taken: boolean
	groups: string[]
	first: boolean
	last: boolean
	onSave: (next: Partial<Preset>) => void
	onMove: (step: -1 | 1) => void
	onDelete: () => void
}) {
	const [name, setName] = useState(preset.name)
	const [description, setDescription] = useState(preset.description)
	const [group, setGroup] = useState(preset.group)
	const [messages, setMessages] = useState(preset.messages)
	const [inputName, setInputName] = useState(preset.inputName)
	const [selections, setSelections] = useState<Record<number, Selection>>({})
	const [boxNames, setBoxNames] = useState<Record<string, string>>({})
	const [showPlaces, setShowPlaces] = useState(false)
	const [confirm, setConfirm] = useState(false)

	const clean = cleanName(name)
	const error = !clean
		? 'Type a name, for example links.'
		: taken
			? 'Another command already uses this name: only the first one works.'
			: undefined
	const note =
		clean && clean !== name.trim()
			? `It will be /${clean}: commands use lowercase letters, numbers, - and _.`
			: undefined
	const fields = fieldsOf({ messages, inputName })
	const renameBox = (token: string, oldName: string, typed: string) => {
		const name = cleanName(typed)
		setBoxNames(({ [token]: _, ...rest }) => rest)
		if (!name || name === oldName) return
		const required = preset.required.map(item =>
			item === oldName ? name : item,
		)
		// The plain text box keeps its fill-in; only the name shown in Discord changes.
		if (token === 'input') {
			setInputName(name)
			onSave({ inputName: name, required })
			return
		}
		const next = renameField(messages, token, name)
		setMessages(next)
		onSave({ messages: next, required })
	}
	const sample = Object.fromEntries(
		fields.map(field => [
			field.token,
			field.kind === 'user' ? '0' : `(${field.name})`,
		]),
	)
	const otherGroups = groups.filter(item => item && item !== group.trim())

	const setMessage = (index: number, text: string) =>
		setMessages(messages.map((item, i) => (i === index ? text : item)))
	const saveMessages = (next = messages) => onSave({ messages: next })
	const togglePlace = (id: string) =>
		onSave({
			places: preset.places.includes(id)
				? preset.places.filter(item => item !== id)
				: [...preset.places, id],
		})

	return (
		<Design.Stack spacing={16}>
			<Design.Stack spacing={12}>
				<Design.TextInput
					label="Command name"
					leadingText="/"
					placeholder="links"
					value={name}
					maxLength={32}
					status={error ? 'error' : undefined}
					errorMessage={error}
					description={error ? undefined : note}
					onChange={setName}
					onBlur={() => onSave({ name: clean })}
				/>
				<Design.TextInput
					label="Description"
					description="Shown under the command in the list."
					placeholder="Send a saved message"
					value={description}
					maxLength={100}
					onChange={setDescription}
					onBlur={() => onSave({ description: description.trim() })}
				/>
				<Design.TextInput
					label="Group"
					description={
						otherGroups.length
							? `Only sorts this list. Yours: ${otherGroups.join(', ')}`
							: 'Only sorts this list. Leave empty for none.'
					}
					placeholder="Server rules"
					value={group}
					maxLength={40}
					onChange={setGroup}
					onBlur={() => onSave({ group: group.trim() })}
				/>
			</Design.Stack>

			<Design.Stack spacing={12}>
				{messages.map((message, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: messages have no id, they are edited by position
					<Design.Stack key={index} spacing={6}>
						<Design.TextArea
							label={messages.length > 1 ? `Message ${index + 1}` : 'Message'}
							description={
								index === 0
									? 'Sent exactly as typed, with Discord formatting and the fill-ins below. Up to 2000 characters.'
									: undefined
							}
							placeholder="**Hello!** Read the [rules](https://example.com)"
							value={message}
							maxLength={2000}
							onChange={text => setMessage(index, text)}
							onBlur={() => saveMessages()}
							{...{
								onSelectionChange: (event?: {
									nativeEvent?: { selection?: Selection } | null
								}) => {
									// Read now: React Native empties the event once this returns.
									const selection = event?.nativeEvent?.selection
									if (
										typeof selection?.start !== 'number' ||
										typeof selection.end !== 'number'
									)
										return
									const { start, end } = selection
									setSelections(all => ({ ...all, [index]: { start, end } }))
								},
							}}
						/>
						<InsertBar
							message={message}
							messages={messages}
							selection={selections[index]}
							onChange={text => {
								const next = messages.map((item, i) =>
									i === index ? text : item,
								)
								setMessages(next)
								saveMessages(next)
								// The cursor goes after what was added.
								setSelections(({ [index]: _, ...rest }) => rest)
							}}
						/>
						{messages.length > 1 && (
							<Design.Button
								text={`Remove message ${index + 1}`}
								variant="secondary"
								size="sm"
								onPress={() => {
									const next = messages.filter((_, i) => i !== index)
									setMessages(next)
									saveMessages(next)
								}}
							/>
						)}
					</Design.Stack>
				))}
				<Design.Button
					text="Add another message"
					variant="secondary"
					onPress={() => {
						const next = [...messages, '']
						setMessages(next)
						saveMessages(next)
					}}
				/>
			</Design.Stack>

			<MediaEditor preset={preset} onSave={onSave} />

			{messages.length > 1 && (
				<Design.TableRadioGroup<Mode>
					title="With several messages"
					value={preset.mode}
					onChange={mode => onSave({ mode })}
				>
					<Design.TableRadioRow
						icon={icon('DiceIcon')}
						label="Send one at random"
						subLabel="Each use picks one of the messages."
						value="random"
					/>
					<Design.TableRadioRow
						icon={icon('ListBulletsIcon')}
						label="Send all, one after the other"
						subLabel="In this order, a moment apart."
						value="all"
					/>
				</Design.TableRadioGroup>
			)}

			<Design.TableRadioGroup<Action>
				title="When you use the command"
				value={preset.action}
				onChange={action => onSave({ action })}
			>
				<Design.TableRadioRow
					icon={icon('SendMessageIcon')}
					label="Send it"
					subLabel="The message goes out right away."
					value="send"
				/>
				<Design.TableRadioRow
					icon={icon('PencilIcon')}
					label="Put it in the chat bar"
					subLabel="Edit it first, then send it yourself."
					value="chatbar"
				/>
			</Design.TableRadioGroup>

			{fields.length > 0 && (
				<Design.Stack spacing={12}>
					{fields.map(field => (
						<Design.TextInput
							key={field.token}
							label={
								field.kind === 'user'
									? 'Name of a member box'
									: 'Name of a text box'
							}
							description="Shown in Discord when you use the command."
							placeholder={field.name}
							value={boxNames[field.token] ?? field.name}
							maxLength={32}
							onChange={text =>
								setBoxNames(all => ({ ...all, [field.token]: text }))
							}
							onBlur={() =>
								renameBox(
									field.token,
									field.name,
									boxNames[field.token] ?? field.name,
								)
							}
						/>
					))}
					<Design.TableRowGroup title="Boxes the command asks for">
						{fields.map(field => (
							<Design.TableSwitchRow
								key={field.token}
								icon={icon(field.kind === 'user' ? 'UserIcon' : 'TextIcon')}
								label={`${field.name} is required`}
								subLabel={
									field.kind === 'user'
										? 'A member to mention. Off lets it stay empty.'
										: 'Text to put in. Off lets it stay empty.'
								}
								value={preset.required.includes(field.name)}
								onValueChange={on =>
									onSave({
										required: on
											? [...preset.required, field.name]
											: preset.required.filter(item => item !== field.name),
									})
								}
							/>
						))}
					</Design.TableRowGroup>
				</Design.Stack>
			)}

			<Design.TableRowGroup title="Options">
				<Design.TableSwitchRow
					icon={icon('SlashBoxIcon')}
					label="Command on"
					subLabel="Off hides it from the slash list without deleting it."
					value={preset.enabled}
					onValueChange={enabled => onSave({ enabled })}
				/>
				<Design.TableSwitchRow
					icon={icon('ArrowAngleLeftUpIcon')}
					label="Answer the reply"
					subLabel="If you tapped Reply on a message first, the command answers it."
					value={preset.reply}
					onValueChange={reply => onSave({ reply })}
				/>
				<Design.TableSwitchRow
					icon={icon('BellSlashIcon')}
					label="Send silently"
					subLabel="Nobody gets a notification, like @silent."
					value={preset.silent}
					onValueChange={silent => onSave({ silent })}
				/>
				<Design.TableRow
					icon={icon('ServerIcon')}
					label="Where it shows"
					subLabel={placesText(preset.places)}
					arrow={!showPlaces}
					onPress={() => setShowPlaces(!showPlaces)}
				/>
			</Design.TableRowGroup>

			{showPlaces && (
				<Design.TableRowGroup title="Only in these places (none ticked = everywhere)">
					<Design.TableCheckboxRow
						icon={icon('ChatIcon')}
						label="Direct messages and group chats"
						value={DMS}
						checked={preset.places.includes(DMS)}
						onPress={() => togglePlace(DMS)}
					/>
					{guilds().map(guild => (
						<Design.TableCheckboxRow
							key={guild.id}
							label={guild.name}
							value={guild.id}
							checked={preset.places.includes(guild.id)}
							onPress={() => togglePlace(guild.id)}
						/>
					))}
				</Design.TableRowGroup>
			)}

			{messages.some(message => message.trim()) && (
				<Design.Stack spacing={8}>
					<Design.Text variant="heading-sm/semibold" color="text-muted">
						Preview
					</Design.Text>
					{messages
						.filter(message => message.trim())
						.map((message, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: messages have no id, they are edited by position
							<Design.Card key={index}>
								<Preview
									text={fill(message, {
										values: sample,
										reply: SAMPLE_REPLY,
									})}
								/>
							</Design.Card>
						))}
				</Design.Stack>
			)}

			<Design.Stack spacing={8} direction="horizontal">
				<Design.Button
					text="Move up"
					variant="secondary"
					disabled={first}
					onPress={() => onMove(-1)}
					grow
				/>
				<Design.Button
					text="Move down"
					variant="secondary"
					disabled={last}
					onPress={() => onMove(1)}
					grow
				/>
			</Design.Stack>
			<Design.Button
				text={confirm ? 'Tap again to delete' : 'Delete command'}
				variant="destructive"
				onPress={() => (confirm ? onDelete() : setConfirm(true))}
			/>
		</Design.Stack>
	)
}

export default function SettingsComponent({
	api: { jsonStorage: storage },
}: ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>) {
	const presets = presetsOf(storage.use())
	const [open, setOpen] = useState<string | null>(null)

	const save = (list: Preset[]) => void storage.set({ presets: list })
	const update = (key: string, next: Partial<Preset>) =>
		save(
			presets.map(preset =>
				preset.key === key ? { ...preset, ...next } : preset,
			),
		)
	const move = (key: string, step: -1 | 1) => {
		const from = presets.findIndex(preset => preset.key === key)
		const to = from + step
		if (from < 0 || to < 0 || to >= presets.length) return
		const next = [...presets]
		;[next[from], next[to]] = [next[to], next[from]]
		save(next)
	}
	const firstWithName = (name: string) =>
		presets.find(preset => cleanName(preset.name) === name)?.key
	const groups = [...new Set(presets.map(preset => preset.group.trim()))]
	const editing = presets.find(preset => preset.key === open)
	const editingName = editing ? cleanName(editing.name) : ''
	const index = editing ? presets.indexOf(editing) : -1

	const copyAll = () => {
		Clipboard.setString(toBackup(presets))
		toast(
			`Copied ${presets.length} commands. Paste them anywhere to keep or share them.`,
		)
	}
	const importAll = async () => {
		try {
			const incoming = fromBackup(await Clipboard.getString())
			const names = new Set(incoming.map(preset => cleanName(preset.name)))
			// Same name: the copied command replaces yours.
			const kept = presets.filter(preset => !names.has(cleanName(preset.name)))
			const replaced = presets.length - kept.length
			save([
				...kept,
				...incoming.map(preset => ({ ...preset, key: blankPreset().key })),
			])
			toast(
				`Added ${incoming.length} commands${replaced ? `, ${replaced} of them replaced yours with the same name` : ''}.`,
			)
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error))
		}
	}

	// An open command gets the whole page, so every option on it is clearly about that command.
	if (editing)
		return (
			<ScrollView key={editing.key} keyboardShouldPersistTaps="handled">
				<Page>
					<Design.Stack spacing={16}>
						<Design.Button
							text="Back to all commands"
							variant="secondary"
							size="sm"
							onPress={() => setOpen(null)}
						/>
						<Design.Stack spacing={4}>
							<Design.Text variant="heading-xl/bold">
								{editingName ? `/${editingName}` : 'New command'}
							</Design.Text>
							<Design.Text variant="text-sm/normal" color="text-muted">
								Everything on this page is for this command only. Changes are
								saved as you go.
							</Design.Text>
						</Design.Stack>
						<Editor
							preset={editing}
							groups={groups}
							first={index === 0}
							last={index === presets.length - 1}
							taken={
								!!editingName && firstWithName(editingName) !== editing.key
							}
							onSave={next => update(editing.key, next)}
							onMove={step => move(editing.key, step)}
							onDelete={() => {
								setOpen(null)
								save(presets.filter(item => item.key !== editing.key))
							}}
						/>
						<Design.Button text="Done" onPress={() => setOpen(null)} />
					</Design.Stack>
				</Page>
			</ScrollView>
		)

	return (
		<ScrollView keyboardShouldPersistTaps="handled">
			<Page>
				<Design.Stack spacing={24}>
					{groups.map(group => (
						<Design.TableRowGroup key={group} title={group || 'Commands'}>
							{presets
								.filter(preset => preset.group.trim() === group)
								.map(preset => {
									const name = cleanName(preset.name)
									return (
										<Design.TableRow
											key={preset.key}
											icon={icon(
												preset.enabled ? 'SlashBoxIcon' : 'EyeSlashIcon',
											)}
											label={name ? `/${name}` : 'Unnamed command'}
											subLabel={
												preset.description ||
												preset.messages[0]?.split('\n')[0] ||
												(preset.media.length
													? `${preset.media.length} GIFs and photos`
													: 'Empty message: tap to write it')
											}
											arrow
											onPress={() => setOpen(preset.key)}
										/>
									)
								})}
						</Design.TableRowGroup>
					))}
					<Design.TableRowGroup>
						<Design.TableRow
							icon={icon('PlusSmallIcon')}
							label="Add a command"
							onPress={() => {
								const preset = blankPreset()
								save([...presets, preset])
								setOpen(preset.key)
							}}
						/>
					</Design.TableRowGroup>

					<Design.TableRowGroup title="Share or back up">
						<Design.TableRow
							icon={icon('CopyIcon')}
							label="Copy all commands"
							subLabel="As text you can paste in a note or send to a friend."
							onPress={copyAll}
						/>
						<Design.TableRow
							icon={icon('DownloadIcon')}
							label="Add commands from the clipboard"
							subLabel="Copy the text first. Commands with the same name replace yours."
							subLabelLineClamp={3}
							onPress={() => void importAll()}
						/>
					</Design.TableRowGroup>

					<Design.TableRowGroup title="Formatting and fill-ins">
						<Design.TableRow
							icon={icon('CircleInformationIcon')}
							label="Writing a message"
							subLabel={HELP}
							subLabelLineClamp={8}
						/>
						<Design.TableRow
							icon={icon('SlashBoxIcon')}
							label="Where the commands are"
							subLabel="Type / in any chat: they are with Discord's own commands like /shrug. If a new one does not show, reopen the chat."
							subLabelLineClamp={4}
						/>
					</Design.TableRowGroup>

					<Design.Text
						variant="text-xs/normal"
						color="text-muted"
						style={{ textAlign: 'center' }}
					>
						{`Message Presets ${manifest.version}`}
					</Design.Text>
				</Design.Stack>
			</Page>
		</ScrollView>
	)
}
