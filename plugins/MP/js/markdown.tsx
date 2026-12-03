import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { Text as NativeText, View } from 'react-native'
import type { ReactNode } from 'react'
import type { TextStyle } from 'react-native'

// custom: Discord has no public component that renders message markdown, so the preview draws the
// common formatting itself with nested text.

const colors = () => Tokens.default.colors as unknown as Record<string, unknown>

const INLINE: [RegExp, (match: RegExpExecArray, key: number) => ReactNode][] = [
	[/\*\*([\s\S]+?)\*\*/, (m, k) => span(k, m[1], { fontWeight: '700' })],
	[
		/__([\s\S]+?)__/,
		(m, k) => span(k, m[1], { textDecorationLine: 'underline' }),
	],
	[
		/~~([\s\S]+?)~~/,
		(m, k) => span(k, m[1], { textDecorationLine: 'line-through' }),
	],
	[
		/\*([^*\s][\s\S]*?)\*|_([^_\s][\s\S]*?)_/,
		(m, k) => span(k, m[1] ?? m[2], { fontStyle: 'italic' }),
	],
	[
		/`([^`]+)`/,
		(m, k) => (
			<NativeText
				key={k}
				style={{
					fontFamily: 'Menlo',
					backgroundColor: colors().BACKGROUND_MOD_NORMAL as string,
				}}
			>
				{m[1]}
			</NativeText>
		),
	],
	[
		/\|\|([\s\S]+?)\|\|/,
		(m, k) => (
			<NativeText
				key={k}
				style={{ backgroundColor: colors().BACKGROUND_MOD_NORMAL as string }}
			>
				{inline(m[1])}
			</NativeText>
		),
	],
	[
		/\[([^\]]+)\]\((<?https?:\/\/[^)\s]+>?)\)/,
		(m, k) => (
			<NativeText key={k} style={{ color: colors().TEXT_LINK as string }}>
				{inline(m[1])}
			</NativeText>
		),
	],
	[
		/<(@!?|#)(\d+)>|(https?:\/\/\S+)/,
		(m, k) => (
			<NativeText key={k} style={{ color: colors().TEXT_LINK as string }}>
				{m[3] ?? (m[1] === '#' ? '#channel' : '@user')}
			</NativeText>
		),
	],
]

function span(key: number, text: string, style: TextStyle) {
	return (
		<NativeText key={key} style={style}>
			{inline(text)}
		</NativeText>
	)
}

/** Inline formatting: the earliest match first, then the rest of the text. */
function inline(text: string): ReactNode[] {
	const out: ReactNode[] = []
	let rest = text
	let key = 0
	while (rest) {
		let best: {
			at: number
			match: RegExpExecArray
			draw: (typeof INLINE)[0][1]
		} | null = null
		for (const [pattern, draw] of INLINE) {
			const match = pattern.exec(rest)
			if (match && (!best || match.index < best.at))
				best = { at: match.index, match, draw }
		}
		if (!best) {
			out.push(rest)
			break
		}
		if (best.at) out.push(rest.slice(0, best.at))
		out.push(best.draw(best.match, key++))
		rest = rest.slice(best.at + best.match[0].length)
	}
	return out
}

/** A message as it will look once sent: headings, quotes, lists, code blocks and inline styles. */
export function Preview({ text }: { text: string }) {
	const blocks: ReactNode[] = []
	const lines = text.split('\n')
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]
		if (line.startsWith('```')) {
			const code: string[] = []
			for (i++; i < lines.length && !lines[i].startsWith('```'); i++)
				code.push(lines[i])
			blocks.push(
				<View
					key={i}
					style={{
						backgroundColor: colors().BACKGROUND_MOD_NORMAL as string,
						borderRadius: 4,
						padding: 6,
					}}
				>
					<Design.Text variant="text-sm/normal" style={{ fontFamily: 'Menlo' }}>
						{code.join('\n')}
					</Design.Text>
				</View>,
			)
			continue
		}
		const heading = /^(#{1,3}) (.*)$/.exec(line)
		if (heading) {
			const variant = (
				['heading-xl/bold', 'heading-lg/bold', 'heading-md/bold'] as const
			)[heading[1].length - 1]
			blocks.push(
				<Design.Text key={i} variant={variant}>
					{inline(heading[2])}
				</Design.Text>,
			)
			continue
		}
		const subtext = /^-# (.*)$/.exec(line)
		if (subtext) {
			blocks.push(
				<Design.Text key={i} variant="text-xs/normal" color="text-muted">
					{inline(subtext[1])}
				</Design.Text>,
			)
			continue
		}
		const quote = /^> ?(.*)$/.exec(line)
		const item = /^\s*[-*] (.*)$/.exec(line)
		blocks.push(
			<View
				key={i}
				style={
					quote
						? {
								borderLeftWidth: 3,
								borderLeftColor: colors().BACKGROUND_MOD_NORMAL as string,
								paddingLeft: 8,
							}
						: undefined
				}
			>
				<Design.Text variant="text-md/normal">
					{item ? '•  ' : ''}
					{inline(quote ? quote[1] : item ? item[1] : line)}
					{!line ? ' ' : ''}
				</Design.Text>
			</View>,
		)
	}
	return <View style={{ gap: 2 }}>{blocks}</View>
}
