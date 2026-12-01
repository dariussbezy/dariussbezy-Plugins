import { installs } from './app.js'

const data = await installs()
const line = document.getElementById('hero-numbers')
if (data && line) {
	const parts = []
	if (data.people) parts.push(`<b>${data.people.toLocaleString('en')}</b> people used them this week`)
	const fixed = (data.posts.bug ?? 0) + (data.posts.conflict ?? 0)
	if (data.posts.suggestion) parts.push(`<b>${data.posts.suggestion}</b> ideas posted`)
	if (fixed) parts.push(`<b>${fixed}</b> bugs reported`)
	if (parts.length) {
		line.innerHTML = `${parts.join(', ')}.`
		line.hidden = false
	}
}
