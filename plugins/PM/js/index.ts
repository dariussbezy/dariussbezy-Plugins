import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import {
	addSettingsItemToSection,
	onSettingsModulesLoaded,
	refreshSettings,
	registerSettingsItem,
} from '@valenced/discord/modules/settings'
import { createElement } from 'react'
import { DefaultAiSettings } from './ai'
import { install, state } from './monitor'
import SettingsComponent from './settings'
import type { AiSettings } from './ai'
import type { AiStorage } from './review'

/** The row under Valenced, Plugins and Themes in Discord's settings. */
const SettingsKey = 'DARIUSS_PERFORMANCE_MONITOR'
/** The plugin's storage, for the page opened from that row. */
let screenStorage: AiStorage | undefined
function PerformanceIcon() {
	return createElement(TableRowAssetIcon, { name: 'AnalyticsIcon' })
}
function SettingsScreen() {
	return createElement(
		SettingsComponent,
		screenStorage ? { api: { jsonStorage: screenStorage } } : {},
	)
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
	async start({ cleanup, jsonStorage }) {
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
	SettingsComponent,
})
