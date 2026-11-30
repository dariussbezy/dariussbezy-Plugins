import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import {
	addSettingsItemToSection,
	onSettingsModulesLoaded,
	refreshSettings,
	registerSettingsItem,
} from '@valenced/discord/modules/settings'
import { createElement } from 'react'
import { startStatsFor, withStats } from '../../../lib/stats-ui'
import manifest from '../manifest.json'
import { DefaultAiSettings } from './ai'
import { startBattery } from './battery'
import { install, state } from './monitor'
import SettingsComponent from './settings'
import type { AiSettings } from './ai'

/** The row under Valenced, Plugins and Themes in Discord's settings. */
const SettingsKey = 'DARIUSS_PERFORMANCE_MONITOR'
const Settings = withStats(manifest, SettingsComponent)
/** The plugin's storage, for the page opened from that row. */
let screenStorage: unknown
function PerformanceIcon() {
	return createElement(TableRowAssetIcon, { name: 'AnalyticsIcon' })
}
function SettingsScreen() {
	return createElement(Settings, { api: { jsonStorage: screenStorage } })
}

export default plugin<{ jsonStorage: AiSettings }>({
	// Holds the Groq key and model of the AI review.
	jsonStorage: { load: true, default: DefaultAiSettings },
	// Runs before other plugins init and start, so the hooks they add then are timed.
	// After it stops, hooks it wrapped call straight through until Discord reloads.
	preInit({ cleanup, plugin, unscoped }) {
		state.startedLate = plugin.startedLate
		cleanup(install(unscoped))
	},
	// Valenced registers the settings page when it sees a plugin become started. Without a start
	// lifecycle that happens at once during boot, before its settings screen listens, so the page
	// would not open. An empty start lets the status change arrive a tick later, like other plugins.
	async start({ logger, cleanup, jsonStorage }) {
		cleanup(startStatsFor(manifest, jsonStorage, logger))
		// Battery readings for the per-plugin estimate, while Discord is open.
		try {
			cleanup(startBattery())
		} catch (error) {
			logger.error('Battery estimate could not start:', error)
		}
		const saved = await jsonStorage.get()
		// Light mode is a saved choice: apply it as soon as the settings are read.
		state.sampleEvery = saved?.lightMode ? 10 : 1
		screenStorage = jsonStorage
		// Its own row in the Valenced section of Discord's settings, opening the same page.
		cleanup(
			onSettingsModulesLoaded(() => {
				cleanup(
					registerSettingsItem(SettingsKey, {
						parent: null,
						type: 'route',
						IconComponent: PerformanceIcon,
						useTitle: () => 'Performance Monitor',
						screen: {
							route: SettingsKey,
							getComponent: () => SettingsScreen,
						},
					} as never),
					addSettingsItemToSection('VALENCED', SettingsKey, -1),
				)
				refreshSettings()
			}),
		)
	},
	SettingsComponent: Settings,
})
