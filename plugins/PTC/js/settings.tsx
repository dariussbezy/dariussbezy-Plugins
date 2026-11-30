import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { ToastActionCreators } from '@valenced/discord/actions'
import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { Component, useState } from 'react'
import { Linking, ScrollView, View } from 'react-native'
import { StatsRow } from '../../../lib/stats-ui'
import manifest from '../manifest.json'
import { parseHex, suggest } from './color'
import { applyColors, readBanner, readProfile } from './discord'
import { AiError, pickWithAi } from './groq'
import { DefaultSettings } from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps, ReactNode } from 'react'
import type { Analysis } from './color'
import type { Pixels } from './png'
import type { Settings } from './shared'

const icon = (name: string) => <TableRowAssetIcon name={name} />

/** A small toast, so the result is seen even when the note is off screen. */
function say(text: string) {
	try {
		ToastActionCreators.open('profile-colors-picker', {
			text,
			variant: 'default',
		})
	} catch {
		// The note on the page still shows the result.
	}
}

const GROQ_KEYS_URL = 'https://console.groq.com/keys'
const GROQ_STEPS = [
	'1. Open console.groq.com and sign up. It is free, and Google or GitHub sign-in works.',
	'2. Open API Keys in the menu and tap Create API Key. Give it any name.',
	'3. Copy the key (it starts with gsk_) right away: Groq shows it only once.',
	'4. Paste it into the Groq API key field above.',
	'The free plan has rate limits: if they are reached, wait a minute and try again.',
].join('\n')

type Method = 'hand' | 'banner' | 'ai'

/** Ready-made pairs: primary (top) and secondary (bottom). */
const Pairs: [name: string, primary: string, secondary: string][] = [
	['Midnight', '#1B1F3B', '#0A0C1A'],
	['Crimson', '#5A0E1A', '#1A0306'],
	['Ocean', '#0F4C75', '#06223A'],
	['Forest', '#1E4D2B', '#0A1F10'],
	['Sunset', '#C8553D', '#58204A'],
	['Lavender', '#8E7CC3', '#3B2F63'],
	['Gold', '#B8860B', '#3D2B05'],
	['Mono', '#3A3A3A', '#0D0D0D'],
]

const surface = () => Tokens.default.colors.BACKGROUND_SECONDARY

// custom: Discord has no component that shows arbitrary colors.
function Dot({ color, size = 18 }: { color: string; size?: number }) {
	return (
		<View
			style={{
				width: size,
				height: size,
				borderRadius: size / 2,
				backgroundColor: color,
				borderWidth: 1,
				borderColor: Tokens.default.colors.BORDER_STRONG,
			}}
		/>
	)
}

/** One profile body: the primary color on top fading into the secondary, like on Discord. */
function Swatches({
	title,
	colors,
}: {
	title: string
	colors: readonly [string, string] | null
}) {
	const first = colors && parseHex(colors[0]) ? colors[0] : undefined
	const second = colors && parseHex(colors[1]) ? colors[1] : undefined
	return (
		// custom: a two-color profile preview; no native component draws arbitrary colors
		<View style={{ flex: 1, gap: 6 }}>
			<Design.Text variant="text-xs/semibold" color="text-muted">
				{title.toUpperCase()}
			</Design.Text>
			<View style={{ borderRadius: 14, overflow: 'hidden' }}>
				<View
					style={{
						height: 64,
						backgroundColor: first ?? surface(),
						padding: 10,
						justifyContent: 'flex-end',
					}}
				>
					<Design.Text variant="text-xs/semibold" color="text-strong">
						{first ? first.toUpperCase() : 'Not set'}
					</Design.Text>
				</View>
				<View
					style={{
						height: 40,
						backgroundColor: second ?? surface(),
						padding: 10,
						justifyContent: 'center',
					}}
				>
					<Design.Text variant="text-xs/semibold" color="text-strong">
						{second ? second.toUpperCase() : 'Not set'}
					</Design.Text>
				</View>
			</View>
		</View>
	)
}

/** Shows a settings error on screen instead of leaving the page unable to open. */
class Guard extends Component<{ children: ReactNode }, { error: string }> {
	state = { error: '' }
	static getDerivedStateFromError(error: unknown) {
		return { error: error instanceof Error ? error.message : String(error) }
	}
	render() {
		if (!this.state.error) return this.props.children
		return (
			<Page>
				<Design.Text variant="text-md/normal" color="text-muted">
					{`${manifest.name} could not draw its settings: ${this.state.error}`}
				</Design.Text>
			</Page>
		)
	}
}

export default function SettingsComponent(
	props: ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>,
) {
	return (
		<Guard>
			<Content {...props} />
		</Guard>
	)
}

function Content({
	api: { jsonStorage: storage },
}: ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>) {
	const saved = { ...DefaultSettings, ...storage.use() }
	const [primary, setPrimary] = useState(saved.primary)
	const [secondary, setSecondary] = useState(saved.secondary)
	const [hint, setHint] = useState(saved.hint)
	const [key, setKey] = useState(saved.groqKey)
	const [visionModel, setVisionModel] = useState(
		/llama-4/i.test(saved.visionModel)
			? DefaultSettings.visionModel
			: saved.visionModel,
	)
	const [model, setModel] = useState(saved.model)
	const [method, setMethod] = useState<Method>('hand')
	const [aiSetup, setAiSetup] = useState(!saved.groqKey)
	const [pictures, setPictures] = useState<Pixels[]>([])
	const [seenAs, setSeenAs] = useState('')
	const [busy, setBusy] = useState('')
	const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
	const [analysis, setAnalysis] = useState<Analysis | null>(null)
	const [savedNow, setSavedNow] = useState<readonly [string, string] | null>(
		null,
	)

	const choose = (nextPrimary: string, nextSecondary: string) => {
		setPrimary(nextPrimary)
		setSecondary(nextSecondary)
		void storage.set({ primary: nextPrimary, secondary: nextSecondary })
	}

	const fromBanner = async () => {
		setBusy('banner')
		setNote(null)
		try {
			const { analysis: read, source, images, details } = await readBanner()
			setSeenAs(details)
			setAnalysis(read)
			setPictures(images)
			const picked = suggest(read)
			choose(picked.primary, picked.secondary)
			setNote({
				text: `Picked from ${source} (${details}). Check the preview, then apply.`,
				ok: true,
			})
			say(`Picked ${picked.primary} and ${picked.secondary}.`)
		} catch (error) {
			setNote({
				text: error instanceof Error ? error.message : String(error),
				ok: false,
			})
		} finally {
			setBusy('')
		}
	}

	const withAi = async () => {
		setBusy('ai')
		setNote(null)
		try {
			let read = analysis
			let seen = pictures
			let details = seenAs
			if (!read) {
				const banner = await readBanner()
				read = banner.analysis
				seen = banner.images
				details = banner.details
				setSeenAs(details)
				setAnalysis(read)
				setPictures(seen)
			}
			const picked = await pickWithAi(key, visionModel, model, read, hint, seen)
			choose(picked.primary, picked.secondary)
			setNote({
				text: `AI picked ${picked.primary} and ${picked.secondary}${picked.reason ? `: ${picked.reason}` : '.'} Banner: ${details}. ${picked.report}.`,
				ok: true,
			})
			say(`AI picked ${picked.primary} and ${picked.secondary}.`)
		} catch (error) {
			const message =
				error instanceof AiError || error instanceof Error
					? error.message
					: String(error)
			setNote({ text: message, ok: false })
			say(`AI failed: ${message}`)
		} finally {
			setBusy('')
		}
	}

	const apply = async () => {
		setBusy('apply')
		setNote(null)
		try {
			const [one, two] = await applyColors(primary, secondary)
			setSavedNow([one, two])
			setNote({
				text: `Saved ${one} and ${two}. Reload Discord to see them on your profile.`,
				ok: true,
			})
			say(`Saved ${one} and ${two}`)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			setNote({ text: message, ok: false })
			say(`Could not save: ${message}`)
		} finally {
			setBusy('')
		}
	}

	let profile: ReturnType<typeof readProfile> = null
	try {
		profile = readProfile()
	} catch {
		// The "Now" preview just shows nothing.
	}
	const current = savedNow ?? profile?.current ?? null
	const valid = !!parseHex(primary) && !!parseHex(secondary)
	const unchanged =
		!!current &&
		current[0].toLowerCase() === primary.trim().toLowerCase() &&
		current[1].toLowerCase() === secondary.trim().toLowerCase()

	return (
		<ScrollView keyboardShouldPersistTaps="handled">
			<Page>
				<Design.Stack spacing={24}>
					<Design.TableRowGroup>
						<Design.TableRow
							icon={icon('NitroWheelIcon')}
							label="Nitro Boost subscribers only"
							subLabel="Discord saves profile colors only with Nitro. Without it you can still try colors here, but applying them fails."
							subLabelLineClamp={3}
						/>
					</Design.TableRowGroup>

					<Design.Card>
						<Design.Stack spacing={14}>
							{/* custom: the two previews side by side */}
							<View style={{ flexDirection: 'row', gap: 12 }}>
								<Swatches title="Now" colors={current} />
								<Swatches title="New" colors={[primary, secondary]} />
							</View>
							<Design.Button
								text={
									busy === 'apply'
										? 'Saving…'
										: unchanged
											? 'Already on your profile'
											: 'Apply to my profile'
								}
								disabled={!valid || busy !== '' || unchanged}
								onPress={() => void apply()}
							/>
							{/* custom: two equal buttons on one line */}
							<View style={{ flexDirection: 'row', gap: 8 }}>
								<View style={{ flex: 1 }}>
									<Design.Button
										text="Swap"
										variant="secondary"
										size="sm"
										disabled={busy !== '' || !valid}
										onPress={() => choose(secondary, primary)}
									/>
								</View>
								<View style={{ flex: 1 }}>
									<Design.Button
										text="Use current"
										variant="secondary"
										size="sm"
										disabled={busy !== '' || !current}
										onPress={() => current && choose(current[0], current[1])}
									/>
								</View>
							</View>
						</Design.Stack>
					</Design.Card>

					{note && (
						<Design.TableRowGroup>
							<Design.TableRow
								icon={icon(note.ok ? 'CircleCheckIcon' : 'WarningIcon')}
								label={note.ok ? 'Done' : 'Something went wrong'}
								subLabel={note.text}
								subLabelLineClamp={8}
							/>
						</Design.TableRowGroup>
					)}

					<Design.TableRadioGroup<Method>
						title="Pick colors"
						value={method}
						onChange={next => setMethod(next)}
					>
						<Design.TableRadioRow
							icon={icon('PaintPaletteIcon')}
							label="By hand"
							subLabel="Type two colors or tap a ready-made pair."
							value="hand"
						/>
						<Design.TableRadioRow
							icon={icon('ImageIcon')}
							label="From my banner"
							subLabel="Colors that continue your banner. No AI, nothing is sent."
							value="banner"
						/>
						<Design.TableRadioRow
							icon={icon('SparklesIcon')}
							label="With AI"
							subLabel="Groq looks at your banner and picks the shades. Needs a free key."
							value="ai"
						/>
					</Design.TableRadioGroup>

					{method === 'hand' && (
						<>
							<Design.Stack spacing={12}>
								<Design.TextInput
									label="Primary color (top)"
									description="Right under the banner."
									placeholder="#RRGGBB"
									value={primary}
									maxLength={7}
									status={
										primary.trim() && !parseHex(primary) ? 'error' : undefined
									}
									errorMessage={
										primary.trim() && !parseHex(primary)
											? 'Six hex digits, for example #2A0A0F.'
											: undefined
									}
									onChange={setPrimary}
									onBlur={() => void storage.set({ primary: primary.trim() })}
								/>
								<Design.TextInput
									label="Secondary color (bottom)"
									description="Where the gradient ends."
									placeholder="#RRGGBB"
									value={secondary}
									maxLength={7}
									status={
										secondary.trim() && !parseHex(secondary)
											? 'error'
											: undefined
									}
									errorMessage={
										secondary.trim() && !parseHex(secondary)
											? 'Six hex digits, for example #0A0306.'
											: undefined
									}
									onChange={setSecondary}
									onBlur={() =>
										void storage.set({ secondary: secondary.trim() })
									}
								/>
							</Design.Stack>
							<Design.TableRowGroup title="Ready-made pairs">
								{Pairs.map(([name, one, two]) => (
									<Design.TableRow
										key={name}
										label={name}
										subLabel={`${one} · ${two}`}
										onPress={() => choose(one, two)}
										trailing={
											// custom: the pair's two colors as dots
											<View style={{ flexDirection: 'row', gap: 6 }}>
												<Dot color={one} />
												<Dot color={two} />
											</View>
										}
									/>
								))}
							</Design.TableRowGroup>
						</>
					)}

					{method === 'banner' && (
						<Design.TableRowGroup title="From my banner">
							<Design.TableRow
								icon={icon('ImageIcon')}
								label={
									busy === 'banner'
										? 'Reading your banner…'
										: 'Pick from my banner'
								}
								subLabel="The primary continues the banner's bottom edge, so the banner flows into the profile; the secondary is a deeper shade. Animated banners use their first frame."
								subLabelLineClamp={4}
								arrow
								disabled={busy !== ''}
								onPress={() => void fromBanner()}
							/>
							<Design.TableRow
								icon={icon('CircleInformationIcon')}
								label="Your banner"
								subLabel={
									profile?.banner
										? profile.animated
											? 'An animated banner.'
											: 'A banner image.'
										: 'No banner image: set one in your profile first.'
								}
							/>
						</Design.TableRowGroup>
					)}

					{method === 'ai' && (
						<>
							<Design.Stack spacing={12}>
								<Design.TextInput
									label="Look you want"
									description="Optional. The AI still picks shades that fit the banner."
									placeholder="mostly black, a bit of red"
									value={hint}
									onChange={setHint}
									onBlur={() => void storage.set({ hint: hint.trim() })}
								/>
								<Design.Button
									text={busy === 'ai' ? 'Asking the AI…' : 'Pick with AI'}
									disabled={busy !== '' || !key.trim()}
									onPress={() => void withAi()}
								/>
							</Design.Stack>
							<Design.TableRowGroup title="AI setup">
								<Design.TableRow
									icon={icon(key.trim() ? 'CircleCheckIcon' : 'KeyIcon')}
									label={key.trim() ? 'Groq key added' : 'Add your Groq key'}
									subLabel={
										aiSetup
											? 'Tap to hide the setup'
											: 'Tap to change the key or models'
									}
									arrow={!aiSetup}
									onPress={() => setAiSetup(!aiSetup)}
								/>
								{aiSetup && (
									<Design.TableRow
										icon={icon('LinkIcon')}
										label="Open the Groq console"
										subLabel="console.groq.com/keys"
										arrow
										onPress={() => void Linking.openURL(GROQ_KEYS_URL)}
									/>
								)}
							</Design.TableRowGroup>
							{aiSetup && (
								<Design.Stack spacing={12}>
									<Design.TextInput
										label="Groq API key"
										description="Stored only in this plugin on your phone and sent only to Groq, with your banner picture."
										placeholder="gsk_..."
										value={key}
										secureTextEntry
										onChange={setKey}
										onBlur={() => void storage.set({ groqKey: key.trim() })}
									/>
									<Design.TextInput
										label="Vision model"
										description="Looks at your banner (up to 3 frames if animated). Any Groq model that accepts images."
										value={visionModel}
										onChange={setVisionModel}
										onBlur={() =>
											void storage.set({
												visionModel:
													visionModel.trim() || DefaultSettings.visionModel,
											})
										}
									/>
									<Design.TextInput
										label="Backup text model"
										description="Used from the colors alone when the vision model is unavailable."
										value={model}
										onChange={setModel}
										onBlur={() =>
											void storage.set({
												model: model.trim() || DefaultSettings.model,
											})
										}
									/>
									<Design.TableRowGroup>
										<Design.TableRow
											icon={icon('CircleInformationIcon')}
											label="How to get a free Groq key"
											subLabel={GROQ_STEPS}
											subLabelLineClamp={12}
										/>
									</Design.TableRowGroup>
								</Design.Stack>
							)}
						</>
					)}

					<StatsRow />
					<Design.Text
						variant="text-xs/normal"
						color="text-muted"
						style={{ textAlign: 'center' }}
					>
						{`${manifest.name} ${manifest.version}`}
					</Design.Text>
				</Design.Stack>
			</Page>
		</ScrollView>
	)
}
