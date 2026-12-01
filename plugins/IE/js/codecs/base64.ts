const ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const CODES = Uint8Array.from(ALPHABET, char => char.charCodeAt(0))
const LOOKUP = new Uint8Array(128).fill(255)
for (let i = 0; i < 64; i++) LOOKUP[CODES[i]] = i

/** Decodes base64 (line breaks and padding are skipped). */
export function fromBase64(text: string): Uint8Array {
	const out = new Uint8Array(Math.ceil((text.length * 3) / 4))
	let o = 0
	let bits = 0
	let count = 0
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		const value = code < 128 ? LOOKUP[code] : 255
		if (value === 255) continue
		bits = (bits << 6) | value
		count++
		if (count === 4) {
			out[o++] = (bits >> 16) & 255
			out[o++] = (bits >> 8) & 255
			out[o++] = bits & 255
			bits = 0
			count = 0
		}
	}
	if (count === 2) out[o++] = (bits >> 4) & 255
	else if (count === 3) {
		out[o++] = (bits >> 10) & 255
		out[o++] = (bits >> 2) & 255
	}
	return out.subarray(0, o)
}

export function toBase64(bytes: Uint8Array): string {
	const length = bytes.length
	const ascii = new Uint8Array(Math.ceil(length / 3) * 4)
	let o = 0
	let i = 0
	for (; i + 2 < length; i += 3) {
		const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
		ascii[o++] = CODES[n >> 18]
		ascii[o++] = CODES[(n >> 12) & 63]
		ascii[o++] = CODES[(n >> 6) & 63]
		ascii[o++] = CODES[n & 63]
	}
	if (i < length) {
		const n = (bytes[i] << 16) | (i + 1 < length ? bytes[i + 1] << 8 : 0)
		ascii[o++] = CODES[n >> 18]
		ascii[o++] = CODES[(n >> 12) & 63]
		ascii[o++] = i + 1 < length ? CODES[(n >> 6) & 63] : 61
		ascii[o++] = 61
	}
	let text = ''
	for (let start = 0; start < ascii.length; start += 0x8000)
		text += String.fromCharCode.apply(
			null,
			ascii.subarray(start, start + 0x8000) as unknown as number[],
		)
	return text
}
