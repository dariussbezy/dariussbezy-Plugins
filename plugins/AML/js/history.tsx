import { TableRowAssetIcon } from '@valenced/components'
import { ToastActionCreators } from '@valenced/discord/actions'
import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { Stores } from '@valenced/discord/flux'
import { lookupModule } from '@valenced/modules/finders'
import { withDependencies, withProps } from '@valenced/modules/finders/filters'
import { useMemo, useState } from 'react'
import { Keyboard, Pressable, View } from 'react-native'
import { showDetails } from './alerts'
import { getChannel, getGuildName, userName } from './discord'
import {
	activeCount,
	applyFilter,
	dayStart,
	EmptyFilter,
	fullFilter,
} from './filters'
import type {
	ColorRowsProps,
	Entry,
	FilterHas,
	FilterPlace,
	FilterRange,
	FilterSender,
	FilterSort,
	HistoryFilter,
	HistoryViewProps,
} from './types'

const PageSize = 25

/** A semantic token as a plain color for the current theme, trying each name in turn. */
function themeColor(names: string[], fallback: string) {
	try {
		const { colors, internal } = Tokens.default as unknown as {
			colors: Record<string, unknown>
			internal: {
				resolveSemanticColor(theme: unknown, color: unknown): unknown
			}
		}
		const theme = (Stores.ThemeStore as unknown as { theme?: string }).theme
		for (const name of names) {
			if (!colors[name]) continue
			const value = internal.resolveSemanticColor(theme, colors[name])
			if (typeof value === 'string' && value !== 'transparent') return value
		}
	} catch {}
	return fallback
}

/** The author as Discord shows them: server nickname, then display name, then username. */
function displayName(entry: Entry) {
	const { authorId, guildId, author } = entry.before
	const members = (
		Stores as unknown as {
			GuildMemberStore?: {
				getNick?(guildId: string, userId: string): string | null
			}
		}
	).GuildMemberStore
	return (
		(guildId ? members?.getNick?.(guildId, authorId) : undefined) ??
		userName(authorId) ??
		author
	)
}

type ProfileSheet = {
	default(options: {
		userId: string
		channelId?: string
		guildId?: string
	}): void
	getUserProfileActionSheetKey: unknown
}

/** Opens the author's profile, as tapping a mention in chat does. */
function openProfile(entry: Entry) {
	const byExports = withProps<ProfileSheet>('getUserProfileActionSheetKey')
	const { relative } = withDependencies
	const sheet =
		lookupModule(byExports, { cached: false })[0] ??
		// modules/user_profile/native/showUserProfileActionSheet.tsx, before it loads: matched by its
		// helper modules right after it, then loaded.
		lookupModule(
			withDependencies([
				null,
				null,
				null,
				null,
				null,
				null,
				relative(1),
				relative(2),
				null,
				relative(3),
				null,
				null,
				null,
			]).and(byExports),
			{ cached: false, initialize: true },
		)[0]
	if (typeof sheet?.default !== 'function') {
		ToastActionCreators.open('dariuss.advanced-message-logger.profile', {
			text: "Discord's profile could not be opened from here.",
		})
		return
	}
	const { authorId, channelId, guildId } = entry.before
	sheet.default({ userId: authorId, channelId, guildId: guildId || undefined })
}

/** The author as a mention pill, like in chat. Tapping it opens their profile. */
function Mention({ entry }: { entry: Entry }) {
	return (
		// custom: Discord has no mention component outside the chat; its own press area, so the tap
		// opens the profile instead of the entry.
		<Pressable
			accessibilityRole="button"
			hitSlop={6}
			onPress={() => openProfile(entry)}
			style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
		>
			<Design.Text
				variant="text-md/semibold"
				style={{
					color: themeColor(['MENTION_FOREGROUND', 'TEXT_LINK'], '#C9CDFB'),
					backgroundColor: themeColor(
						['MENTION_BACKGROUND', 'BACKGROUND_MENTIONED'],
						'#5865F23D',
					),
					borderRadius: 4,
					paddingHorizontal: 2,
				}}
			>
				@{displayName(entry)}
			</Design.Text>
		</Pressable>
	)
}
const Presets = [
	['Red', '#ED4245'],
	['Orange', '#F07B3E'],
	['Gold', '#F1C40F'],
	['Green', '#43B581'],
	['Teal', '#1ABC9C'],
	['Blue', '#3498DB'],
	['Indigo', '#5865F2'],
	['Purple', '#9B59B6'],
	['Pink', '#EB459E'],
	['Gray', '#80848E'],
] as const

const Ranges: [FilterRange, string][] = [
	['any', 'Any time'],
	['hour', 'Last hour'],
	['today', 'Today'],
	['day', 'Last 24 hours'],
	['week', 'Last 7 days'],
	['month', 'Last 30 days'],
	['custom', 'Between dates'],
]

const Places: [FilterPlace, string][] = [
	['all', 'Everywhere'],
	['servers', 'Servers only'],
	['dms', 'Direct messages and groups'],
]

const Senders: [FilterSender, string][] = [
	['all', 'Anyone'],
	['people', 'People only (no bots)'],
	['bots', 'Bots only'],
	['me', 'Only my messages'],
	['others', 'Everyone but me'],
]

const Sorts: [FilterSort, string][] = [
	['newest', 'Newest first'],
	['oldest', 'Oldest first'],
	['author', 'By author'],
	['channel', 'By channel'],
	['longest', 'Longest text first'],
]

const HasOptions: [FilterHas, string, string, boolean?][] = [
	['text', 'Has text', 'TextIcon'],
	['notext', 'No text (only media or embeds)', 'ImageIcon'],
	['link', 'Has a link', 'LinkIcon'],
	['media', 'Has a photo, video or file', 'ImageIcon'],
	['embed', 'Has an embed', 'EmbedIcon'],
	['sticker', 'Has a sticker', 'StickerIcon'],
	['ping', 'Pings me', 'AtIcon'],
	['everyone', 'Pings @everyone or @here', 'AtIcon'],
	['reply', 'Is a reply', 'ArrowAngleLeftUpIcon'],
	['textChanged', 'Text changed in the edit', 'PencilIcon', true],
]

const SyntaxHelp =
	'Words must all match. "exact phrase" · -word leaves out · a OR b · from:name · in:channel · server:name · is:edited, deleted, dm, bot, me, reply, ping · has:link, media, embed, sticker, mention · before:, after:, during:YYYY-MM-DD'

const icon = (name: string) => <TableRowAssetIcon name={name} />

/** The journal list with search, filters, a summary and saved searches. */
export function HistoryView({
	entries,
	kinds = true,
	defaultKind = 'all',
	saved,
	onSavedChange,
}: HistoryViewProps) {
	const [filter, setFilter] = useState<HistoryFilter>({
		...EmptyFilter,
		kind: defaultKind,
	})
	const [expanded, setExpanded] = useState(false)
	const [name, setName] = useState('')
	const [limit, setLimit] = useState(PageSize)

	const change = (patch: Partial<HistoryFilter>) => {
		setFilter({ ...filter, ...patch })
		setLimit(PageSize)
	}
	const full = fullFilter(filter)
	const has = full.has ?? []
	const toggleHas = (flag: FilterHas) => {
		const next = has.includes(flag)
			? has.filter(item => item !== flag)
			: [
					...has.filter(
						item =>
							// "Has text" and "No text" cannot both apply.
							!(flag === 'text' && item === 'notext') &&
							!(flag === 'notext' && item === 'text'),
					),
					flag,
				]
		change({ has: next })
	}
	const from = dayStart(full.from.trim())
	const to = dayStart(full.to.trim())
	const custom = full.range === 'custom'
	const invalidFrom = custom && !!full.from.trim() && !from
	const invalidTo = custom && !!full.to.trim() && !to
	const reversed = custom && !!from && !!to && from.getTime() > to.getTime()
	const count = activeCount(full)
	const active = count > 0 || !!full.query.trim()
	const cleanName = name.trim()
	const result = useMemo(() => applyFilter(entries, filter), [entries, filter])
	const matching = result.entries

	function save() {
		const trimmed = Object.fromEntries(
			Object.entries(full).map(([key, value]) => [
				key,
				typeof value === 'string' ? value.trim() : value,
			]),
		) as HistoryFilter
		const others = saved.filter(
			item => item.name.toLowerCase() !== cleanName.toLowerCase(),
		)
		onSavedChange(
			[{ name: cleanName, filter: trimmed }, ...others].slice(0, 20),
		)
		setName('')
	}

	const summary = [
		`${matching.length} of ${entries.length}`,
		kinds ? `${result.edited} edited · ${result.deleted} deleted` : '',
	]
		.filter(Boolean)
		.join(' · ')

	return (
		<>
			<Design.TextInput
				label={full.regex ? 'Search (regular expression)' : 'Search history'}
				placeholder={
					full.regex
						? 'For example: ^hello|bye$'
						: 'Words, "phrase", -word, from:name, has:link…'
				}
				value={filter.query}
				maxLength={300}
				status={result.error ? 'error' : undefined}
				errorMessage={result.error}
				onChange={query => change({ query })}
			/>
			<Design.TableRowGroup>
				<Design.TableRow
					icon={icon('FiltersHorizontalIcon')}
					label={expanded ? 'Hide filters' : 'Filters and saved searches'}
					subLabel={
						count
							? `${count} ${count === 1 ? 'filter' : 'filters'} on`
							: undefined
					}
					arrow={!expanded}
					onPress={() => setExpanded(!expanded)}
				/>
				{active && (
					<Design.TableRow
						icon={icon('XSmallIcon')}
						label="Clear search and filters"
						onPress={() => {
							setFilter({ ...EmptyFilter, kind: defaultKind })
							setLimit(PageSize)
						}}
					/>
				)}
			</Design.TableRowGroup>
			{expanded && (
				<>
					{kinds && (
						<Design.TableRadioGroup<HistoryFilter['kind']>
							title="Event"
							value={full.kind}
							onChange={kind => change({ kind })}
						>
							<Design.TableRadioRow label="Edited and deleted" value="all" />
							<Design.TableRadioRow label="Edited" value="edited" />
							<Design.TableRadioRow label="Deleted" value="deleted" />
						</Design.TableRadioGroup>
					)}
					<Design.TableRadioGroup<FilterRange>
						title="When"
						value={full.range ?? 'any'}
						onChange={range => change({ range })}
					>
						{Ranges.map(([value, label]) => (
							<Design.TableRadioRow key={value} label={label} value={value} />
						))}
					</Design.TableRadioGroup>
					{custom && (
						<Design.Stack spacing={12}>
							<Design.TextInput
								label="From date"
								placeholder="YYYY-MM-DD"
								value={filter.from}
								maxLength={10}
								status={invalidFrom ? 'error' : undefined}
								errorMessage={
									invalidFrom ? 'Enter a date as YYYY-MM-DD.' : undefined
								}
								onChange={value => change({ from: value })}
							/>
							<Design.TextInput
								label="To date"
								placeholder="YYYY-MM-DD"
								value={filter.to}
								maxLength={10}
								status={invalidTo || reversed ? 'error' : undefined}
								errorMessage={
									invalidTo
										? 'Enter a date as YYYY-MM-DD.'
										: reversed
											? 'Use a date on or after the start date.'
											: undefined
								}
								onChange={value => change({ to: value })}
							/>
						</Design.Stack>
					)}
					<Design.TableRadioGroup<FilterPlace>
						title="Where"
						value={full.place ?? 'all'}
						onChange={place => change({ place })}
					>
						{Places.map(([value, label]) => (
							<Design.TableRadioRow key={value} label={label} value={value} />
						))}
					</Design.TableRadioGroup>
					<Design.TableRadioGroup<FilterSender>
						title="Sent by"
						value={full.sender ?? 'all'}
						onChange={sender => change({ sender })}
					>
						{Senders.map(([value, label]) => (
							<Design.TableRadioRow key={value} label={label} value={value} />
						))}
					</Design.TableRadioGroup>
					<Design.TableRowGroup title="The message must">
						{HasOptions.filter(
							([, , , editOnly]) => !editOnly || full.kind !== 'deleted',
						).map(([flag, label, name]) => (
							<Design.TableCheckboxRow
								key={flag}
								value={flag}
								label={label}
								icon={icon(name)}
								checked={has.includes(flag)}
								onPress={() => toggleHas(flag)}
							/>
						))}
					</Design.TableRowGroup>
					<Design.Stack spacing={12}>
						<Design.TextInput
							label="Authors"
							placeholder="Names or IDs, separated by commas"
							description="Start a name with ! to leave it out, for example: !MyBot"
							value={filter.author}
							maxLength={200}
							onChange={author => change({ author })}
						/>
						<Design.TextInput
							label="Channels"
							placeholder="Names or IDs, separated by commas"
							value={filter.channel}
							maxLength={200}
							onChange={channel => change({ channel })}
						/>
						<Design.TextInput
							label="Servers"
							placeholder="Names or IDs, separated by commas"
							value={filter.server}
							maxLength={200}
							onChange={server => change({ server })}
						/>
					</Design.Stack>
					<Design.TableRowGroup title="Search options">
						<Design.TableSwitchRow
							icon={icon('TextIcon')}
							label="Match case"
							value={!!full.caseSensitive}
							onValueChange={(caseSensitive: boolean) =>
								change({ caseSensitive })
							}
						/>
						<Design.TableSwitchRow
							icon={icon('TextIcon')}
							label="Whole words only"
							value={!!full.wholeWord}
							disabled={!!full.regex}
							onValueChange={(wholeWord: boolean) => change({ wholeWord })}
						/>
						<Design.TableSwitchRow
							icon={icon('MagnifyingGlassIcon')}
							label="Regular expression"
							subLabel="The search is a pattern tested on the message text."
							value={!!full.regex}
							onValueChange={(regex: boolean) => change({ regex })}
						/>
						<Design.TableRow
							icon={icon('CircleInformationIcon')}
							label="Search tips"
							subLabel={SyntaxHelp}
							subLabelLineClamp={8}
						/>
					</Design.TableRowGroup>
					<Design.TableRadioGroup<FilterSort>
						title="Order"
						value={full.sort ?? 'newest'}
						onChange={sort => change({ sort })}
					>
						{Sorts.map(([value, label]) => (
							<Design.TableRadioRow key={value} label={label} value={value} />
						))}
					</Design.TableRadioGroup>
					<Design.Stack spacing={8}>
						<Design.TextInput
							label="Save this search"
							placeholder="Name this search"
							value={name}
							maxLength={48}
							onChange={setName}
						/>
						<Design.Button
							text="Save search"
							disabled={
								!cleanName ||
								!active ||
								invalidFrom ||
								invalidTo ||
								reversed ||
								!!result.error
							}
							onPress={save}
						/>
					</Design.Stack>
				</>
			)}
			{(expanded || saved.length > 0) && (
				<Design.TableRowGroup title="Saved searches">
					{saved.length ? (
						saved.map((item, index) => (
							<Design.TableRow
								key={item.name}
								icon={icon('BookmarkIcon')}
								label={item.name}
								subLabel={describeFilter(fullFilter(item.filter))}
								subLabelLineClamp={2}
								onPress={() => {
									setFilter(fullFilter(item.filter))
									setLimit(PageSize)
								}}
								trailing={
									<Design.Button
										text="Remove"
										size="sm"
										variant="secondary"
										accessibilityLabel={`Remove search ${item.name}`}
										onPress={() =>
											onSavedChange(
												saved.filter((_, savedIndex) => savedIndex !== index),
											)
										}
									/>
								}
							/>
						))
					) : (
						<Design.TableRow label="No saved searches yet" />
					)}
				</Design.TableRowGroup>
			)}
			{active && matching.length > 1 && (
				<Design.TableRowGroup title="In these results">
					{result.topAuthors.slice(0, 3).map(([author, total]) => (
						<Design.TableRow
							key={`a:${author}`}
							icon={icon('UserIcon')}
							label={author}
							subLabel={`${total} ${total === 1 ? 'entry' : 'entries'} · tap to show only this author`}
							onPress={() => change({ author })}
						/>
					))}
					{result.topChannels.slice(0, 3).map(([where, total]) => (
						<Design.TableRow
							key={`c:${where}`}
							icon={icon(where.startsWith('#') ? 'TextIcon' : 'ChatIcon')}
							label={where}
							subLabel={`${total} ${total === 1 ? 'entry' : 'entries'}${where.startsWith('#') ? ' · tap to show only this channel' : ''}`}
							onPress={() =>
								where.startsWith('#')
									? change({ channel: where.slice(1) })
									: change({ place: 'dms' })
							}
						/>
					))}
				</Design.TableRowGroup>
			)}
			<Design.TableRowGroup title={`History · ${summary}`}>
				{matching.length ? (
					matching.slice(0, limit).map(entry => (
						<Design.TableRow
							key={`${entry.before.channelId}:${entry.before.id}:${entry.kind}:${entry.at}`}
							label={
								// custom: the mention and the event side by side, the mention pressable on its own.
								<View
									style={{
										flexDirection: 'row',
										alignItems: 'center',
										flexWrap: 'wrap',
									}}
								>
									<Mention entry={entry} />
									<Design.Text variant="text-md/semibold">
										{entry.kind === 'edited' ? ' · Edited' : ' · Deleted'}
									</Design.Text>
								</View>
							}
							subLabel={`${new Date(entry.at).toLocaleString()} · ${placeOf(entry)}\n${entry.before.content || '(No text)'}`}
							subLabelLineClamp={3}
							icon={
								<TableRowAssetIcon
									name={entry.kind === 'edited' ? 'PencilIcon' : 'TrashIcon'}
								/>
							}
							arrow
							onPress={() => showDetails(entry)}
						/>
					))
				) : (
					<Design.TableRow
						label={
							entries.length ? 'No matching entries' : 'Nothing logged yet'
						}
						subLabel={
							entries.length && active
								? 'Try fewer filters, or clear them.'
								: undefined
						}
					/>
				)}
				{matching.length > limit && (
					<Design.TableRow
						label={`Show more (${matching.length - limit} left)`}
						onPress={() => setLimit(limit + PageSize)}
					/>
				)}
			</Design.TableRowGroup>
		</>
	)
}

/** "#general · Server" or "Direct message". */
function placeOf(entry: Entry) {
	const { channelId, guildId } = entry.before
	if (!guildId) return 'Direct message'
	const channel = getChannel(channelId)?.name
	const server = getGuildName(guildId)
	return [channel ? `#${channel}` : '', server].filter(Boolean).join(' · ')
}

/** A saved search in a few words. */
function describeFilter(filter: HistoryFilter) {
	const parts = [
		filter.query.trim() ? `"${filter.query.trim()}"` : '',
		filter.kind !== 'all' ? filter.kind : '',
		filter.range !== 'any'
			? (Ranges.find(([value]) => value === filter.range)?.[1] ?? '')
			: '',
		filter.place !== 'all'
			? (Places.find(([value]) => value === filter.place)?.[1] ?? '')
			: '',
		filter.sender !== 'all'
			? (Senders.find(([value]) => value === filter.sender)?.[1] ?? '')
			: '',
		filter.author.trim() ? `by ${filter.author.trim()}` : '',
		filter.channel.trim() ? `in ${filter.channel.trim()}` : '',
		filter.server.trim() ? `on ${filter.server.trim()}` : '',
		...(filter.has ?? []).map(
			flag => HasOptions.find(([value]) => value === flag)?.[1] ?? '',
		),
	].filter(Boolean)
	return parts.join(' · ') || 'Tap to apply'
}

/** A round color dot. */
export function Swatch({ color }: { color: string }) {
	// custom: Discord has no native color swatch component.
	return (
		<View
			style={{
				width: 20,
				height: 20,
				borderRadius: 10,
				backgroundColor: color,
			}}
		/>
	)
}

/** A list of color presets with the current one checked. */
export function ColorRows({
	title,
	value,
	fallback,
	onSelect,
}: ColorRowsProps) {
	const current = value.toUpperCase()
	const presets = [['Default', fallback], ...Presets] as const
	const selected = presets.findIndex(
		([, color]) => color.toUpperCase() === current,
	)
	return (
		<Design.Stack spacing={12}>
			<Design.TableRowGroup title={title}>
				{presets.map(([label, color], index) => (
					<Design.TableRow
						key={label}
						label={label}
						onPress={() => onSelect(color)}
						trailing={
							// custom: Discord has no native color swatch component.
							<View
								style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
							>
								<View
									style={{
										width: 20,
										height: 20,
										borderRadius: 10,
										backgroundColor: color,
									}}
								/>
								<View style={{ width: 20 }}>
									{index === selected ? (
										<TableRowAssetIcon name="CircleCheckIcon" />
									) : null}
								</View>
							</View>
						}
					/>
				))}
			</Design.TableRowGroup>
			<HexInput value={value} onSelect={onSelect} />
		</Design.Stack>
	)
}

/** Any color by its hex code, under the presets, applied with its own button like a preset. */
function HexInput({
	value,
	onSelect,
}: {
	value: string
	onSelect(color: string): void
}) {
	const [text, setText] = useState(value.toUpperCase())
	const parsed = /^#?([0-9a-f]{6})$/i.exec(text.trim())
	const apply = () => {
		if (!parsed) return
		// Close the keyboard first: a focused field that unmounts can keep the old screen drawn.
		Keyboard.dismiss()
		onSelect(`#${parsed[1].toUpperCase()}`)
	}
	return (
		<Design.Stack spacing={8}>
			<Design.TextInput
				label="Custom color (HEX)"
				description={
					parsed || !text.trim()
						? 'Any color as six hex digits, for example #FF5555.'
						: 'Not a color yet: type six hex digits, for example #FF5555.'
				}
				placeholder="#RRGGBB"
				value={text}
				maxLength={7}
				onChange={setText}
				returnKeyType="done"
			/>
			<Design.Button
				text="Use this color"
				variant="primary"
				disabled={!parsed}
				onPress={apply}
			/>
		</Design.Stack>
	)
}
