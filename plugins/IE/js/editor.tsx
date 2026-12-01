import { getAssetIdByName } from '@valenced/assets'
import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { ReactNativeSafeAreaContext } from '@valenced/externals/react-native-safe-area-context'
import { ReactNavigationNative } from '@valenced/externals/react-navigation'
import { getNativeModule } from '@valenced/modules/native'
import { proxify } from '@valenced/utils/proxy'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
	ActivityIndicator,
	Image,
	PanResponder,
	Pressable,
	ScrollView,
	StyleSheet,
	TextInput,
	View,
} from 'react-native'
import { normalize, strokesOf, touches } from './marks'
import { inspect, previewBitmap, render } from './render'
import { Slider } from './slider'
import { CropView, PixelView, StrokeView } from './views'
import type { LayoutChangeEvent } from 'react-native'
import type { Mark, Rect, ShapeKind } from './marks'
import type { Bitmap } from './raster'

export interface UploadItem {
	id?: string
	originalUri?: string
	uri: string
	filename?: string
	mimeType?: string
	width?: number
	height?: number
}

export interface Upload {
	id?: string
	isImage?: boolean
	isVideo?: boolean
	item: UploadItem
}

/** What Discord's cropper returns, and what its upload sheet turns into an upload item. */
export interface CropResult {
	path: string
	mime: string
	width: number
	height: number
}

export interface DiscordTools {
	launchCropper?(options: {
		uri: string
		freeStyleCropEnabled: boolean
		width?: number
		height?: number
	}): Promise<CropResult>
	cropResultToUploadItem?(result: CropResult): UploadItem
}

type Tool = 'pen' | 'marker' | 'shape' | 'text' | 'pixelate' | 'eraser' | 'crop'

interface CropPicker {
	openCropper(options: object): Promise<CropResult>
}

/**
 * Discord's launchCropper only loads once Discord crops something itself, so until then the
 * cropper it wraps (react-native-image-crop-picker) is called directly, with the same options.
 */
function nativeCropper(): DiscordTools['launchCropper'] {
	let picker: CropPicker | null = null
	try {
		picker = getNativeModule<CropPicker>('RNCImageCropPicker')
	} catch {}
	const found = picker
	if (!found?.openCropper) return undefined
	return ({ uri, width, height, freeStyleCropEnabled }) =>
		found.openCropper({
			mediaType: 'photo',
			path: uri,
			cropping: true,
			freeStyleCropEnabled,
			...(width && height ? { width, height } : {}),
		})
}

// custom: drawing colors are the content of the picture, not UI colors, so they stay fixed in every theme.
const COLORS = [
	'#ffffff',
	'#000000',
	'#ff3b30',
	'#ff9500',
	'#ffd60a',
	'#34c759',
	'#0a84ff',
	'#bf5af2',
	'#ff2d92',
]
const MARKER_OPACITY = 0.45
/** Points closer than this, in screen px, add nothing to a stroke. */
const MIN_STEP = 2
/** How close, in screen px, a finger must be to a crop corner to drag it. */
const CORNER_REACH = 32

const TOOLS: [Tool, string, string][] = [
	['pen', 'Pen', 'PencilIcon'],
	['marker', 'Marker', 'PaintbrushThinIcon'],
	['shape', 'Shapes', 'ImageIcon'],
	['text', 'Text', 'ImageTextIcon'],
	['pixelate', 'Pixelate', 'ImageLockIcon'],
	['eraser', 'Eraser', 'TrashIcon'],
]

const SHAPES: [ShapeKind, string][] = [
	['arrow', 'Arrow'],
	['rect', 'Box'],
	['ellipse', 'Circle'],
	['line', 'Line'],
]

interface Zoom {
	scale: number
	x: number
	y: number
}
const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 }

/** Line thickness on screen, in px. */
const thickness = (tool: Tool, size: number) =>
	(2 + size * 1.6) * (tool === 'marker' ? 2.5 : tool === 'eraser' ? 3 : 1)
/** Text line height as a fraction of the picture width. */
const textSize = (size: number) => 0.035 + size * 0.012

const icon = (name: string) => getAssetIdByName(name) ?? 0

const isGifItem = (item: UploadItem) =>
	/gif/i.test(item.mimeType ?? '') || /\.gif$/i.test(item.filename ?? '')

const fileUri = (path: string) =>
	path.startsWith('file://') ? path : `file://${path}`

type Operation =
	| { kind: 'draw' }
	| { kind: 'erase' }
	| { kind: 'move'; index: number; dx: number; dy: number }
	| {
			kind: 'crop'
			corner: number
			start: Rect
			fromX: number
			fromY: number
	  }

interface History {
	list: Mark[][]
	index: number
}

export function Editor({
	upload,
	tools,
	onEdit,
	onClose,
}: {
	upload: Upload
	tools: DiscordTools
	onEdit: (item: UploadItem) => void
	onClose: () => void
}) {
	const styles = useStyles()
	const insets = ReactNativeSafeAreaContext.useSafeAreaInsets()
	const name = upload.item.filename ?? 'image'
	const gif = isGifItem(upload.item)

	const [source, setSource] = useState({
		uri: upload.item.uri,
		width: upload.item.width ?? 0,
		height: upload.item.height ?? 0,
	})
	const [cropped, setCropped] = useState<CropResult | null>(null)
	const [area, setArea] = useState<Rect | null>(null)
	const [history, setHistory] = useState<History>({ list: [[]], index: 0 })
	const [working, setWorking] = useState<Mark[] | null>(null)
	const [tool, setTool] = useState<Tool>('pen')
	const [shape, setShape] = useState<ShapeKind>('arrow')
	const [color, setColor] = useState(COLORS[2])
	const [size, setSize] = useState(4)
	const [textDraft, setTextDraft] = useState<{
		x: number
		y: number
		value: string
	} | null>(null)
	const [preview, setPreview] = useState<Bitmap | null>(null)
	const [busy, setBusy] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [unsupported, setUnsupported] = useState<string | null>(null)
	const [box, setBox] = useState({ width: 0, height: 0 })
	const [zoom, setZoom] = useState(NO_ZOOM)
	const [version, setVersion] = useState(0)
	const draft = useRef<Mark | null>(null)

	const saved = history.list[history.index]
	const marks = working ?? saved

	// The editor is a Discord modal screen: its swipe to close would fire while drawing downwards.
	const navigation = useContext(ReactNavigationNative.NavigationContext) as
		| { setOptions?(options: object): void }
		| undefined
	useEffect(() => {
		try {
			navigation?.setOptions?.({ gestureEnabled: false })
		} catch {}
	}, [navigation])

	useEffect(() => {
		let alive = true
		setUnsupported(null)
		setPreview(null)
		inspect(source.uri)
			.then(found => {
				if (alive && !found.kind) setUnsupported(found.label)
			})
			.catch(() => {})
		return () => {
			alive = false
		}
	}, [source.uri])

	const fit =
		source.width && source.height && box.width && box.height
			? Math.min(box.width / source.width, box.height / source.height)
			: 0
	const shown = {
		width: source.width * fit,
		height: source.height * fit,
	}
	const aspect =
		source.width && source.height ? source.width / source.height : 1

	const commit = (next: Mark[]) =>
		setHistory(({ list, index }) => ({
			list: [...list.slice(0, index + 1), next],
			index: index + 1,
		}))

	const live = useRef({
		tool,
		shape,
		color,
		size,
		shown,
		box,
		zoom,
		marks,
		saved,
		area,
		aspect,
		commit,
	})
	live.current = {
		tool,
		shape,
		color,
		size,
		shown,
		box,
		zoom,
		marks,
		saved,
		area,
		aspect,
		commit,
	}

	const responder = useMemo(() => {
		type Touch = { locationX: number; locationY: number }
		let operation: Operation | null = null
		let erased: Mark[] | null = null
		let moved: Mark[] | null = null
		let pinch: {
			distance: number
			midX: number
			midY: number
			start: Zoom
		} | null = null

		/** A point of the stage as a fraction of the picture, through the current zoom. */
		const point = (x: number, y: number) => {
			const { shown, box, zoom } = live.current
			const localX = (x - box.width / 2 - zoom.x) / zoom.scale + shown.width / 2
			const localY =
				(y - box.height / 2 - zoom.y) / zoom.scale + shown.height / 2
			return [
				Math.max(0, Math.min(1, localX / shown.width)),
				Math.max(0, Math.min(1, localY / shown.height)),
			] as const
		}
		/** Screen px per picture width, at the current zoom. */
		const pixels = () => live.current.shown.width * live.current.zoom.scale

		const measure = (touches: Touch[]) => {
			const [a, b] = touches
			return {
				distance: Math.max(
					1,
					Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY),
				),
				midX: (a.locationX + b.locationX) / 2,
				midY: (a.locationY + b.locationY) / 2,
			}
		}
		const clampZoom = (next: Zoom): Zoom => {
			const { shown, box } = live.current
			if (next.scale <= 1.02) return NO_ZOOM
			const maxX = Math.max(0, (shown.width * next.scale - box.width) / 2)
			const maxY = Math.max(0, (shown.height * next.scale - box.height) / 2)
			return {
				scale: next.scale,
				x: Math.max(-maxX, Math.min(maxX, next.x)),
				y: Math.max(-maxY, Math.min(maxY, next.y)),
			}
		}
		const redraw = () => setVersion(v => v + 1)

		const eraseAt = (x: number, y: number) => {
			const { size, aspect } = live.current
			if (!erased) return
			const reach = thickness('eraser', size) / 2 / pixels()
			const left = erased.filter(mark => !touches(mark, x, y, reach, aspect))
			if (left.length !== erased.length) {
				erased = left
				setWorking(left)
			}
		}

		/** Drops whatever the finger was doing, as if it never touched. */
		const cancel = () => {
			if (operation?.kind === 'crop') setArea(operation.start)
			operation = null
			draft.current = null
			erased = null
			moved = null
			setWorking(null)
			redraw()
		}

		const start = (x: number, y: number) => {
			const { tool, shape, color, size, marks, area, aspect, shown, zoom } =
				live.current
			const width = thickness(tool, size) / pixels()
			if (tool === 'pen' || tool === 'marker') {
				draft.current = {
					type: 'stroke',
					stroke: {
						color,
						opacity: tool === 'marker' ? MARKER_OPACITY : 1,
						width,
						points: [x, y],
					},
				}
				operation = { kind: 'draw' }
			} else if (tool === 'shape') {
				draft.current = {
					type: 'shape',
					shape,
					color,
					width,
					x1: x,
					y1: y,
					x2: x,
					y2: y,
				}
				operation = { kind: 'draw' }
			} else if (tool === 'pixelate') {
				draft.current = { type: 'pixelate', x1: x, y1: y, x2: x, y2: y }
				operation = { kind: 'draw' }
			} else if (tool === 'eraser') {
				erased = marks.slice()
				operation = { kind: 'erase' }
				eraseAt(x, y)
			} else if (tool === 'text') {
				const reach = 12 / pixels()
				for (let i = marks.length - 1; i >= 0; i--) {
					const mark = marks[i]
					if (mark.type === 'text' && touches(mark, x, y, reach, aspect)) {
						moved = marks.slice()
						operation = {
							kind: 'move',
							index: i,
							dx: mark.x - x,
							dy: mark.y - y,
						}
						return
					}
				}
				setTextDraft({ x, y, value: '' })
			} else if (tool === 'crop') {
				const current = area ? normalize(area) : { x1: 0, y1: 0, x2: 1, y2: 1 }
				const sx = shown.width * zoom.scale
				const sy = shown.height * zoom.scale
				const corners = [
					[current.x1, current.y1],
					[current.x2, current.y1],
					[current.x1, current.y2],
					[current.x2, current.y2],
				]
				let corner = -1
				corners.forEach(([cx, cy], i) => {
					if (Math.hypot((cx - x) * sx, (cy - y) * sy) < CORNER_REACH)
						corner = i
				})
				const inside =
					x > current.x1 && x < current.x2 && y > current.y1 && y < current.y2
				operation = {
					kind: 'crop',
					// 0-3: a corner, 4: the whole box, 5: a new box from here.
					corner: corner >= 0 ? corner : inside && area ? 4 : 5,
					start: current,
					fromX: x,
					fromY: y,
				}
			}
			redraw()
		}

		const move = (x: number, y: number) => {
			const mark = draft.current
			if (operation?.kind === 'draw' && mark) {
				if (mark.type === 'stroke') {
					const p = mark.stroke.points
					const { shown, zoom } = live.current
					if (
						Math.hypot(
							(x - p[p.length - 2]) * shown.width * zoom.scale,
							(y - p[p.length - 1]) * shown.height * zoom.scale,
						) < MIN_STEP
					)
						return
					p.push(x, y)
				} else if (mark.type === 'shape' || mark.type === 'pixelate') {
					mark.x2 = x
					mark.y2 = y
				}
				redraw()
			} else if (operation?.kind === 'erase') eraseAt(x, y)
			else if (operation?.kind === 'move' && moved) {
				const { index, dx, dy } = operation
				const text = moved[index]
				if (text?.type !== 'text') return
				moved = moved.slice()
				moved[index] = { ...text, x: x + dx, y: y + dy }
				setWorking(moved)
			} else if (operation?.kind === 'crop') {
				const { corner, start, fromX, fromY } = operation
				let next: Rect
				if (corner === 5) next = { x1: fromX, y1: fromY, x2: x, y2: y }
				else if (corner === 4) {
					const dx = Math.max(-start.x1, Math.min(1 - start.x2, x - fromX))
					const dy = Math.max(-start.y1, Math.min(1 - start.y2, y - fromY))
					next = {
						x1: start.x1 + dx,
						y1: start.y1 + dy,
						x2: start.x2 + dx,
						y2: start.y2 + dy,
					}
				} else
					next = {
						x1: corner % 2 === 0 ? x : start.x1,
						x2: corner % 2 === 1 ? x : start.x2,
						y1: corner < 2 ? y : start.y1,
						y2: corner >= 2 ? y : start.y2,
					}
				setArea(next)
			}
		}

		const end = () => {
			if (pinch) {
				pinch = null
				return
			}
			const { marks, commit, area } = live.current
			const mark = draft.current
			if (operation?.kind === 'draw' && mark) {
				const empty =
					(mark.type === 'shape' || mark.type === 'pixelate') &&
					Math.abs(mark.x2 - mark.x1) < 0.005 &&
					Math.abs(mark.y2 - mark.y1) < 0.005
				if (!empty) commit([...marks, { ...mark }])
			} else if (operation?.kind === 'erase' && erased) {
				if (erased.length !== live.current.saved.length) commit(erased)
			} else if (operation?.kind === 'move' && moved) commit(moved)
			else if (operation?.kind === 'crop' && area) {
				const r = normalize(area)
				const whole = r.x1 <= 0 && r.y1 <= 0 && r.x2 >= 1 && r.y2 >= 1
				setArea(r.x2 - r.x1 < 0.02 || r.y2 - r.y1 < 0.02 || whole ? null : r)
			}
			operation = null
			draft.current = null
			erased = null
			moved = null
			setWorking(null)
			redraw()
		}

		return PanResponder.create({
			onStartShouldSetPanResponder: () => true,
			onMoveShouldSetPanResponder: () => true,
			onPanResponderTerminationRequest: () => false,
			onPanResponderGrant: event => {
				pinch = null
				if (!live.current.shown.width) return
				const [x, y] = point(
					event.nativeEvent.locationX,
					event.nativeEvent.locationY,
				)
				start(x, y)
			},
			onPanResponderMove: event => {
				const all = event.nativeEvent.touches as unknown as Touch[]
				if (all.length >= 2) {
					// A second finger turns the gesture into zoom and pan; what the first one started is dropped.
					if (operation) cancel()
					const now = measure(all)
					if (!pinch) {
						pinch = { ...now, start: live.current.zoom }
						return
					}
					const { box } = live.current
					const { start: from } = pinch
					const scale = Math.max(
						1,
						Math.min(8, (from.scale * now.distance) / pinch.distance),
					)
					// Keeps the spot under the fingers where it was.
					const anchorX = (pinch.midX - box.width / 2 - from.x) / from.scale
					const anchorY = (pinch.midY - box.height / 2 - from.y) / from.scale
					setZoom(
						clampZoom({
							scale,
							x: now.midX - box.width / 2 - anchorX * scale,
							y: now.midY - box.height / 2 - anchorY * scale,
						}),
					)
					return
				}
				if (pinch || !operation) return
				const [x, y] = point(
					event.nativeEvent.locationX,
					event.nativeEvent.locationY,
				)
				move(x, y)
			},
			onPanResponderRelease: end,
			onPanResponderTerminate: end,
		})
	}, [])

	const finish = (result: CropResult) => {
		setBusy(null)
		const uri = fileUri(result.path)
		onEdit(
			tools.cropResultToUploadItem?.(result) ?? {
				...upload.item,
				// A new id and original URI, as Discord's crop gives, so the old file is not the one sent.
				id: result.path,
				uri,
				originalUri: uri,
				mimeType: result.mime,
				width: result.width,
				height: result.height,
				filename: result.path.split('/').pop() ?? name,
			},
		)
		onClose()
	}

	const fail = (failure: unknown) => {
		setBusy(null)
		const code = (failure as { code?: string })?.code
		if (code === 'E_PICKER_CANCELLED') return
		setError(
			failure instanceof Error ? failure.message : String(failure ?? 'Failed'),
		)
	}

	const save = async () => {
		setError(null)
		if (!saved.length && !area) {
			if (cropped) finish(cropped)
			else onClose()
			return
		}
		if (unsupported) {
			setError('Tap Convert to JPEG first, then Save.')
			return
		}
		try {
			finish(await render(source.uri, name, saved, area, setBusy))
		} catch (failure) {
			fail(failure)
		}
	}

	const nativeCrop = async () => {
		setError(null)
		const launch = tools.launchCropper ?? nativeCropper()
		if (!launch) {
			setError('The cropper is not available on this device.')
			return
		}
		try {
			let { uri, width, height } = source
			const converting = !!unsupported
			// The cropper works on a file, so the edits so far go into the picture first.
			if (!converting && (saved.length || area)) {
				const drawn = await render(uri, name, saved, area, setBusy)
				uri = fileUri(drawn.path)
				width = drawn.width
				height = drawn.height
			}
			setBusy(null)
			const result = await launch({
				uri,
				freeStyleCropEnabled: true,
				width: width || undefined,
				height: height || undefined,
			})
			setSource({
				uri: fileUri(result.path),
				width: result.width,
				height: result.height,
			})
			setCropped(result)
			setError(null)
			const sameShape =
				!!source.width &&
				!!source.height &&
				Math.abs(result.width / result.height - source.width / source.height) <
					0.01
			if (!converting || !sameShape) {
				setHistory({ list: [[]], index: 0 })
				setArea(null)
			}
			setZoom(NO_ZOOM)
		} catch (failure) {
			fail(failure)
		}
	}

	const pickTool = async (next: Tool) => {
		setTool(next)
		setTextDraft(null)
		if (next !== 'pixelate' || preview) return
		// The pixelation preview needs the picture's colors: a small copy is decoded once.
		try {
			setBusy('Preparing…')
			setPreview(await previewBitmap(source.uri))
			setBusy(null)
		} catch (failure) {
			fail(failure)
		}
	}

	const addText = () => {
		const value = textDraft?.value.trim()
		if (textDraft && value)
			commit([
				...saved,
				{
					type: 'text',
					text: value,
					color,
					size: textSize(size),
					x: textDraft.x,
					y: textDraft.y,
				},
			])
		setTextDraft(null)
	}

	const canUndo = history.index > 0
	const canRedo = history.index < history.list.length - 1
	const colored =
		tool === 'pen' || tool === 'marker' || tool === 'shape' || tool === 'text'
	const sized = tool !== 'pixelate' && tool !== 'crop'
	const hint =
		tool === 'text'
			? 'Tap where the text goes. Drag a text to move it.'
			: tool === 'pixelate'
				? 'Drag over what you want to hide.'
				: tool === 'eraser'
					? 'Swipe over a drawing, shape or text to remove it.'
					: tool === 'crop'
						? 'Drag the corners or draw a new box. Applied when you tap Save.'
						: null

	const draftMark = draft.current
	const renderMark = (mark: Mark, key: string, live?: number) =>
		mark.type === 'pixelate' ? (
			<PixelView
				key={key}
				mark={mark}
				preview={preview}
				width={shown.width}
				height={shown.height}
				version={live}
			/>
		) : (
			strokesOf(mark, aspect).map((stroke, i) => (
				<StrokeView
					// biome-ignore lint/suspicious/noArrayIndexKey: a mark's strokes never change order.
					key={`${key}-${i}`}
					stroke={stroke}
					width={shown.width}
					height={shown.height}
					version={live}
				/>
			))
		)

	return (
		<View
			style={[
				styles.root,
				{ paddingTop: insets.top, paddingBottom: insets.bottom + 8 },
			]}
		>
			<View style={styles.header}>
				<Design.IconButton
					icon={icon('XLargeIcon')}
					variant="secondary"
					size="sm"
					onPress={onClose}
					accessibilityLabel="Close"
				/>
				<Design.Text variant="heading-md/bold" style={styles.title}>
					Edit image
				</Design.Text>
				<Design.Button
					text="Save"
					size="sm"
					variant="primary"
					disabled={!!busy}
					onPress={() => void save()}
				/>
			</View>

			{textDraft && (
				<View style={styles.textRow}>
					{/* custom: a plain input, so the keyboard opens at once above the picture. */}
					<TextInput
						autoFocus
						value={textDraft.value}
						onChangeText={value => setTextDraft({ ...textDraft, value })}
						onSubmitEditing={addText}
						placeholder="Type the text"
						placeholderTextColor={Tokens.default.colors.TEXT_MUTED}
						style={styles.textInput}
					/>
					<Design.Button
						text="Add"
						size="sm"
						variant="primary"
						onPress={addText}
					/>
					<Design.Button
						text="Cancel"
						size="sm"
						variant="secondary"
						onPress={() => setTextDraft(null)}
					/>
				</View>
			)}

			<View
				style={styles.stage}
				onLayout={(event: LayoutChangeEvent) => {
					const { width, height } = event.nativeEvent.layout
					setBox({ width, height })
				}}
				{...responder.panHandlers}
			>
				<View
					pointerEvents="none"
					style={{
						width: shown.width,
						height: shown.height,
						transform: [
							{ translateX: zoom.x },
							{ translateY: zoom.y },
							{ scale: zoom.scale },
						],
					}}
				>
					<Image
						source={{ uri: source.uri }}
						style={StyleSheet.absoluteFill}
						resizeMode="contain"
						onLoad={event => {
							const loaded = event.nativeEvent.source
							if (!source.width && loaded?.width && loaded.height)
								setSource(old => ({
									...old,
									width: loaded.width,
									height: loaded.height,
								}))
						}}
					/>
					{/* Pixelation sits under the drawing, as in the saved picture. */}
					{marks.map((mark, i) =>
						mark.type === 'pixelate' ? renderMark(mark, String(i)) : null,
					)}
					{draftMark?.type === 'pixelate' &&
						renderMark({ ...draftMark }, 'draft', version)}
					{marks.map((mark, i) =>
						mark.type === 'pixelate' ? null : renderMark(mark, String(i)),
					)}
					{draftMark &&
						draftMark.type !== 'pixelate' &&
						renderMark({ ...draftMark }, 'draft', version)}
					{(area || tool === 'crop') && (
						<CropView
							area={area ?? { x1: 0, y1: 0, x2: 1, y2: 1 }}
							width={shown.width}
							height={shown.height}
							editing={tool === 'crop'}
						/>
					)}
				</View>
				{!fit && <ActivityIndicator style={styles.loading} />}
				{zoom.scale > 1 && (
					<View style={styles.zoomReset}>
						<Design.Button
							text="Fit"
							size="sm"
							variant="secondary"
							onPress={() => setZoom(NO_ZOOM)}
						/>
					</View>
				)}
			</View>

			{unsupported && (
				<View style={styles.notice}>
					<Design.Text variant="text-sm/medium" color="text-muted">
						{`This picture is ${unsupported}, which cannot be drawn on directly. Convert opens the cropper: tap Done (or Choose) without changing anything and it becomes a JPEG you can draw on.`}
					</Design.Text>
					<Design.Button
						text="Convert to JPEG"
						size="sm"
						variant="primary"
						onPress={() => void nativeCrop()}
					/>
				</View>
			)}

			{error && (
				<Design.Text
					variant="text-sm/medium"
					color="text-feedback-critical"
					style={styles.error}
				>
					{error}
				</Design.Text>
			)}

			<View style={styles.panel}>
				<ScrollView
					horizontal
					showsHorizontalScrollIndicator={false}
					contentContainerStyle={styles.chips}
				>
					{[
						...TOOLS,
						...(gif ? ([['crop', 'Crop', 'ImageIcon']] as const) : []),
					].map(([value, label, image]) => (
						<Design.Button
							key={value}
							text={label}
							size="sm"
							icon={icon(image)}
							variant={tool === value ? 'active' : 'secondary'}
							onPress={() => void pickTool(value)}
						/>
					))}
				</ScrollView>

				{tool === 'shape' && (
					<View style={styles.row}>
						{SHAPES.map(([value, label]) => (
							<Design.Button
								key={value}
								text={label}
								size="sm"
								variant={shape === value ? 'active' : 'secondary'}
								onPress={() => setShape(value)}
							/>
						))}
					</View>
				)}

				{colored && (
					<ScrollView
						horizontal
						showsHorizontalScrollIndicator={false}
						contentContainerStyle={styles.colors}
					>
						{COLORS.map(value => (
							// custom: a color swatch; Discord has no color dot component.
							<Pressable
								key={value}
								accessibilityLabel={`Color ${value}`}
								onPress={() => setColor(value)}
								style={[
									styles.swatch,
									{ backgroundColor: value },
									color === value && styles.swatchActive,
								]}
							/>
						))}
					</ScrollView>
				)}

				{sized && (
					<View style={styles.slider}>
						<Design.Text variant="text-sm/medium" color="text-muted">
							{tool === 'text' ? 'Text size' : 'Thickness'}
						</Design.Text>
						<View style={styles.grow}>
							<Slider
								min={1}
								max={10}
								value={size}
								onChange={setSize}
								onCommit={setSize}
							/>
						</View>
					</View>
				)}

				{hint && (
					<View style={styles.row}>
						<Design.Text
							variant="text-xs/medium"
							color="text-muted"
							style={styles.grow}
						>
							{hint}
						</Design.Text>
						{tool === 'crop' && area && (
							<Design.Button
								text="Reset"
								size="sm"
								variant="secondary"
								onPress={() => setArea(null)}
							/>
						)}
					</View>
				)}

				<View style={styles.row}>
					<Design.Button
						text="Undo"
						size="sm"
						variant="secondary"
						icon={icon('UndoIcon')}
						disabled={!canUndo}
						onPress={() =>
							setHistory(h => ({ ...h, index: Math.max(0, h.index - 1) }))
						}
					/>
					<Design.Button
						text="Redo"
						size="sm"
						variant="secondary"
						icon={icon('RedoIcon')}
						disabled={!canRedo}
						onPress={() =>
							setHistory(h => ({
								...h,
								index: Math.min(h.list.length - 1, h.index + 1),
							}))
						}
					/>
					<Design.Button
						text="Clear"
						size="sm"
						variant="secondary"
						disabled={!saved.length}
						onPress={() => commit([])}
					/>
					<View style={styles.spacer} />
					{!gif && (
						<Design.Button
							text="Crop"
							size="sm"
							variant="secondary"
							icon={icon('ImageIcon')}
							disabled={!!busy}
							onPress={() => void nativeCrop()}
						/>
					)}
				</View>
			</View>

			{busy && (
				<View style={StyleSheet.absoluteFill}>
					<View style={[StyleSheet.absoluteFill, styles.scrim]} />
					<View style={styles.busy}>
						<ActivityIndicator size="large" />
						<Design.Text variant="text-md/semibold">{busy}</Design.Text>
					</View>
				</View>
			)}
		</View>
	)
}

const useStyles = proxify(() =>
	Design.createStyles({
		root: {
			flex: 1,
			backgroundColor: Tokens.default.colors.BACKGROUND_BASE_LOWEST,
		},
		header: {
			flexDirection: 'row',
			alignItems: 'center',
			gap: 12,
			paddingHorizontal: 16,
			paddingVertical: 8,
		},
		title: { flex: 1 },
		textRow: {
			flexDirection: 'row',
			alignItems: 'center',
			gap: 8,
			paddingHorizontal: 16,
			paddingBottom: 8,
		},
		textInput: {
			flex: 1,
			height: 40,
			paddingHorizontal: 12,
			borderRadius: 8,
			color: Tokens.default.colors.TEXT_DEFAULT,
			backgroundColor: Tokens.default.colors.BACKGROUND_SURFACE_HIGH,
		},
		stage: {
			flex: 1,
			overflow: 'hidden',
			alignItems: 'center',
			justifyContent: 'center',
			marginHorizontal: 8,
		},
		loading: { position: 'absolute' },
		zoomReset: { position: 'absolute', top: 8, right: 8 },
		notice: { gap: 8, paddingHorizontal: 16, paddingTop: 8 },
		error: { paddingHorizontal: 16, paddingTop: 8 },
		panel: {
			gap: 12,
			paddingHorizontal: 16,
			paddingTop: 12,
			borderTopWidth: StyleSheet.hairlineWidth,
			borderTopColor: Tokens.default.colors.BORDER_SUBTLE,
			backgroundColor: Tokens.default.colors.BACKGROUND_BASE_LOW,
		},
		chips: { gap: 8 },
		row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
		spacer: { flex: 1 },
		colors: { gap: 10, paddingVertical: 2 },
		swatch: {
			width: 30,
			height: 30,
			borderRadius: 15,
			borderWidth: 1,
			borderColor: Tokens.default.colors.BORDER_STRONG,
		},
		swatchActive: {
			borderWidth: 3,
			borderColor: Tokens.default.colors.TEXT_DEFAULT,
		},
		slider: { flexDirection: 'row', alignItems: 'center', gap: 12 },
		grow: { flex: 1 },
		scrim: {
			backgroundColor: Tokens.default.colors.BACKGROUND_BASE_LOWEST,
			opacity: 0.85,
		},
		busy: {
			flex: 1,
			alignItems: 'center',
			justifyContent: 'center',
			gap: 12,
		},
	}),
)
