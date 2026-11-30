import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { battery, estimate, restartBattery } from './battery'
import { displayName, formatMs } from './monitor'
import { clockTime, minutes, Row } from './ui'
import type { BatterySession } from './battery'

/** Percent with one decimal below 10%, e.g. "0.4%" or "12%". */
function percent(fraction: number) {
	const value = fraction * 100
	if (value > 0 && value < 0.1) return 'under 0.1%'
	return value < 10 ? `${value.toFixed(1)}%` : `${Math.round(value)}%`
}

const level = (fraction: number) => `${Math.round(fraction * 100)}%`

function Summary({
	session,
	title,
}: {
	session: BatterySession
	title: string
}) {
	const used = Math.max(0, session.startLevel - session.lastLevel)
	return (
		<Row
			icon="CircleInformationIcon"
			label={title}
			subLabel={`${level(session.startLevel)} → ${level(session.lastLevel)} (${percent(used)} used) in ${minutes(session.lastAt - session.startedAt)}, since ${clockTime(session.startedAt).slice(0, 5)}. Discord open ${minutes(session.openMs)}: about ${percent(session.openUsed)} while open, ${percent(session.closedUsed)} while closed or asleep.`}
			subLabelLineClamp={5}
		/>
	)
}

/** Estimated battery use per plugin since the phone was last unplugged. */
export function BatteryUse() {
	const [showAll, setShowAll] = useState(false)
	const session = battery.current
	const previous = battery.previous

	if (battery.available === false && !session)
		return (
			<Design.TableRowGroup title="Battery">
				<Row
					icon="WarningIcon"
					label="Battery level not available"
					subLabel={`Discord did not report the battery level on this phone${battery.error ? ` (${battery.error})` : ''}, so no estimate can be made.`}
				/>
			</Design.TableRowGroup>
		)

	if (!session)
		return (
			<Design.TableRowGroup title="Battery">
				<Row
					icon="ClockIcon"
					label="Reading the battery"
					subLabel="The first reading is taken a moment after Discord opens."
				/>
			</Design.TableRowGroup>
		)

	const plugins = estimate(session)
	const pluginsUsed = plugins.reduce((sum, item) => sum + item.used, 0)
	const shown = showAll ? plugins : plugins.slice(0, 6)

	return (
		<Design.TableRowGroup title="Battery since unplugged (estimate)">
			<Summary session={session} title="This session" />
			{plugins.length ? (
				shown.map(item => (
					<Row
						key={item.id}
						icon="AnalyticsIcon"
						label={`${displayName(item.id)} · about ${percent(item.used)}`}
						subLabel={`${formatMs(item.ms)} of JS thread time while Discord was open (${percent(item.ms / Math.max(1, session.openMs))} of that time).`}
					/>
				))
			) : (
				<Row
					icon="CircleInformationIcon"
					label="No plugin time yet"
					subLabel="Keep Discord open for a few minutes while the battery goes down."
				/>
			)}
			{plugins.length > 6 && (
				<Row
					icon={showAll ? 'ChevronSmallUpIcon' : 'ChevronSmallDownIcon'}
					label={showAll ? 'Show fewer' : `Show all ${plugins.length} plugins`}
					onPress={() => setShowAll(!showAll)}
				/>
			)}
			{session.openUsed > 0 && (
				<Row
					icon="PhoneIcon"
					label={`Discord itself, the screen and the rest · about ${percent(Math.max(0, session.openUsed - pluginsUsed))}`}
					subLabel="Of the battery used while Discord was open, what plugins did not account for."
				/>
			)}
			{previous && <Summary session={previous} title="Last session" />}
			<Row
				icon="CircleInformationIcon"
				label="How this is worked out"
				subLabel="Phones only tell battery use per app, so each plugin gets the share of the battery used while Discord was open that matches the share of time it kept the JS thread busy. Network use and the screen cannot be split per plugin. A new session starts when the phone has been charged."
				subLabelLineClamp={6}
			/>
			<Row
				icon="RefreshIcon"
				label="Start a new session"
				subLabel="Count from now, without waiting for the phone to charge."
				onPress={restartBattery}
			/>
		</Design.TableRowGroup>
	)
}
