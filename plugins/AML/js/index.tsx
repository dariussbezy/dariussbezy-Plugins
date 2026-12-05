import { onAnyFluxEventDispatched } from '@valenced/discord/flux'
import { pluginStoragePathFor } from '@valenced/json-storage'
import { exists, readFile, rm } from '@valenced/modules/native/fs'
import { AppState } from 'react-native'
import manifest from '../manifest.json'
import {
	configureAlerts,
	confirm,
	dismissAll,
	jump,
	notify,
	showDetails,
	showDiff,
} from './alerts'
import {
	describeTarget,
	getChannel,
	getCurrentUserId,
	getMessage,
	heldPage,
	isLoaded,
} from './discord'
import { createEngine } from './engine'
import { createFiles } from './files'
import { ColorRows, HistoryView, Swatch } from './history'
import { createInline, isSynthetic } from './inline'
import { createJournal, hasBackup, readCache, readIndex } from './journal'
import { installMenus } from './menus'
import SettingsComponent, { setController } from './settings'
import { DefaultSettings } from './types'
import type { FluxMessageEvent } from './engine'
import type {
	AmlApi,
	Data,
	Entry,
	IgnoreScope,
	InlineProvider,
	Settings,
	Snapshot,
} from './types'

/** Settings that change how rows are drawn in chat. */
const InlineKeys: (keyof Settings)[] = [
	'retainDeleted',
	'showTag',
	'dismissButton',
	'iosDeletedHighlight',
	'iosEditedHighlight',
	'dimDeletedMedia',
	'showInlineEdits',
	'colorDeletedUsername',
	'deletedMessageColor',
	'editedMessageColor',
	'deletedNameColor',
	'showDeletedTime',
	'showEditTime',
	'showSeconds',
	'use12HourClock',
	'retentionDays',
	'messageStyle',
	'deletedHighlightColor',
	'editedHighlightColor',
]

/** What dependents receive. It forwards to the running instance, so it can be handed out in init. */
let live: AmlApi | undefined
const bridge: AmlApi = {
	getEntries: () => live?.getEntries() ?? [],
	subscribe: listener => live?.subscribe(listener) ?? (() => {}),
	onEntry: listener => live?.onEntry(listener) ?? (() => {}),
	remove: entries => live?.remove(entries),
	jump: entry => live?.jump(entry),
	showDetails: (entry, related) => live?.showDetails(entry, related),
	notify: (title, entry, content) => live?.notify(title, entry, content),
	addInlineProvider: provider =>
		live?.addInlineProvider(provider) ?? (() => {}),
	refreshInline: () => live?.refreshInline(),
	components: { HistoryView, ColorRows, Swatch },
}

export default plugin<{ jsonStorage: Data }>({
	// Plugins that depend on this one receive the API as `api.aml`. Decorators must be
	// registered before those plugins initialize, so this cannot wait for start.
	init({ decorate }) {
		decorate(dependent => {
			const target = dependent.api as { aml?: AmlApi }
			target.aml = bridge
			return () => {
				target.aml = undefined
			}
		})
	},
	jsonStorage: {
		load: true,
		// A new file: the old storage.json also held the message cache and grew too big to read.
		file: 'journal.json',
		default: { settings: DefaultSettings, entries: [] },
	},
	async start({ jsonStorage, cleanup, plugin: instance }) {
		const report = (error: unknown) => instance.reportError(error)
		const providers = new Set<InlineProvider>()
		const entryListeners = new Set<(entry: Entry) => void>()
		let received = 0

		const cacheFile = (chunk: number) =>
			pluginStoragePathFor(manifest.id, `cache-${chunk}.json`)
		const cacheIndex = pluginStoragePathFor(manifest.id, 'cache-index.json')
		const journal = createJournal({
			storage: jsonStorage,
			cache: {
				take: () => engine.takeChanges(),
				markAll: () => engine.markAll(),
				file: cacheFile,
				index: cacheIndex,
			},
			report,
		})
		const settings = () => journal.state().settings
		const files = createFiles({
			enabled: () => settings().saveAttachments,
			entries: () => journal.state().entries,
			report,
		})
		cleanup(files.stop)
		configureAlerts(entries => journal.remove(entries))

		/** Whether AML put this deleted message back in the chat itself (asked only after the start). */
		const putBack = (channelId: string, id: string) =>
			inline.isKept(channelId, id)
		const engine = createEngine({
			settings,
			currentUserId: getCurrentUserId,
			channel: getChannel,
			stored: getMessage,
			loaded: isLoaded,
			record(entry) {
				// Discord's copy of a chat on the phone can still hold a message deleted earlier, so the
				// same deletion (and its alerts) would come back after a restart.
				const { id, channelId } = entry.before
				const again = journal
					.state()
					.entries.some(
						logged =>
							logged.kind === entry.kind &&
							logged.before.id === id &&
							logged.before.channelId === channelId &&
							(entry.kind === 'deleted' ||
								(logged.before.content === entry.before.content &&
									logged.after?.content === entry.after?.content)),
					)
				if (again) return
				journal.record(entry)
				files.logged(entry)
				for (const listener of entryListeners) {
					try {
						listener(entry)
					} catch (error) {
						report(error)
					}
				}
			},
			present(channelId, ids, at) {
				const shown = new Set(ids)
				const wrong = journal.state().entries.filter(
					entry =>
						entry.kind === 'deleted' &&
						entry.at < at &&
						entry.before.channelId === channelId &&
						shown.has(entry.before.id) &&
						// A deleted message AML put back in the chat is not proof it still exists.
						!putBack(channelId, entry.before.id),
				)
				journal.remove(wrong)
			},
		})

		const inline = createInline({
			settings,
			entries: () => journal.state().entries,
			providers,
			report,
			remove: entries => journal.remove(entries),
			files,
		})

		// Ignoring: an id list in the settings, plus a name for each so the list stays readable.
		const ignoredIds = () => [
			...new Set(
				settings()
					.ignoredIds.split(/[\s,]+/)
					.filter(Boolean),
			),
		]
		function toggleIgnored(id: string, scope?: IgnoreScope) {
			const ids = ignoredIds()
			const ignoredTargets = { ...settings().ignoredTargets }
			if (ids.includes(id)) {
				delete ignoredTargets[id]
			} else {
				const target = describeTarget(id, scope)
				if (target.scope)
					ignoredTargets[id] = { scope: target.scope, name: target.name ?? id }
			}
			journal.update({
				ignoredIds: (ids.includes(id)
					? ids.filter(other => other !== id)
					: [...ids, id]
				).join(', '),
				ignoredTargets,
			})
		}
		const nameFor = (id: string) =>
			describeTarget(id).name ?? settings().ignoredTargets[id]?.name

		const api: AmlApi = {
			getEntries: () => journal.state().entries,
			subscribe: journal.subscribe,
			onEntry(listener) {
				entryListeners.add(listener)
				return () => void entryListeners.delete(listener)
			},
			remove: entries => journal.remove(entries),
			jump,
			showDetails,
			notify,
			addInlineProvider(provider) {
				providers.add(provider)
				inline.refresh()
				return () => {
					providers.delete(provider)
					inline.refresh()
				}
			},
			refreshInline: inline.refresh,
			components: {
				HistoryView,
				ColorRows,
				Swatch,
			},
		}

		// Message Actions reads the menu of one logged deleted and one edited message, so its list
		// also has this plugin's buttons. The set is shared by name, without a dependency.
		const sampleProviders = ((
			globalThis as Record<string, unknown>
		).__messageActionsSamples ??= new Set()) as Set<() => unknown[]>
		const offerSamples = () =>
			(['deleted', 'edited'] as const).flatMap(kind => {
				const entry = [...journal.state().entries]
					.reverse()
					.find(item => item.kind === kind)
				return entry
					? [
							{
								label: `${kind} message (logged)`,
								channelId: entry.before.channelId,
								messageId: entry.before.id,
							},
						]
					: []
			})
		sampleProviders.add(offerSamples)
		cleanup(() => sampleProviders.delete(offerSamples))

		const saved = await jsonStorage.get()
		// Versions before 3.3.0 saved everything in storage.json. It is read only when there is no
		// backup copy to start from (it can be too big to read), then deleted.
		const oldFile = pluginStoragePathFor(manifest.id)
		const hadOld = await exists(oldFile).catch(() => false)
		let old: Partial<Data> | undefined
		if (hadOld && !saved?.entries?.length && !hasBackup()) {
			try {
				old = JSON.parse(await readFile(oldFile)) as Partial<Data>
			} catch {
				// Too big or broken: the settings start from the defaults.
			}
		}
		const fromOld = journal.load(old ?? saved)
		// Saved files of entries that are gone (cleared, past the retention) are removed.
		void files.load()
		cleanup(journal.subscribe(files.prune))
		// The cache is read one file at a time after the start, so no read is ever large.
		const chunks = await readIndex(cacheIndex)
		engine.startAfter(chunks)
		const singleFile = pluginStoragePathFor(manifest.id, 'cache.json')
		const startedAt = Date.now()
		let stopped = false
		cleanup(() => {
			stopped = true
		})
		const pause = (ms: number) =>
			new Promise<void>(resolve => setTimeout(resolve, Math.max(0, ms)))
		void (async () => {
			// Discord draws its first screen first: the cache can be tens of thousands of messages.
			await pause(1500)
			if (stopped) return
			// One file of the 3.3.0 test version.
			const hadSingle = await exists(singleFile).catch(() => false)
			const extra = hadSingle ? await readCache(singleFile) : []
			if (settings().rememberReceived) {
				const files: { chunk: number; messages: Snapshot[] }[] = []
				for (const chunk of chunks) {
					files.push({
						chunk,
						messages: await readCache(cacheFile(chunk), bytes =>
							journal.cacheFileRead(chunk, bytes),
						),
					})
					// One file at a time, so Discord stays responsive while they are read.
					await pause(50)
					if (stopped) return
				}
				engine.restoreSaved(files)
				engine.restore([...fromOld, ...extra])
			} else {
				for (const chunk of chunks)
					await rm(cacheFile(chunk)).catch(() => false)
				if (chunks.length) await rm(cacheIndex).catch(() => false)
			}
			if (fromOld.length || extra.length) await journal.flush()
			if (hadSingle) await rm(singleFile)
			// The chats Discord loaded meanwhile are compared with the cache once both are there.
			await pause(startedAt + 3000 - Date.now())
			if (!stopped) catchUp()
		})().catch(report)
		if (hadOld) {
			// Saved in the new files first, then the old one goes.
			void journal
				.flush(true)
				.then(() => rm(oldFile))
				.catch(report)
		}

		// A swipe away from the app kills it without stopping the plugin: save when it goes to the background.
		const appState = AppState.addEventListener('change', state => {
			if (state !== 'active') void journal.flush(true)
		})
		cleanup(() => appState.remove())

		// Registered first, so it runs last: save, then drop everything held in memory.
		cleanup(async () => {
			try {
				await journal.flush(true)
			} finally {
				engine.clear()
				journal.reset()
				dismissAll()
				setController(undefined)
			}
		})

		// One listener sees every dispatch, so capture always runs before the inline handler
		// can turn a MESSAGE_DELETE into a redraw.
		const handlers: Record<
			string,
			(payload: FluxMessageEvent) => FluxMessageEvent | undefined
		> = {
			MESSAGE_CREATE: inline.onCreate,
			MESSAGE_UPDATE: payload => payload,
			MESSAGE_DELETE: inline.onDelete,
			MESSAGE_DELETE_BULK: inline.onDeleteBulk,
			// Changes made while the app was in the background arrive here, not as MESSAGE_* events.
			BACKGROUND_SYNC_CHANNEL_MESSAGES: inline.onBackgroundSync,
			// Channel loads: capture finds deletions missed while offline, then retained ones are put back.
			LOAD_MESSAGES_SUCCESS: inline.onLoaded as never,
			LOAD_MESSAGES_SUCCESS_CACHED: inline.onLoaded as never,
			// The chat as saved on the phone, shown first after a restart.
			LOCAL_MESSAGES_LOADED: inline.onLoaded as never,
			// Replying to a deleted message: its saved files go into the chat bar.
			CREATE_PENDING_REPLY: inline.onReply,
			DELETE_PENDING_REPLY: payload => {
				const { channelId } = payload as { channelId?: string }
				if (channelId) inline.replyDone(channelId)
				return payload
			},
		}
		cleanup(
			onAnyFluxEventDispatched(payload => {
				const handle = handlers[payload.type]
				if (!handle || isSynthetic(payload)) return payload
				const event = payload as unknown as FluxMessageEvent
				if (event.type === 'MESSAGE_CREATE') received++
				// A local delete is the user dismissing a message on this device, never a deletion.
				if (
					event.type === 'MESSAGE_DELETE' &&
					(event as { local?: boolean }).local
				)
					return inline.onDismiss(event) as typeof payload | undefined
				try {
					if (engine.observe(event)) journal.touched()
				} catch (error) {
					report(error)
				}
				return handle(event) as typeof payload | undefined
			}),
		)

		inline.start()
		cleanup(inline.stop)

		// Discord may load the open channel before this plugin listens (or while its data loads), so
		// the channels it already holds are compared with what was seen before, once it settled.
		function catchUp() {
			try {
				let seen = false
				for (const channelId of new Set(
					engine.snapshot().map(snapshot => snapshot.channelId),
				)) {
					const page = heldPage(channelId)
					if (page && engine.learnPage(page.event, page.fromServer)) seen = true
				}
				if (seen) journal.touched()
			} catch (error) {
				report(error)
			}
		}

		let previous = journal.state()
		cleanup(
			journal.subscribe(() => {
				const current = journal.state()
				const restyled = InlineKeys.some(
					key => current.settings[key] !== previous.settings[key],
				)
				if (restyled || current.entries.length < previous.entries.length)
					inline.refresh()
				const before = previous.settings
				const now = current.settings
				if (
					now.onlySelectedServers !== before.onlySelectedServers ||
					now.serverIds !== before.serverIds ||
					now.keepDMs !== before.keepDMs
				) {
					engine.prune()
					journal.touched()
				}
				previous = current
			}),
		)

		cleanup(
			installMenus({
				subscribe: journal.subscribe,
				version: journal.state,
				nameFor,
				isIgnored: id => ignoredIds().includes(id),
				toggleIgnored,
				entriesFor: (channelId, messageId) =>
					journal
						.state()
						.entries.filter(
							entry =>
								entry.before.channelId === channelId &&
								entry.before.id === messageId,
						),
				inspect: entries => showDetails(entries[0], entries),
				compare: entries => showDiff(entries),
				remove: entries => journal.remove(entries),
				report,
			}),
		)

		setController({
			journal,
			HistoryView: api.components.HistoryView,
			ignored: () =>
				ignoredIds().map(id => {
					const target = describeTarget(
						id,
						settings().ignoredTargets[id]?.scope,
					)
					return {
						id,
						scope: target.scope,
						name: target.name ?? settings().ignoredTargets[id]?.name ?? id,
					}
				}),
			toggleIgnored: id => toggleIgnored(id),
			capture: () =>
				`${received} new messages received this session · ${engine.size()} cached messages.`,
			cache: () => ({
				size: engine.size(),
				limit: engine.limit(),
				...journal.cacheFiles(),
				attachments: files.stats(),
			}),
			clearHistory: () => journal.remove(journal.state().entries),
			clearAttachments: () => files.clear(),
			clearCache() {
				engine.clear()
				journal.touched()
				void journal.flush()
			},
			confirm: confirm,
			notify: (title, content) => notify(title, undefined, content),
		})
		live = api
		cleanup(() => {
			live = undefined
		})
	},
	SettingsComponent,
})
