import { startStatsFor, withStats } from '../../../lib/stats-ui'
import manifest from '../manifest.json'
import SettingsComponent from './settings'
import { DefaultSettings } from './shared'
import type { Settings } from './shared'

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	start({ cleanup, jsonStorage }) {
		// Nothing to patch: the plugin only has a settings page. Like every other plugin it still
		// has a start, so Discord treats it as running and always opens its settings.
		cleanup(startStatsFor(manifest, jsonStorage))
	},
	SettingsComponent: withStats(manifest, SettingsComponent),
})
