import { anchorOf, distance, parseHex, readable, toHex } from './color'
import { pngDataUrl } from './image'
import type { Analysis } from './color'
import type { Pixels } from './png'

const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions'
const TIMEOUT_MS = 45_000
/** The primary color may drift this far from the banner's bottom edge before it is pulled back. */
const MAX_SEAM = 40

export class AiError extends Error {}

export interface Choice {
	primary: string
	secondary: string
	reason: string
	/** What was sent and who decided, for the user to read. */
	report: string
}

const PROMPT = `You choose the two theme colors of a Discord profile.
Discord draws the profile as a banner image with a vertical gradient below it. "primary" is the color at the TOP of that gradient, right under the banner. "secondary" is the color at the BOTTOM of it, far below. Never swap them: the gradient goes from primary to secondary. White text sits on the profile, so both colors must be dark enough to read white text on (lightness below about 50%), and a dark banner must get dark colors, never pale ones.
You may also get pictures of the banner (several frames if it is animated): look at them closely, especially the bottom edge, the colors along it and the mood of the whole picture. Trust what you see together with the measurements. The measurements of the whole banner are: lowerBannerGrids is a coarse picture of the lower 45% of the banner (for each sampled frame: 4 rows by 8 columns of hex colors, top row first, left to right), plus the bottom-edge color (also for the left, middle and right third), the average of five horizontal bands from top to bottom, the overall average, the main colors with their share, suggestedStart (a safe start for primary), and a short hint from the user about the look they want. If the banner is animated, every number already covers frames sampled across the whole animation, and bottomEdgePerSampledFrame shows how the bottom edge changes over time: choose colors that work for the whole loop.
Think about how the banner looks, then decide. The most important thing is the seam: the profile body starts exactly where the banner's bottom edge ends, so primary must look like the banner just kept going down. Use bottomEdgeMostCommonColors and the bottom rows of the grid; when a dark frame surrounds a bright picture, continue the dark frame, not the picture.
- primary must continue the banner: stay close to suggestedStart and to the colors in the bottom rows of the grid, so the banner flows into the profile with no visible seam, and it must be at least as dark as the banner overall.
- secondary is where the gradient ends. Choose an exact shade that fits the banner and the hint, usually a deeper or more saturated relative of primary or a hue from the banner's palette. It should not be lighter than primary. Do not just copy primary unless the hint asks for it.
- Follow the hint for the overall mood and main colors, but never at the cost of a seam with the banner.
Answer with only one JSON object: {"primary":"#rrggbb","secondary":"#rrggbb","reason":"one short sentence"}.`

function readError(status: number, text: string) {
	const detail = /"message"\s*:\s*"([^"]{1,200})/.exec(text)?.[1]
	const extra = detail ? `: ${detail}` : ''
	if (status === 401)
		return 'Groq did not accept the API key. Check it and try again.'
	if (status === 429)
		return 'Groq rate limit reached. Wait a minute and try again, or pick a smaller model.'
	if (status === 404 || status === 400)
		return `Groq did not accept the request${extra}. The model may no longer exist: type another model id.`
	if (status >= 500)
		return `Groq had a problem on its side (${status}). Try again in a moment.`
	return `Groq returned error ${status}${extra}.`
}

/** Asks the model for two colors that fit the banner and the hint. Only numbers are sent, never the image. */
export async function pickWithAi(
	key: string,
	visionModel: string,
	model: string,
	analysis: Analysis,
	hint: string,
	images: Pixels[],
): Promise<Choice> {
	if (!key.trim()) throw new AiError('Add your Groq API key first.')
	const facts = {
		animated: analysis.frameCount > 1,
		framesInBanner: analysis.frameCount,
		bottomEdge: analysis.edge,
		bottomEdgeMostCommonColors: analysis.edgeClusters,
		bottomEdgeLeftMiddleRight: analysis.zones,
		bottomEdgePerSampledFrame: analysis.frames,
		bandsTopToBottom: analysis.vertical,
		lowerBannerGrids: analysis.grids,
		suggestedStart: toHex(anchorOf(analysis)),
		average: analysis.average,
		mainColors: analysis.palette,
		hint: hint.trim() || 'No hint: match the banner.',
	}
	const payload = JSON.stringify(facts)
	// With pictures the model sees the banner itself, so the bulky grids are left out: the free
	// plan allows only a few thousand input tokens per minute and each picture costs about 2000.
	const lite = JSON.stringify({
		...facts,
		lowerBannerGrids: undefined,
		bandsTopToBottom: undefined,
	})

	/** One request. A reasoning model can spend its whole budget thinking, so the budget is generous. */
	const pictures = images.map(pngDataUrl)
	const ask = async (
		modelName: string,
		effort: string | null,
		maxTokens: number,
		pictureCount: number,
	) => {
		// Evenly spread over the pictures there are (the first and the middle one for two).
		const chosen = Array.from(
			{ length: Math.min(pictureCount, pictures.length) },
			(_, i) =>
				pictures[
					Math.floor(
						(i * pictures.length) / Math.min(pictureCount, pictures.length),
					)
				],
		)
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
		try {
			const response = await fetch(ENDPOINT, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${key.trim()}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					model: modelName.trim(),
					temperature: 0.2,
					max_tokens: maxTokens,
					...(effort && /gpt-oss/i.test(modelName)
						? { reasoning_effort: effort }
						: {}),
					messages: [
						{ role: 'system', content: PROMPT },
						{
							role: 'user',
							content:
								chosen.length > 0
									? [
											{ type: 'text', text: lite },
											...chosen.map(url => ({
												type: 'image_url',
												image_url: { url },
											})),
										]
									: payload,
						},
					],
				}),
				signal: controller.signal,
			})
			const text = await response.text()
			if (!response.ok) throw new AiError(readError(response.status, text))
			let content = ''
			let finish = ''
			try {
				const choice = (
					JSON.parse(text) as {
						choices?: {
							finish_reason?: string
							message?: { content?: string | null }
						}[]
					}
				).choices?.[0]
				content = choice?.message?.content ?? ''
				finish = choice?.finish_reason ?? ''
			} catch {
				throw new AiError('Groq sent an answer that could not be read.')
			}
			return { content, finish }
		} catch (error) {
			if (error instanceof AiError) throw error
			if (controller.signal.aborted)
				throw new AiError('Groq took too long to answer. Try again.')
			throw new AiError('Could not reach Groq. Check your internet connection.')
		} finally {
			clearTimeout(timer)
		}
	}

	const parse = (content: string) => {
		// Some models write their reasoning first, inside <think> tags: only the answer counts.
		const answer = content.replace(/<think>[\s\S]*?<\/think>/g, '')
		const json =
			/\{[^{}]*"primary"[^{}]*\}/.exec(answer)?.[0] ??
			/\{[\s\S]*\}/.exec(answer)?.[0]
		let record: Record<string, unknown> = {}
		try {
			record = json ? (JSON.parse(json) as Record<string, unknown>) : {}
		} catch {
			// The caller treats missing colors as a failed try.
		}
		return {
			record,
			primary: parseHex(String(record.primary ?? '')),
			secondary: parseHex(String(record.secondary ?? '')),
		}
	}

	// First the model that can see the banner pictures; if it is unavailable or gives no colors,
	// the text model decides from the measurements.
	let last = { content: '', finish: '' }
	let result = parse('')
	let looked = false
	let visionProblem = ''
	const sizeOf = () =>
		`${sentCount} picture(s), about ${Math.round((pictures.slice(0, sentCount).reduce((sum, url) => sum + url.length, 0) * 0.75) / 1024)} KB`
	let usedVision = visionModel.trim()
	let sentCount = 0
	if (pictures.length > 0 && usedVision) {
		const tryVision = async (name: string) => {
			try {
				sentCount = 2
				last = await ask(name, null, 4000, 2)
			} catch (error) {
				// "Request too large" on tokens per minute: one picture costs half as much.
				if (
					!(
						error instanceof AiError &&
						/too large|tokens per minute|413/i.test(error.message)
					)
				)
					throw error
				sentCount = 1
				last = await ask(name, null, 4000, 1)
			}
			result = parse(last.content)
			looked = !!(result.primary && result.secondary)
			usedVision = name
		}
		try {
			try {
				await tryVision(usedVision)
			} catch (error) {
				// The model was retired: ask Groq which models exist now and take the newest Qwen
				// (the vision family on Groq), then try once more.
				if (
					!(
						error instanceof AiError &&
						/does not exist|no longer exist|access/i.test(error.message)
					)
				)
					throw error
				const found = await findVisionModel(key)
				if (!found || found === usedVision) throw error
				await tryVision(found)
			}
		} catch (error) {
			// A wrong key or the rate limit would fail the text model too: report those right away.
			if (error instanceof AiError && /API key|rate limit/i.test(error.message))
				throw error
			visionProblem = error instanceof Error ? error.message : String(error)
		}
	}
	if (!looked)
		for (const [effort, tokens] of [
			['medium', 6000],
			['low', 3000],
			[null, 1500],
		] as const) {
			last = await ask(model, effort, tokens, 0)
			result = parse(last.content)
			if (result.primary && result.secondary) break
		}
	const { record, primary, secondary } = result
	if (!primary || !secondary)
		throw new AiError(
			`The model did not answer with two colors (finish: ${last.finish || 'unknown'}, answer: "${last.content.slice(0, 120)}"). Try another model.`,
		)

	// The model must not break the seam with the banner or readability: pull a color back if it does.
	const edge = anchorOf(analysis)
	let safe = readable(primary)
	const limit = analysis.frameCount > 1 ? MAX_SEAM * 1.5 : MAX_SEAM
	if (edge && distance(safe, edge) > limit)
		safe = [
			(safe[0] + edge[0]) / 2,
			(safe[1] + edge[1]) / 2,
			(safe[2] + edge[2]) / 2,
		]
	return {
		report: looked
			? `Sent ${sizeOf()} to ${usedVision}, it looked at them`
			: `${pictures.length > 0 ? `Sent ${sizeOf()} to ${usedVision}: ${visionProblem || 'no usable answer'}. ` : 'No pictures to send. '}Decided by ${model.trim()} from the measurements`,
		primary: toHex(safe),
		secondary: toHex(readable(secondary)),
		reason:
			(looked
				? '(looked at your banner) '
				: visionProblem
					? '(vision model unavailable, used measurements) '
					: '(used measurements) ') +
			(typeof record.reason === 'string' ? record.reason.slice(0, 300) : ''),
	}
}

/** Asks Groq for its model list and picks the newest Qwen model, the family that accepts images there. */
async function findVisionModel(key: string): Promise<string | null> {
	try {
		const response = await fetch('https://api.groq.com/openai/v1/models', {
			headers: { Authorization: `Bearer ${key.trim()}` },
		})
		if (!response.ok) return null
		const ids = ((await response.json()) as { data?: { id?: string }[] }).data
			?.map(model => model.id ?? '')
			.filter(id => /^qwen\/qwen\d+(\.\d+)?-\d+b/i.test(id))
		if (!ids?.length) return null
		const version = (id: string) =>
			Number(/qwen(\d+(?:\.\d+)?)/i.exec(id)?.[1] ?? 0)
		return ids.sort((a, b) => version(b) - version(a))[0]
	} catch {
		return null
	}
}
