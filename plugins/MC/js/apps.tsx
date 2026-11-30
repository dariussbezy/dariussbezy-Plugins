import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { refresh, useMusic } from './music'
import { listeningApp, statusNameOf } from './presence'
import { forgetApp, MaxApps, setApp, setSetting, useSettings } from './shared'
import type { StatusType } from './shared'

const icon = (name: string) => <TableRowAssetIcon name={name} />

const PackagePattern = /^[a-zA-Z][\w]*(\.[\w]+)+$/

const StatusWords: Record<StatusType, string> = {
	listening: 'Listening to',
	playing: 'Playing',
	watching: 'Watching',
}

/** Shows or clears the status right away after a change. */
const soon = () => setTimeout(() => void refresh(), 100)

/** How the listening status looks: the first word, the name and the two lines. */
export function StatusOptions() {
	const settings = useSettings()
	const { playback } = useMusic()
	const name = statusNameOf(playback, settings)
	const example = name
		? `Now: ${StatusWords[settings.statusType]} ${name}`
		: playback?.source === 'bridge'
			? `${playback.app ?? 'This app'} does not get a status. Switch it on under Media apps, or turn on Any media.`
			: 'Play something in a music app to see the status here.'
	return (
		<>
			<Design.TableRadioGroup<StatusType>
				title="Status type"
				value={settings.statusType}
				onChange={value => {
					setSetting('statusType', value)
					soon()
				}}
			>
				{(Object.keys(StatusWords) as StatusType[]).map(type => (
					<Design.TableRadioRow
						key={type}
						label={StatusWords[type]}
						value={type}
					/>
				))}
			</Design.TableRadioGroup>
			<Design.TableRowGroup title="Status text">
				<Design.TableRow
					icon={icon('MusicIcon')}
					label="Preview"
					subLabel={example}
					subLabelLineClamp={3}
				/>
				<Design.TableSwitchRow
					icon={icon('ImageIcon')}
					label="Show the cover"
					subLabel="The song's cover, or the app's logo when none is found."
					value={settings.statusCover}
					onValueChange={(value: boolean) => {
						setSetting('statusCover', value)
						soon()
					}}
				/>
				<Design.TableSwitchRow
					icon={icon('ClockIcon')}
					label="Show the time bar"
					value={settings.statusTime}
					onValueChange={(value: boolean) => {
						setSetting('statusTime', value)
						soon()
					}}
				/>
			</Design.TableRowGroup>
			<Design.Stack spacing={12}>
				<Design.TextInput
					label={`Name after "${StatusWords[settings.statusType]}"`}
					placeholder="The app's name, like YouTube Music"
					value={settings.statusName}
					maxLength={128}
					onChange={(value: string) => setSetting('statusName', value)}
					onBlur={soon}
				/>
				<Design.TextInput
					label="First line"
					placeholder="{title}"
					value={settings.statusDetails}
					maxLength={128}
					onChange={(value: string) => setSetting('statusDetails', value)}
					onBlur={soon}
				/>
				<Design.TextInput
					label="Second line"
					placeholder="{artist}"
					value={settings.statusState}
					maxLength={128}
					onChange={(value: string) => setSetting('statusState', value)}
					onBlur={soon}
				/>
				<Design.Text variant="text-xs/normal" color="text-muted">
					Leave a field empty for the default. Use {'{title}'}, {'{artist}'},{' '}
					{'{album}'} and {'{app}'} for the song's details, or write any text.
				</Design.Text>
			</Design.Stack>
		</>
	)
}

/** Every app that played media, with whether it shows in the player and in the status. */
export function MediaApps() {
	const settings = useSettings()
	const [open, setOpen] = useState<string | null>(null)
	const [adding, setAdding] = useState('')
	const entries = Object.entries(settings.apps).sort(([, a], [, b]) =>
		a.name.localeCompare(b.name),
	)
	const valid = PackagePattern.test(adding.trim())
	const full = entries.length >= MaxApps

	return (
		<>
			<Design.TableRowGroup title="Media apps · Android only">
				<Design.TableSwitchRow
					icon={icon('PlayIcon')}
					label="Any media"
					subLabel="Off: only music apps get a status. On: every app that plays (videos, podcasts, browsers) counts, unless you switch it off below."
					value={settings.anyMedia}
					onValueChange={(value: boolean) => {
						setSetting('anyMedia', value)
						soon()
					}}
				/>
				{entries.length === 0 && (
					<Design.TableRow
						icon={icon('CircleInformationIcon')}
						label="No apps yet"
						subLabel="Apps appear here the first time they play while the Music Controls app is connected. You can also add one by its package name below."
						subLabelLineClamp={4}
					/>
				)}
				{entries.map(([pkg, app]) => {
					const music = listeningApp(pkg, app.name)
					const status = app.status || settings.anyMedia
					return (
						<Design.TableRow
							key={pkg}
							icon={icon(app.player ? 'MusicIcon' : 'EyeSlashIcon')}
							label={app.name}
							subLabel={[
								app.player ? 'In the player' : 'Hidden from the player',
								status
									? `status: ${app.label.trim() || settings.statusName.trim() || music || app.name}`
									: 'no status',
							].join(' · ')}
							subLabelLineClamp={2}
							arrow
							onPress={() => setOpen(open === pkg ? null : pkg)}
						/>
					)
				})}
			</Design.TableRowGroup>
			{open && settings.apps[open] && (
				<Design.TableRowGroup title={settings.apps[open].name}>
					<Design.TableRow
						icon={icon('CircleInformationIcon')}
						label="Package"
						subLabel={open}
					/>
					<Design.TableSwitchRow
						icon={icon('MusicIcon')}
						label="Show in the player"
						value={settings.apps[open].player}
						onValueChange={(player: boolean) => {
							setApp(open, { player })
							soon()
						}}
					/>
					<Design.TableSwitchRow
						icon={icon('UserIcon')}
						label="Show in your status"
						subLabel={
							settings.anyMedia
								? 'Any media is on, so every app counts.'
								: 'Counts as music for the listening status.'
						}
						value={settings.apps[open].status || settings.anyMedia}
						disabled={settings.anyMedia}
						onValueChange={(status: boolean) => {
							setApp(open, { status })
							soon()
						}}
					/>
					<Design.TableRow
						icon={icon('TrashIcon')}
						label="Forget this app"
						subLabel="It is added again the next time it plays."
						onPress={() => {
							forgetApp(open)
							setOpen(null)
						}}
					/>
				</Design.TableRowGroup>
			)}
			{open && settings.apps[open] && (
				<Design.TextInput
					label={`Name in the status for ${settings.apps[open].name}`}
					placeholder={
						settings.statusName.trim() ||
						listeningApp(open, settings.apps[open].name) ||
						settings.apps[open].name
					}
					value={settings.apps[open].label}
					maxLength={128}
					onChange={(label: string) => setApp(open, { label })}
					onBlur={soon}
				/>
			)}
			<Design.Stack spacing={8}>
				<Design.TextInput
					label="Add an app by package name"
					placeholder="com.example.music"
					value={adding}
					maxLength={200}
					status={adding.trim() && !valid ? 'error' : undefined}
					errorMessage={
						adding.trim() && !valid
							? 'A package name looks like com.example.music.'
							: undefined
					}
					onChange={setAdding}
				/>
				<Design.Button
					text={full ? `At most ${MaxApps} apps` : 'Add app'}
					variant="secondary"
					disabled={!valid || full}
					onPress={() => {
						const pkg = adding.trim()
						setApp(pkg, { status: true })
						setAdding('')
						setOpen(pkg)
						soon()
					}}
				/>
			</Design.Stack>
		</>
	)
}
