import { Design } from '@valenced/discord/design'
import { onFluxEventDispatched } from '@valenced/discord/flux'
import {
	cloneElement,
	createElement,
	isValidElement,
	useSyncExternalStore,
} from 'react'
import { startStatsFor, withStats } from '../../../lib/stats-ui'
import manifest from '../manifest.json'
import { ProbeKey, probeState } from './probe'
import { arrange, iconsOf, sectionsOf } from './reorder'
import SettingsComponent from './settings'
import {
	bindStorage,
	DefaultSettings,
	getSettings,
	remember,
	snapshot,
	subscribe,
} from './shared'
import type { ReactElement, ReactNode } from 'react'
import type { Settings } from './shared'

type Component = (props: unknown) => ReactNode
type SheetProps = { children?: ReactNode }

const SHEET_KEY = 'MessageLongPressActionSheet'

const nameOf = (component: unknown) => {
	const named = component as { displayName?: string; name?: string } | null
	return named?.displayName ?? named?.name
}

/** Applies `visit` to the first ActionSheet in the tree. */
function mapSheet(
	node: ReactNode,
	visit: (sheet: ReactElement<SheetProps>) => ReactNode,
	depth = 0,
): ReactNode {
	if (depth > 12) return node
	if (Array.isArray(node)) {
		let changed = false
		const next = node.map(child => {
			const result = mapSheet(child, visit, depth + 1)
			if (result !== child) changed = true
			return result
		})
		return changed ? next : node
	}
	if (!isValidElement<SheetProps>(node)) return node
	if (node.type === Design.ActionSheet || nameOf(node.type) === 'ActionSheet')
		return visit(node)
	const children = mapSheet(node.props.children, visit, depth + 1)
	return children === node.props.children
		? node
		: cloneElement(node, { children })
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	SettingsComponent: withStats(manifest, SettingsComponent),
	start({ cleanup, jsonStorage, logger }) {
		cleanup(startStatsFor(manifest, jsonStorage, logger))
		bindStorage(jsonStorage)
		const wrappers = new WeakMap<Component, Component>()

		const wrap = (Sheet: Component): Component => {
			let wrapped = wrappers.get(Sheet)
			if (wrapped) return wrapped
			wrapped = function MessageActionsSheet(props) {
				useSyncExternalStore(subscribe, snapshot, snapshot)
				const tree = Sheet(props)
				try {
					const { order, hidden, removed, customized, hideReactions } =
						getSettings()
					return mapSheet(tree, sheet => {
						remember(
							sectionsOf(sheet.props.children),
							iconsOf(sheet.props.children),
						)
						if (!customized && !hideReactions) return sheet
						return cloneElement(sheet, {
							...(hideReactions ? { header: null } : {}),
							...(customized
								? {
										children: arrange(
											sheet.props.children,
											order,
											new Set([...hidden, ...removed]),
										),
									}
								: {}),
						})
					})
				} catch (error) {
					logger.error('Message Actions failed:', error)
					return tree
				}
			}
			wrappers.set(Sheet, wrapped)
			return wrapped
		}

		probeState.live = true
		cleanup(
			() => {
				probeState.live = false
				bindStorage(undefined)
			},
			// openLazy dispatches the finished sheet, after every plugin wrapped it, so changing it here
			// keeps Message Actions outermost and it sees (and can move) the rows of every plugin.
			onFluxEventDispatched('SHOW_ACTION_SHEET' as never, payload => {
				const event = payload as unknown as { key?: unknown; content?: unknown }
				if (event.key !== SHEET_KEY || !isValidElement(event.content))
					return payload
				const content = event.content as ReactElement<Record<string, unknown>>
				// A scan from the settings: hand over the sheet and block the dispatch, so nothing opens.
				const probe = content.props[ProbeKey]
				if (typeof probe === 'function') {
					try {
						probe(content.type, content.props)
					} catch (error) {
						logger.error('Message Actions scan failed:', error)
					}
					return undefined
				}
				if (typeof content.type !== 'function') return payload
				return {
					...payload,
					content: createElement(wrap(content.type as Component), {
						...content.props,
						key: content.key ?? undefined,
					}),
				}
			}),
		)
	},
})
