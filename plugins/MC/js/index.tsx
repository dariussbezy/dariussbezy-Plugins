import { startStatsFor, withStats } from '../../../lib/stats-ui'
import manifest from '../manifest.json'
import { clearBridge } from './bridge'
import { patchYouBar } from './inject'
import { startMusic } from './music'
import { closeSearch } from './search'
import SettingsComponent from './settings'
import { DefaultSettings, setStorage } from './shared'
import { watchSvg } from './transparent'
import type { Settings } from './shared'

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: {
		load: true,
		default: DefaultSettings,
	},
	async start({ logger, cleanup, jsonStorage, plugin }) {
		cleanup(startStatsFor(manifest, jsonStorage, logger))
		await jsonStorage.get()
		setStorage(jsonStorage)

		// Spotify works everywhere; the Music Controls app (Android only) is started inside startMusic.
		cleanup(() => setStorage(undefined), clearBridge, closeSearch, startMusic())
		// The waves, the rim light and the frosted sheen are drawn with Discord's SVG kit.
		try {
			cleanup(watchSvg())
		} catch (error) {
			logger.error('SVG kit lookup failed:', error)
		}
		patchYouBar(cleanup, error => plugin.reportError(error))

		// The YouBar is already rendered when the plugin starts late; it cannot be re-patched live.
		if (plugin.startedLate) plugin.requireReload()
	},
	SettingsComponent: withStats(manifest, SettingsComponent),
})
