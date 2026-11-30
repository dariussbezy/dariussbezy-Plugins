import { Stores } from '@valenced/discord/flux'
import { getChannel, getGuildName, userName } from './discord'
import type { Entry, FilterHas, HistoryFilter } from './types'

/**
 * Filtering of the journal. The search box understands:
 * - words (all must match) and "exact phrases"
 * - `-word` to leave out, `a OR b` (or `a | b`) for either
 * - `from:` `in:` `server:` `is:` `has:` `before:` `after:` `during:`
 */

export const EmptyFilter: HistoryFilter = {
	query: '',
	kind: 'all',
	author: '',
	channel: '',
	server: '',
	from: '',
	to: '',
	place: 'all',
	sender: 'all',
	range: 'any',
	has: [],
	sort: 'newest',
	caseSensitive: false,
	wholeWord: false,
	regex: false,
}

/** A saved filter from any version, with every field present. */
export const fullFilter = (filter: Partial<HistoryFilter>): HistoryFilter => {
	const merged = { ...EmptyFilter, ...filter }
	// Before 2.13.10 a date range had no "range" field.
	if (!filter.range && (filter.from?.trim() || filter.to?.trim()))
		merged.range = 'custom'
	return merged
}

export function dayStart(value: string) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
	const [year, month, day] = value.split('-').map(Number)
	const date = new Date(0)
	date.setFullYear(year, month - 1, day)
	date.setHours(0, 0, 0, 0)
	if (
		date.getFullYear() === year &&
		date.getMonth() === month - 1 &&
		date.getDate() === day
	)
		return date
}

/** Everything a filter looks at, worked out once per entry. */
interface Facts {
	entry: Entry
	text: string
	afterText: string
	names: string[]
	channel: string[]
	server: string[]
	dm: boolean
	bot: boolean
	me: boolean
	has: Record<FilterHas, boolean>
}

const LinkPattern = /https?:\/\/\S+/i
const MediaPattern =
	/\.(png|jpe?g|gif|webp|heic|mp4|mov|webm|mp3|ogg|wav)(\?|$)/i

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

function myId() {
	try {
		return (
			Stores.UserStore as unknown as {
				getCurrentUser(): { id?: string } | undefined
			}
		).getCurrentUser()?.id
	} catch {
		return undefined
	}
}

function factsOf(entry: Entry, me: string | undefined): Facts {
	const { before, after } = entry
	const original = before.original ?? {}
	const attachments = list(original.attachments)
	const embeds = list(original.embeds)
	const stickers = list(original.sticker_items ?? original.stickerItems)
	const nick = (() => {
		try {
			return (
				Stores as unknown as {
					GuildMemberStore?: {
						getNick?(guildId: string, userId: string): string | null
					}
				}
			).GuildMemberStore?.getNick?.(before.guildId, before.authorId)
		} catch {
			return undefined
		}
	})()
	const text = before.content ?? ''
	const afterText = after?.content ?? ''
	return {
		entry,
		text,
		afterText,
		names: [
			before.author,
			userName(before.authorId),
			nick,
			before.authorId,
		].filter((name): name is string => !!name),
		channel: [getChannel(before.channelId)?.name, before.channelId].filter(
			(name): name is string => !!name,
		),
		server: [getGuildName(before.guildId), before.guildId].filter(
			(name): name is string => !!name,
		),
		dm: !before.guildId,
		bot: !!before.bot,
		me: !!me && before.authorId === me,
		has: {
			text: !!text.trim(),
			notext: !text.trim(),
			link: LinkPattern.test(text) || LinkPattern.test(afterText),
			media:
				attachments.length > 0 ||
				embeds.some(embed => {
					const e = embed as Record<string, unknown> | null
					return !!(e?.image || e?.video || e?.thumbnail)
				}) ||
				MediaPattern.test(text),
			embed: embeds.length > 0,
			sticker: stickers.length > 0,
			ping: !!before.mentioned,
			everyone: !!before.everyone,
			reply: !!before.replyTo,
			textChanged:
				entry.kind === 'edited' && !!after && after.content !== before.content,
		},
	}
}

/* ---- text matching ---- */

const escapeRegex = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

type Matcher = (value: string) => boolean

function textMatcher(
	needle: string,
	filter: Pick<HistoryFilter, 'caseSensitive' | 'wholeWord'>,
): Matcher {
	if (filter.wholeWord) {
		// Letters of Latin, Greek and Cyrillic scripts count as word characters.
		const edge = '[^0-9A-Za-z_\\u00C0-\\u024F\\u0370-\\u04FF]'
		const pattern = new RegExp(
			`(^|${edge})${escapeRegex(needle)}($|${edge})`,
			filter.caseSensitive ? '' : 'i',
		)
		return value => pattern.test(value)
	}
	if (filter.caseSensitive) return value => value.includes(needle)
	const lower = needle.toLowerCase()
	return value => value.toLowerCase().includes(lower)
}

/** A comma list of names or ids; items with a leading ! or - are left out. */
function listMatcher(spec: string): ((values: string[]) => boolean) | null {
	const items = spec
		.split(',')
		.map(item => item.trim().replace(/^[@#]/, ''))
		.filter(Boolean)
	if (!items.length) return null
	const out = items
		.filter(item => /^[!-]/.test(item))
		.map(item => item.slice(1).replace(/^[@#]/, '').toLowerCase())
		.filter(Boolean)
	const keep = items
		.filter(item => !/^[!-]/.test(item))
		.map(item => item.toLowerCase())
	return values => {
		const lower = values.map(value => value.toLowerCase())
		const hit = (item: string) =>
			/^\d{15,}$/.test(item)
				? lower.includes(item)
				: lower.some(value => value.includes(item))
		if (out.some(hit)) return false
		return !keep.length || keep.some(hit)
	}
}

/* ---- the search box ---- */

interface Term {
	field?: string
	value: string
	negate: boolean
}

/** Splits the search into terms, keeping "quoted phrases" whole; OR groups terms. */
export function parseQuery(query: string): Term[][] {
	const tokens = query.match(/-?(\w+:)?"[^"]*"?|\S+/g) ?? []
	const clauses: Term[][] = []
	let joinNext = false
	for (const raw of tokens) {
		if (raw === 'OR' || raw === '|') {
			joinNext = clauses.length > 0
			continue
		}
		const negate = raw.startsWith('-') && raw.length > 1
		let rest = negate ? raw.slice(1) : raw
		const field = /^(from|in|server|is|has|before|after|during):/i.exec(
			rest,
		)?.[1]
		if (field) rest = rest.slice(field.length + 1)
		const value = rest.replace(/^"|"$/g, '')
		if (!value) continue
		const term = { field: field?.toLowerCase(), value, negate }
		if (joinNext && !negate) clauses[clauses.length - 1].push(term)
		else clauses.push([term])
		joinNext = false
	}
	return clauses
}

const IsWords: Record<string, (facts: Facts) => boolean> = {
	edited: facts => facts.entry.kind === 'edited',
	deleted: facts => facts.entry.kind === 'deleted',
	dm: facts => facts.dm,
	server: facts => !facts.dm,
	bot: facts => facts.bot,
	me: facts => facts.me,
	mine: facts => facts.me,
	reply: facts => facts.has.reply,
	ping: facts => facts.has.ping,
	mention: facts => facts.has.ping,
	everyone: facts => facts.has.everyone,
}

const HasWords: Record<string, FilterHas> = {
	text: 'text',
	link: 'link',
	links: 'link',
	url: 'link',
	media: 'media',
	image: 'media',
	file: 'media',
	attachment: 'media',
	video: 'media',
	embed: 'embed',
	sticker: 'sticker',
	reply: 'reply',
	mention: 'ping',
	ping: 'ping',
	everyone: 'everyone',
}

function termMatches(
	term: Term,
	facts: Facts,
	filter: HistoryFilter,
): boolean | undefined {
	const match = textMatcher(term.value, filter)
	switch (term.field) {
		case 'from':
			return facts.names.some(match)
		case 'in':
			return facts.channel.some(match)
		case 'server':
			return facts.server.some(match)
		case 'is':
			return IsWords[term.value.toLowerCase()]?.(facts) ?? false
		case 'has': {
			const flag = HasWords[term.value.toLowerCase()]
			return flag ? facts.has[flag] : false
		}
		case 'before':
		case 'after':
		case 'during': {
			const day = dayStart(term.value)
			if (!day) return true
			const start = day.getTime()
			const end = start + 24 * 60 * 60 * 1000
			const at = facts.entry.at
			return term.field === 'before'
				? at < start
				: term.field === 'after'
					? at >= end
					: at >= start && at < end
		}
		default:
			return [
				facts.text,
				facts.afterText,
				...facts.names,
				...facts.channel,
				...facts.server,
				facts.entry.before.id,
			].some(match)
	}
}

/** The time window of the quick ranges and custom dates; null bounds are open. */
export function windowOf(filter: HistoryFilter, now = Date.now()) {
	const hour = 60 * 60 * 1000
	switch (filter.range) {
		case 'hour':
			return { from: now - hour, to: null }
		case 'today': {
			const start = new Date(now)
			start.setHours(0, 0, 0, 0)
			return { from: start.getTime(), to: null }
		}
		case 'day':
			return { from: now - 24 * hour, to: null }
		case 'week':
			return { from: now - 7 * 24 * hour, to: null }
		case 'month':
			return { from: now - 30 * 24 * hour, to: null }
		case 'custom': {
			const from = dayStart(filter.from.trim())
			const to = dayStart(filter.to.trim())
			if (to) to.setDate(to.getDate() + 1)
			return { from: from?.getTime() ?? null, to: to?.getTime() ?? null }
		}
		default:
			return { from: null, to: null }
	}
}

export interface FilterResult {
	entries: Entry[]
	/** Why the search could not be used, for the field's error text. */
	error?: string
	edited: number
	deleted: number
	topAuthors: [name: string, count: number][]
	topChannels: [name: string, count: number][]
}

const top = (counts: Map<string, number>) =>
	[...counts].sort((a, b) => b[1] - a[1]).slice(0, 5)

/** The entries that pass every filter, sorted, with counts for the summary. */
export function applyFilter(
	entries: readonly Entry[],
	raw: HistoryFilter,
): FilterResult {
	const filter = fullFilter(raw)
	const me = myId()
	const { from, to } = windowOf(filter)
	const author = listMatcher(filter.author)
	const channel = listMatcher(filter.channel)
	const server = listMatcher(filter.server)
	let regex: RegExp | undefined
	let error: string | undefined
	let clauses: Term[][] = []
	if (filter.regex && filter.query.trim())
		try {
			regex = new RegExp(filter.query.trim(), filter.caseSensitive ? '' : 'i')
		} catch {
			error = 'Not a valid regular expression.'
		}
	else clauses = parseQuery(filter.query)
	const has = filter.has ?? []

	const out: { entry: Entry; facts: Facts }[] = []
	for (const entry of entries) {
		if (filter.kind !== 'all' && entry.kind !== filter.kind) continue
		if (from != null && entry.at < from) continue
		if (to != null && entry.at >= to) continue
		const facts = factsOf(entry, me)
		if (filter.place === 'servers' && facts.dm) continue
		if (filter.place === 'dms' && !facts.dm) continue
		if (filter.sender === 'people' && facts.bot) continue
		if (filter.sender === 'bots' && !facts.bot) continue
		if (filter.sender === 'me' && !facts.me) continue
		if (filter.sender === 'others' && facts.me) continue
		if (has.some(flag => !facts.has[flag])) continue
		if (author && !author(facts.names)) continue
		if (channel && !channel(facts.channel)) continue
		if (server && !server(facts.server)) continue
		if (regex && !(regex.test(facts.text) || regex.test(facts.afterText)))
			continue
		if (
			!clauses.every(clause => {
				// A clause of left-out terms passes when none of them match.
				if (clause[0].negate)
					return !clause.some(term => termMatches(term, facts, filter))
				return clause.some(term => termMatches(term, facts, filter))
			})
		)
			continue
		out.push({ entry, facts })
	}

	const label = (facts: Facts) => facts.names[1] ?? facts.names[0] ?? ''
	const sorters: Record<
		NonNullable<HistoryFilter['sort']>,
		(
			a: { entry: Entry; facts: Facts },
			b: { entry: Entry; facts: Facts },
		) => number
	> = {
		newest: (a, b) => b.entry.at - a.entry.at,
		oldest: (a, b) => a.entry.at - b.entry.at,
		author: (a, b) =>
			label(a.facts).localeCompare(label(b.facts)) || b.entry.at - a.entry.at,
		channel: (a, b) =>
			(a.facts.channel[0] ?? '').localeCompare(b.facts.channel[0] ?? '') ||
			b.entry.at - a.entry.at,
		longest: (a, b) => b.facts.text.length - a.facts.text.length,
	}
	out.sort(sorters[filter.sort ?? 'newest'])

	const authors = new Map<string, number>()
	const channels = new Map<string, number>()
	let edited = 0
	for (const { entry, facts } of out) {
		if (entry.kind === 'edited') edited++
		const name = label(facts)
		authors.set(name, (authors.get(name) ?? 0) + 1)
		const where = facts.dm ? 'Direct messages' : `#${facts.channel[0] ?? '?'}`
		channels.set(where, (channels.get(where) ?? 0) + 1)
	}
	return {
		entries: out.map(item => item.entry),
		error,
		edited,
		deleted: out.length - edited,
		topAuthors: top(authors),
		topChannels: top(channels),
	}
}

/** How many filters differ from the defaults, for the "Filters" row. */
export function activeCount(raw: HistoryFilter) {
	const filter = fullFilter(raw)
	return [
		filter.kind !== 'all',
		!!filter.author.trim(),
		!!filter.channel.trim(),
		!!filter.server.trim(),
		filter.range !== 'any',
		filter.place !== 'all',
		filter.sender !== 'all',
		(filter.has?.length ?? 0) > 0,
		filter.sort !== 'newest',
		!!filter.caseSensitive,
		!!filter.wholeWord,
		!!filter.regex,
	].filter(Boolean).length
}
