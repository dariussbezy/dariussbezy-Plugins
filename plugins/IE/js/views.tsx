import { Tokens } from '@valenced/discord/common/tokens'
import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import { normalize, PIXEL_CELLS } from './marks'
import type { Mark, Rect } from './marks'
import type { Bitmap, Stroke } from './raster'

/** One stroke as rounded bars between its points, drawn at one opacity like a single mark. */
export const StrokeView = memo(function StrokeView({
	stroke,
	width,
	height,
}: {
	stroke: Stroke
	width: number
	height: number
	/** Changes while the stroke is being drawn, so the growing stroke draws again. */
	version?: number
}) {
	const t = Math.max(1, stroke.width * width)
	const p = stroke.points
	const count = p.length / 2
	const parts = []
	for (let i = 0; i < Math.max(1, count - 1); i++) {
		const x1 = p[i * 2] * width
		const y1 = p[i * 2 + 1] * height
		const x2 = count > 1 ? p[i * 2 + 2] * width : x1
		const y2 = count > 1 ? p[i * 2 + 3] * height : y1
		const length = Math.hypot(x2 - x1, y2 - y1)
		parts.push(
			<View
				key={i}
				style={{
					position: 'absolute',
					left: (x1 + x2) / 2 - (length + t) / 2,
					top: (y1 + y2) / 2 - t / 2,
					width: length + t,
					height: t,
					borderRadius: t / 2,
					backgroundColor: stroke.color,
					transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
				}}
			/>,
		)
	}
	return (
		// custom: the bars overlap at every joint; drawing them as one layer keeps a marker evenly see-through.
		<View
			pointerEvents="none"
			needsOffscreenAlphaCompositing
			style={[StyleSheet.absoluteFill, { opacity: stroke.opacity }]}
		>
			{parts}
		</View>
	)
})

/** The pixelated cells, colored from a small copy of the picture, like the saved result. */
export const PixelView = memo(function PixelView({
	mark,
	preview,
	width,
	height,
}: {
	mark: Extract<Mark, { type: 'pixelate' }>
	preview: Bitmap | null
	width: number
	height: number
	version?: number
}) {
	const r = normalize(mark)
	const cell = width / PIXEL_CELLS
	const rows = Math.ceil(height / cell)
	const c1 = Math.max(0, Math.floor(r.x1 * PIXEL_CELLS))
	const c2 = Math.min(PIXEL_CELLS - 1, Math.floor(r.x2 * PIXEL_CELLS))
	const r1 = Math.max(0, Math.floor((r.y1 * height) / cell))
	const r2 = Math.min(rows - 1, Math.floor((r.y2 * height) / cell))
	const parts = []
	for (let row = r1; row <= r2; row++)
		for (let column = c1; column <= c2; column++) {
			let color: string | undefined
			if (preview) {
				// Average of the preview pixels under this cell.
				const px1 = Math.floor((column / PIXEL_CELLS) * preview.width)
				const px2 = Math.max(
					px1 + 1,
					Math.floor(((column + 1) / PIXEL_CELLS) * preview.width),
				)
				const py1 = Math.floor(((row * cell) / height) * preview.height)
				const py2 = Math.max(
					py1 + 1,
					Math.floor((((row + 1) * cell) / height) * preview.height),
				)
				let red = 0
				let green = 0
				let blue = 0
				let count = 0
				for (let y = py1; y < Math.min(py2, preview.height); y++)
					for (let x = px1; x < Math.min(px2, preview.width); x++) {
						const o = (y * preview.width + x) * 4
						red += preview.data[o]
						green += preview.data[o + 1]
						blue += preview.data[o + 2]
						count++
					}
				if (count)
					color = `rgb(${Math.round(red / count)},${Math.round(green / count)},${Math.round(blue / count)})`
			}
			parts.push(
				<View
					key={`${row}-${column}`}
					style={{
						position: 'absolute',
						left: column * cell,
						top: row * cell,
						width: Math.min(cell, width - column * cell) + 0.5,
						height: Math.min(cell, height - row * cell) + 0.5,
						backgroundColor:
							color ?? Tokens.default.colors.BACKGROUND_MOD_NORMAL,
					}}
				/>,
			)
		}
	return (
		<View pointerEvents="none" style={StyleSheet.absoluteFill}>
			{parts}
		</View>
	)
})

const HANDLE = 22

/** Darkens what the crop leaves out; corner handles while cropping. */
export function CropView({
	area,
	width,
	height,
	editing,
}: {
	area: Rect
	width: number
	height: number
	editing: boolean
}) {
	const r = normalize(area)
	const left = r.x1 * width
	const top = r.y1 * height
	const right = r.x2 * width
	const bottom = r.y2 * height
	const shade = {
		position: 'absolute' as const,
		backgroundColor: Tokens.default.colors.BACKGROUND_BASE_LOWEST,
		opacity: 0.7,
	}
	return (
		<View pointerEvents="none" style={StyleSheet.absoluteFill}>
			<View style={[shade, { left: 0, top: 0, width, height: top }]} />
			<View
				style={[
					shade,
					{ left: 0, top: bottom, width, height: height - bottom },
				]}
			/>
			<View
				style={[shade, { left: 0, top, width: left, height: bottom - top }]}
			/>
			<View
				style={[
					shade,
					{ left: right, top, width: width - right, height: bottom - top },
				]}
			/>
			<View
				style={{
					position: 'absolute',
					left,
					top,
					width: right - left,
					height: bottom - top,
					borderWidth: 2,
					borderColor: Tokens.default.colors.TEXT_DEFAULT,
				}}
			/>
			{editing &&
				[
					[left, top],
					[right, top],
					[left, bottom],
					[right, bottom],
				].map(([x, y]) => (
					<View
						key={`${x}-${y}`}
						style={{
							position: 'absolute',
							left: x - HANDLE / 2,
							top: y - HANDLE / 2,
							width: HANDLE,
							height: HANDLE,
							borderRadius: HANDLE / 2,
							backgroundColor: Tokens.default.colors.TEXT_DEFAULT,
						}}
					/>
				))}
		</View>
	)
}
