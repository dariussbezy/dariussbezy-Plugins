export interface Settings {
	/** Primary color as #rrggbb, or empty. */
	primary: string
	/** Secondary color as #rrggbb, or empty. */
	secondary: string
	/** Short description of the look the AI should aim for. */
	hint: string
	groqKey: string
	/** Model that looks at the banner pictures (needs vision). */
	visionModel: string
	/** Text-only model, used when the vision model is not available. */
	model: string
}

export const DefaultSettings: Settings = {
	primary: '',
	secondary: '',
	hint: '',
	groqKey: '',
	visionModel: 'qwen/qwen3.8-27b',
	model: 'openai/gpt-oss-120b',
}
