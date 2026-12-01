// A small Markdown renderer for the plugin READMEs: headings, paragraphs, lists, tables, code,
// bold, italic and links. Everything is escaped first, so a README cannot add its own HTML.

const esc = value =>
	String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function inline(text, base) {
	const codes = []
	let out = esc(text).replace(/`([^`]+)`/g, (_, code) => {
		codes.push(code)
		return `\u0000${codes.length - 1}\u0000`
	})
	out = out
		.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
			const url = /^https?:/.test(href) ? href : href.startsWith('#') ? href : base + href.replace(/^\.\//, '')
			const external = /^https?:/.test(url)
			return `<a href="${url}"${external ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`
		})
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
		.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>')
	return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`)
}

export function markdown(source, { base = '', skipTitle = false, skipFirstParagraph = '' } = {}) {
	const lines = String(source).replace(/\r\n?/g, '\n').split('\n')
	const html = []
	let i = 0
	let skippedTitle = !skipTitle
	let skippedLead = !skipFirstParagraph
	while (i < lines.length) {
		const line = lines[i]
		if (!line.trim()) {
			i++
			continue
		}
		const fence = line.match(/^```/)
		if (fence) {
			const code = []
			i++
			while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
			i++
			html.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`)
			continue
		}
		const heading = line.match(/^(#{1,4})\s+(.*)/)
		if (heading) {
			i++
			if (!skippedTitle && heading[1].length === 1) {
				skippedTitle = true
				continue
			}
			const level = Math.min(4, heading[1].length + 1)
			html.push(`<h${level}>${inline(heading[2], base)}</h${level}>`)
			continue
		}
		if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
			const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
			const head = cells(line)
			i += 2
			const body = []
			while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(cells(lines[i++]))
			html.push(
				`<div class="table"><table><thead><tr>${head.map(c => `<th>${inline(c, base)}</th>`).join('')}</tr></thead><tbody>${body
					.map(r => `<tr>${r.map(c => `<td>${inline(c, base)}</td>`).join('')}</tr>`)
					.join('')}</tbody></table></div>`,
			)
			continue
		}
		const listItem = /^\s*([-*]|\d+\.)\s+/
		if (listItem.test(line)) {
			const ordered = /^\s*\d+\./.test(line)
			const items = []
			while (i < lines.length && (listItem.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
				if (listItem.test(lines[i])) items.push(lines[i].replace(listItem, ''))
				else items[items.length - 1] += ` ${lines[i].trim()}`
				i++
			}
			const tag = ordered ? 'ol' : 'ul'
			html.push(`<${tag}>${items.map(it => `<li>${inline(it, base)}</li>`).join('')}</${tag}>`)
			continue
		}
		if (/^>\s?/.test(line)) {
			const quote = []
			while (i < lines.length && /^>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ''))
			html.push(`<blockquote>${inline(quote.join(' '), base)}</blockquote>`)
			continue
		}
		const paragraph = []
		while (
			i < lines.length &&
			lines[i].trim() &&
			!/^(#{1,4}\s|```|\s*([-*]|\d+\.)\s+|>\s?)/.test(lines[i]) &&
			!/^\s*\|/.test(lines[i])
		)
			paragraph.push(lines[i++].trim())
		const text = paragraph.join(' ')
		if (!skippedLead) {
			skippedLead = true
			if (text.replace(/\W/g, '').toLowerCase() === skipFirstParagraph.replace(/\W/g, '').toLowerCase()) continue
		}
		html.push(`<p>${inline(text, base)}</p>`)
	}
	return html.join('\n')
}
