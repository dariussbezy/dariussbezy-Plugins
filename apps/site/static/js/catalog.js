import { installs } from './app.js'

const search = document.getElementById('q')
const chips = [...document.querySelectorAll('.chip')]
const rows = [...document.querySelectorAll('.prow')]
const groups = [...document.querySelectorAll('.group')]
const empty = document.getElementById('no-results')
let category = ''

function apply() {
	const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
	let shown = 0
	for (const row of rows) {
		const match = (!category || row.dataset.category === category) && words.every(w => row.dataset.search.includes(w))
		row.hidden = !match
		if (match) shown++
	}
	for (const group of groups) group.hidden = !group.querySelector('.prow:not([hidden])')
	empty.hidden = shown > 0
	const params = new URLSearchParams()
	if (search.value) params.set('q', search.value)
	if (category) params.set('category', category)
	history.replaceState(null, '', params.size ? `?${params}` : location.pathname)
}

for (const chip of chips)
	chip.addEventListener('click', () => {
		category = chip.dataset.category
		for (const other of chips) other.setAttribute('aria-pressed', String(other === chip))
		apply()
	})
search.addEventListener('input', apply)

const params = new URLSearchParams(location.search)
search.value = params.get('q') ?? ''
category = params.get('category') ?? ''
for (const chip of chips) chip.setAttribute('aria-pressed', String(chip.dataset.category === category))
if (search.value || category) apply()

installs()
