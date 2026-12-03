import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { AlertActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { Linking, ScrollView } from 'react-native'
import manifest from '../manifest.json'
import { MediaApps, StatusOptions } from './apps'
import { refresh, restorePlayer, useMusic } from './music'
import { APP_URL, androidBridge } from './native'
import { Player } from './player'
import { presenceReady } from './presence'
import { openSearch } from './search'
import { ButtonIds, setSetting, useSettings } from './shared'
import { reconnect } from './spotify'
import type { ComponentProps } from 'react'
import type {
	ButtonId,
	PlayerMode,
	Settings,
	TransparencyLevel,
} from './shared'

type RowProps = Omit<ComponentProps<typeof Design.TableRow>, 'icon'> & {
	icon: string
}
type SwitchProps = Omit<
	ComponentProps<typeof Design.TableSwitchRow>,
	'icon'
> & {
	icon: string
}

const DOWNLOAD_ALERT = 'music-controls-download'

/** Warns about Play Protect before the APK opens, so the "App blocked" screen is no surprise. */
function confirmDownload() {
	const close = () => AlertActionCreators.dismissAlert(DOWNLOAD_ALERT)
	AlertActionCreators.openAlert(
		DOWNLOAD_ALERT,
		<Design.AlertModal
			title="Before you install"
			content={
				'Android may say "App blocked to protect your device". This is normal: Google Play Protect shows it for every app installed from outside Google Play that asks for notification access, and Music Controls needs that access to see what plays in other apps.\n\nThe app has no internet access, so it cannot send your data anywhere.\n\nIf it is blocked: open the Play Store, tap your profile picture, then Play Protect, tap the gear icon and turn off Scan apps with Play Protect. Install the app, then turn scanning on again. The app keeps working.'
			}
			actions={
				<>
					<Design.AlertActionButton
						text="Download the app"
						onPress={() => {
							close()
							void Linking.openURL(APP_URL)
						}}
					/>
					<Design.AlertActionButton
						text="Cancel"
						variant="secondary"
						onPress={close}
					/>
				</>
			}
		/>,
	)
}

const Row = ({ icon, ...props }: RowProps) => (
	<Design.TableRow
		subLabelLineClamp={5}
		{...props}
		icon={<TableRowAssetIcon name={icon} />}
	/>
)
const SwitchRow = ({ icon, ...props }: SwitchProps) => (
	<Design.TableSwitchRow {...props} icon={<TableRowAssetIcon name={icon} />} />
)

const BUTTON_LABELS: Record<ButtonId, { label: string; icon: string }> = {
	Shuffle: { label: 'Shuffle', icon: 'ArrowsLeftRightIcon' },
	Previous: { label: 'Previous', icon: 'ArrowSmallLeftIcon' },
	Play: { label: 'Play / pause', icon: 'PlayIcon' },
	Next: { label: 'Next', icon: 'ArrowSmallRightIcon' },
	Repeat: { label: 'Repeat', icon: 'RefreshIcon' },
	Search: { label: 'Search (Spotify)', icon: 'MagnifyingGlassIcon' },
}

const GUIDE: [string, string, string][] = [
	[
		'Which apps',
		'MusicIcon',
		'Spotify works on Android and iOS through the Spotify account linked in Discord > Connections. Every other music app (YouTube Music, SoundCloud, Deezer, modded clients...) works on Android with the Music Controls app (APK).',
	],
	[
		'Playback controls',
		'PlayIcon',
		'Pause, resume, skip and go back. Tap or drag the progress bar to seek. Long-press the song to open it in the app that plays. Spotify may require Premium for playback controls.',
	],
	[
		'Shuffle and repeat',
		'ArrowsLeftRightIcon',
		'Only the buttons the playing app supports are shown: an app without shuffle, repeat, previous or next gets no button for it, and seeking is off where the app does not allow it. Search is shown for Spotify, playing or paused, and while no other app plays.',
	],
	[
		'Search and queue',
		'MagnifyingGlassIcon',
		'Spotify only. Tap a result to play it now, or use the buttons on the row to play it next or add it to the queue.',
	],
	[
		'Listening status',
		'MusicIcon',
		'Android only, off by default. While a music app plays, your profile shows Listening to the app, with the song, the artist and the time. Music apps and their modded builds are recognised; any other app counts once you switch it on under Media apps, or with Any media. The first word, the name and both lines can be changed. It updates every few seconds while Discord is in the background and clears when the music stops.',
	],
	[
		'Swipe the player',
		'ChevronSmallDownIcon',
		'Swipe left or right to hide it for this music session, then tap the music button beside the YouBar buttons to restore it. Drag the card up or down, or tap its handle, to switch between closed, small and expanded.',
	],
	[
		'Animated wave',
		'WaveformIcon',
		'Turn Animated waves on for a moving wave or off for the standard slider. Motion pauses with playback and respects Reduce Motion.',
	],
	[
		'Setting up the app',
		'DownloadIcon',
		'Install the Music Controls app and open it: it walks you through each step and shows a check mark when one is done. If Android says notification access is a restricted setting, open App info for Music Controls, tap ⋮, choose Allow restricted settings and turn it on again. When a new version of the app is out, the app offers it. If Google Play Protect says the app is blocked, turn off Scan apps in Play Store > profile picture > Play Protect > gear icon, install the app, then turn scanning on again.',
	],
	[
		'Automatic hiding',
		'EyeSlashIcon',
		'The player disappears when nothing plays or after five minutes paused, and returns when playback resumes.',
	],
]

function ButtonGroup({ mode }: { mode: PlayerMode }) {
	const settings = useSettings()
	return (
		<Design.TableRowGroup
			title={
				mode === 'expanded'
					? 'Expanded player buttons'
					: 'Compact player buttons'
			}
		>
			{ButtonIds.map(id => {
				const key = `${mode}${id}` as keyof Settings &
					`${PlayerMode}${ButtonId}`
				return (
					<SwitchRow
						key={key}
						icon={BUTTON_LABELS[id].icon}
						label={BUTTON_LABELS[id].label}
						value={settings[key] as boolean}
						onValueChange={value => setSetting(key, value)}
					/>
				)
			})}
		</Design.TableRowGroup>
	)
}

export default function SettingsComponent() {
	const settings = useSettings()
	const music = useMusic()

	return (
		<ScrollView keyboardShouldPersistTaps="handled">
			<Page>
				<Design.Stack spacing={24}>
					<Design.TableRowGroup title="Spotify · Android and iOS">
						<Row
							icon="LinkIcon"
							label={music.spotifyConnected ? 'Connected' : 'Connection status'}
							subLabel={music.spotifyStatus}
						/>
						<Row
							icon="LinkIcon"
							label="Reconnect"
							subLabel="Use the Spotify account already linked to Discord. No app needed."
							arrow
							onPress={() => {
								reconnect()
							}}
						/>
						<Row
							icon="MagnifyingGlassIcon"
							label="Search Spotify"
							subLabel="Find a song, then play it now, play it next or add it to the queue."
							arrow
							onPress={openSearch}
						/>
					</Design.TableRowGroup>
					<Design.TableRowGroup title="Other music apps · Android only">
						{androidBridge ? (
							<>
								<Row
									icon={music.bridgeConnected ? 'CircleCheckIcon' : 'LinkIcon'}
									label={
										music.bridgeConnected ? 'Connected' : 'Connection status'
									}
									subLabel={music.bridgeStatus}
								/>
								<Row
									icon="DownloadIcon"
									label="Download the Music Controls app"
									subLabel="Needed for every music app except Spotify. Not for iPhone. Opens the APK in your browser."
									arrow
									onPress={confirmDownload}
								/>
								<Row
									icon="ShieldIcon"
									label={'If Android says "App blocked"'}
									subLabel={
										'Android shows this for any app installed from outside Google Play that asks for notification access. Music Controls needs that access: it is the only way Android lets an app see what plays in other apps. The app has no internet access, so it cannot send your data anywhere; it only passes the song to Discord on your phone.\n\nTo install it:\n1. Open the Play Store, tap your profile picture, then Play Protect.\n2. Tap the gear icon and turn off Scan apps with Play Protect.\n3. Install the Music Controls app again.\n4. Go back to Play Protect and turn scanning on again. The app keeps working.'
									}
									subLabelLineClamp={12}
								/>
								{presenceReady() && (
									<SwitchRow
										icon="MusicIcon"
										label="Listening status"
										subLabel="Show Listening to the app that plays, with the song and its time, on your profile. Spotify shows its own."
										value={settings.listeningStatus}
										onValueChange={value => {
											setSetting('listeningStatus', value)
											// Shows or clears the status right away.
											setTimeout(() => void refresh(), 100)
										}}
									/>
								)}
							</>
						) : (
							<Row
								icon="WarningIcon"
								label="Not available on iPhone"
								subLabel="iOS does not let Discord read or control music from other apps, and the Music Controls app (APK) is Android only. Spotify works through Discord."
							/>
						)}
						<Row
							icon="RefreshIcon"
							label="Refresh playback"
							arrow
							onPress={() => void refresh()}
						/>
					</Design.TableRowGroup>
					{androidBridge && <MediaApps />}
					{androidBridge && presenceReady() && settings.listeningStatus && (
						<StatusOptions />
					)}
					<Design.TableRowGroup title="Player">
						<SwitchRow
							icon="ChevronSmallDownIcon"
							label="Compact player"
							subLabel="Start with the compact player. Tap the song to expand it."
							value={settings.compact}
							onValueChange={value => setSetting('compact', value)}
						/>
						<SwitchRow
							icon="MusicIcon"
							label="Always show player"
							subLabel="Keep a small bar on screen when nothing is playing, with Spotify search."
							value={settings.alwaysShow}
							onValueChange={value => setSetting('alwaysShow', value)}
						/>
						<SwitchRow
							icon="WaveformIcon"
							label="Animated waves"
							subLabel="On: animated waves. Off: the standard slider."
							value={settings.animatedWave}
							onValueChange={value => setSetting('animatedWave', value)}
						/>
						<SwitchRow
							icon="SparklesIcon"
							label="Transparent"
							subLabel="A see-through player that shows the chat behind it."
							value={settings.transparent}
							onValueChange={value => setSetting('transparent', value)}
						/>
						{music.dismissed && (
							<Row
								icon="MusicIcon"
								label="Restore player"
								subLabel="Show the player you swiped away."
								arrow
								onPress={restorePlayer}
							/>
						)}
					</Design.TableRowGroup>
					{settings.transparent && (
						<Design.TableRowGroup>
							<SwitchRow
								icon="EyeDropperIcon"
								label="Frosted glass"
								subLabel="On: milky frosted glass with a bright top sheen. Off: clear glass that only tints the chat behind it."
								value={settings.frosted}
								onValueChange={value => setSetting('frosted', value)}
							/>
						</Design.TableRowGroup>
					)}
					{settings.transparent && (
						<Design.TableRadioGroup<TransparencyLevel>
							title="Transparency"
							value={settings.transparency}
							onChange={value => setSetting('transparency', value)}
						>
							<Design.TableRadioRow label="Low" value="low" />
							<Design.TableRadioRow label="Medium" value="medium" />
							<Design.TableRadioRow
								label="High"
								value="high"
								subLabel="Most see-through."
							/>
						</Design.TableRadioGroup>
					)}
					<ButtonGroup mode="expanded" />
					<ButtonGroup mode="compact" />
					<Design.TableRowGroup title="Expanded player preview">
						<Player previewMode="expanded" />
					</Design.TableRowGroup>
					<Design.TableRowGroup title="Compact player preview">
						<Player previewMode="compact" />
					</Design.TableRowGroup>
					<Design.TableRowGroup title="Quick guide">
						{GUIDE.map(([label, icon, subLabel]) => (
							<Row key={label} icon={icon} label={label} subLabel={subLabel} />
						))}
					</Design.TableRowGroup>
					<Design.Stack align="center">
						<Design.Text variant="text-xs/normal" color="text-muted">
							{`Music Controls ${manifest.version}`}
						</Design.Text>
					</Design.Stack>
				</Design.Stack>
			</Page>
		</ScrollView>
	)
}
