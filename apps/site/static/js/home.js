import { installs } from './app.js'
import { countUp } from './motion.js'

const data = await installs()
const line = document.getElementById('hero-numbers')
if (data && line) {
	const parts = []
	if (data.people) parts.push([data.people, 'people used them this week'])
	if (data.posts.suggestion) parts.push([data.posts.suggestion, 'ideas posted'])
	const reports = (data.posts.bug ?? 0) + (data.posts.conflict ?? 0)
	if (reports) parts.push([reports, 'bugs reported'])
	if (parts.length) {
		line.innerHTML = `${parts.map(([, text]) => `<b>0</b> ${text}`).join(', ')}.`
		line.hidden = false
		const numbers = line.querySelectorAll('b')
		parts.forEach(([n], i) => countUp(numbers[i], n))
	}
}

// The newest open poll, when there is one.
import('./polls.js').then(({ mountPolls }) =>
	mountPolls({
		onEmpty: (_, empty) => {
			document.getElementById('home-poll').hidden = empty
		},
	}),
)
