import { Design } from '@valenced/discord/design'
import { ScrollView } from 'react-native'
import { nextField } from './shared'
import type { ReactNode } from 'react'

export type Selection = { start: number; end: number }

type Fill = { label: string; text: (messages: string[]) => string }
type Format =
	| { label: string; wrap: [string, string]; sample: string }
	| { label: string; line: string }

const FILLS: Fill[] = [
	{ label: 'Text box', text: messages => nextField('input', messages) },
	{ label: 'Pick a member', text: messages => nextField('user', messages) },
	{ label: 'Mention me', text: () => '{me}' },
	{ label: 'My name', text: () => '{username}' },
	{ label: 'This channel', text: () => '{channel}' },
	{ label: 'Who I reply to', text: () => '{replyto}' },
	{ label: 'Their name', text: () => '{replyname}' },
	{ label: 'Their message', text: () => '{replytext}' },
	{ label: 'Date', text: () => '{date}' },
	{ label: 'Time', text: () => '{time}' },
	{ label: "Time in everyone's zone", text: () => '{timestamp}' },
	{ label: 'Random word', text: () => '{random:hi|hello|hey}' },
]

const FORMATS: Format[] = [
	{ label: 'Bold', wrap: ['**', '**'], sample: 'bold' },
	{ label: 'Italic', wrap: ['*', '*'], sample: 'italic' },
	{ label: 'Underline', wrap: ['__', '__'], sample: 'underline' },
	{ label: 'Strike', wrap: ['~~', '~~'], sample: 'strike' },
	{ label: 'Spoiler', wrap: ['||', '||'], sample: 'spoiler' },
	{ label: 'Code', wrap: ['`', '`'], sample: 'code' },
	{ label: 'Link', wrap: ['[', '](https://)'], sample: 'link text' },
	{ label: 'Title', line: '# ' },
	{ label: 'Small text', line: '-# ' },
	{ label: 'Quote', line: '> ' },
	{ label: 'List', line: '- ' },
]

/** Puts `text` at the cursor (replacing what is selected), or at the end when the cursor is unknown. */
function put(message: string, selection: Selection | undefined, text: string) {
	const start = Math.min(selection?.start ?? message.length, message.length)
	const end = Math.min(selection?.end ?? start, message.length)
	const before = message.slice(0, start)
	// A fill-in typed after a word gets a space, so it does not stick to it.
	const gap = before && !/\s$/.test(before) && text.startsWith('{') ? ' ' : ''
	return before + gap + text + message.slice(end)
}

function format(
	message: string,
	selection: Selection | undefined,
	item: Format,
) {
	const start = Math.min(selection?.start ?? message.length, message.length)
	const end = Math.min(selection?.end ?? start, message.length)
	if ('line' in item) {
		const lineStart = message.lastIndexOf('\n', start - 1) + 1
		if (message.startsWith(item.line, lineStart)) return message
		return message.slice(0, lineStart) + item.line + message.slice(lineStart)
	}
	const chosen = message.slice(start, end) || item.sample
	return (
		message.slice(0, start) +
		item.wrap[0] +
		chosen +
		item.wrap[1] +
		message.slice(end)
	)
}

function Row({ title, children }: { title: string; children: ReactNode }) {
	return (
		<Design.Stack spacing={6}>
			<Design.Text variant="text-xs/semibold" color="text-muted">
				{title}
			</Design.Text>
			<ScrollView
				horizontal
				showsHorizontalScrollIndicator={false}
				keyboardShouldPersistTaps="always"
			>
				<Design.Stack direction="horizontal" spacing={8}>
					{children}
				</Design.Stack>
			</ScrollView>
		</Design.Stack>
	)
}

/** Buttons that add fill-ins and formatting to a message, so nothing has to be typed by hand. */
export function InsertBar({
	message,
	messages,
	selection,
	onChange,
}: {
	message: string
	/** Every message of the command, so a new box gets a name no other one uses. */
	messages: string[]
	selection: Selection | undefined
	onChange: (text: string) => void
}) {
	return (
		<Design.Stack spacing={8}>
			<Row title="Add to the message">
				{FILLS.map(item => (
					<Design.Button
						key={item.label}
						text={item.label}
						size="sm"
						variant="secondary"
						onPress={() =>
							onChange(put(message, selection, item.text(messages)))
						}
					/>
				))}
			</Row>
			<Row title="Formatting (on the selected text, or a sample)">
				{FORMATS.map(item => (
					<Design.Button
						key={item.label}
						text={item.label}
						size="sm"
						variant="secondary"
						onPress={() => onChange(format(message, selection, item))}
					/>
				))}
			</Row>
		</Design.Stack>
	)
}
