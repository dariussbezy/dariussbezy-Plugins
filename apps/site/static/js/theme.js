// Runs before the page draws, so it never flashes the wrong theme.
;(() => {
	let theme
	try {
		theme = localStorage.getItem('theme')
	} catch {}
	if (theme !== 'light' && theme !== 'dark') theme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
	document.documentElement.dataset.theme = theme
})()
