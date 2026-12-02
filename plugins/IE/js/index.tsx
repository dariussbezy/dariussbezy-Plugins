import {
	ActionSheetActionCreators,
	ToastActionCreators,
} from '@valenced/discord/actions'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import { insteadJSX } from '@valenced/react/jsx-runtime'
import { cloneElement, isValidElement } from 'react'
import { Editor } from './editor'
import SettingsComponent from './settings'
import { DefaultSettings } from './shared'
import type { ReactElement, ReactNode } from 'react'
import type { DiscordTools, Upload, UploadItem } from './editor'
import type { Settings } from './shared'

/** The sheet Discord opens when a picked attachment in the chat bar is tapped. */
const UPLOAD_KEY = 'UploadPreviewActionSheet'
const EDITOR_KEY = 'ImageEditor'

type Sheet = (props: object) => ReactNode

interface UploadSheetProps {
	upload?: Upload
	/** Replaces the attachment with a new upload item (Discord's own crop uses it). */
	onEdit?: (item: UploadItem) => void
}

interface SheetOpener {
	openLazy(
		sheet: Promise<{ default: Sheet }>,
		key: string,
		props: object,
		...rest: unknown[]
	): void
	hideActionSheet(key?: string): void
}

/** Read on use: Discord's action creators only exist after the init phase. */
const sheets = () => ActionSheetActionCreators as unknown as SheetOpener
const tools: DiscordTools = {}

const editable = (props: UploadSheetProps | undefined) => {
	const upload = props?.upload
	if (!upload?.item?.uri || typeof props?.onEdit !== 'function') return false
	if (upload.isVideo) return false
	return upload.isImage ?? /^image\//.test(upload.item.mimeType ?? '')
}

/** Discord's own "Edit Image" row icon: the row is found by it, since its label is translated. */
let editIcon: unknown

const isEditIcon = (icon: unknown) => {
	if (!isValidElement(icon)) return false
	const type = icon.type as { name?: string; displayName?: string }
	return (
		(!!editIcon && type === editIcon) ||
		type?.name === 'PencilSparkleIcon' ||
		type?.displayName === 'PencilSparkleIcon'
	)
}

/** Makes Discord's "Edit Image" row (its cropper) open the editor; label and icon stay Discord's. */
function takeOverEditRow(tree: ReactNode, onPress: () => void): ReactNode {
	let done = false
	const walk = (node: ReactNode): ReactNode => {
		if (done) return node
		if (Array.isArray(node)) return node.map(walk)
		if (!isValidElement(node)) return node
		const element = node as ReactElement<{
			children?: ReactNode
			icon?: unknown
			onPress?: unknown
		}>
		if (
			typeof element.props.onPress === 'function' &&
			isEditIcon(element.props.icon)
		) {
			done = true
			return cloneElement(element, { onPress })
		}
		const children = walk(element.props.children)
		return done ? cloneElement(element, { children }) : node
	}
	return walk(tree)
}

/** Discord's modal screen stack (the one its own full screen editors open on). */
interface Modals {
	push(
		component: (props: object) => ReactNode,
		props: object,
		key?: string,
	): string
	popWithKey(key: string): void
	pushLazy: unknown
	popAboveKey: unknown
}

let modals: Modals | undefined

function EditorScreen(props: {
	upload: Upload
	onEdit: (item: UploadItem) => void
}) {
	return (
		<Editor
			upload={props.upload}
			onEdit={props.onEdit}
			tools={tools}
			onClose={() => modals?.popWithKey(EDITOR_KEY)}
		/>
	)
}

function openEditor(props: Required<UploadSheetProps>, delay = 300) {
	sheets().hideActionSheet(UPLOAD_KEY)
	if (!modals) {
		ToastActionCreators.open('image-editor.missing', {
			text: "Image Editor could not open: Discord's modal screens were not found.",
		})
		return
	}
	const stack = modals
	// Pushed once the sheet has started closing, as Discord does when a sheet row opens a screen.
	setTimeout(
		() =>
			stack.push(
				EditorScreen as (props: object) => ReactNode,
				{ upload: props.upload, onEdit: props.onEdit },
				EDITOR_KEY,
			),
		delay,
	)
}

type TileProps = { onPress?: () => void; onLongPress?: () => void }
type TileComponent = (props: TileProps) => ReactNode

/** Set while a long press asks for Discord's menu instead of the editor. */
let menuRequested = false

/**
 * The picked image tile in the chat bar, drawn with a long press added to its button: the tap goes to
 * the editor (see openLazy below) and the long press to Discord's menu.
 */
function TileWithLongPress({
	tile,
	...props
}: TileProps & { tile: TileComponent }) {
	const tree = tile(props)
	const press = props.onPress
	if (!press) return tree
	let done = false
	const walk = (node: ReactNode): ReactNode => {
		if (done || !isValidElement(node)) return node
		const element = node as ReactElement<
			TileProps & { children?: ReactNode; accessibilityActions?: unknown }
		>
		// The tile's own button: it gets the tap handler, or wraps it and also has the remove action.
		const own =
			element.props.onPress === press ||
			(typeof element.props.onPress === 'function' &&
				!!element.props.accessibilityActions)
		if (own) {
			done = true
			return cloneElement(element, {
				onLongPress: () => {
					menuRequested = true
					// Cleared even if the menu does not open, so the next tap still opens the editor.
					setTimeout(() => {
						menuRequested = false
					}, 1000)
					press()
				},
			})
		}
		const children = element.props.children
		const next = Array.isArray(children) ? children.map(walk) : walk(children)
		return done ? cloneElement(element, { children: next }) : node
	}
	return walk(tree)
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	async start({ cleanup, jsonStorage, logger }) {
		await jsonStorage.get()
		const settings = () => ({ ...DefaultSettings, ...jsonStorage.cache })
		cleanup(
			getModules(
				withProps<{
					ImageCarouselTile: TileComponent
					ImageCarouselRow: unknown
				}>('ImageCarouselTile', 'ImageCarouselRow'),
				module => {
					cleanup(
						insteadJSX(module.ImageCarouselTile, (args, jsx) => {
							const [type, props, key] = args
							if (!settings().openOnTap || typeof type !== 'function')
								return jsx(type, props, key)
							return jsx(TileWithLongPress, { ...props, tile: type }, key)
						}),
					)
				},
				{ max: 1 },
			),
			getModules(
				withProps<Required<DiscordTools>>('launchCropper'),
				module => {
					tools.launchCropper = module.launchCropper.bind(module)
				},
				{ max: 1 },
			),
			getModules(
				withProps<Required<DiscordTools>>('cropResultToUploadItem'),
				module => {
					tools.cropResultToUploadItem =
						module.cropResultToUploadItem.bind(module)
				},
				{ max: 1 },
			),
			getModules(
				withProps<{ PencilSparkleIcon: unknown }>('PencilSparkleIcon'),
				module => {
					editIcon = module.PencilSparkleIcon
				},
				{ max: 1 },
			),
			getModules(
				withProps<Modals>('pushLazy', 'popWithKey', 'popAboveKey'),
				module => {
					modals = module
				},
				{ max: 1 },
			),
			() => {
				modals = undefined
				editIcon = undefined
				tools.launchCropper = undefined
				tools.cropResultToUploadItem = undefined
			},
			instead(sheets(), 'openLazy', function (args, original) {
				const [sheet, key, props] = args as [
					Promise<{ default: Sheet }>,
					string,
					UploadSheetProps,
				]
				if (key !== UPLOAD_KEY || !sheet?.then || !editable(props))
					return Reflect.apply(original, this, args)
				// "Open the editor with a tap": the tap opens the editor, a long press the menu.
				if (settings().openOnTap && !menuRequested) {
					openEditor(props as Required<UploadSheetProps>, 0)
					return
				}
				menuRequested = false

				const wrapped = sheet.then(module => {
					const Original = module.default
					if (typeof Original !== 'function') return module
					return {
						...module,
						default: function ImageEditorUploadSheet(sheetProps: object) {
							const tree = Original(sheetProps)
							try {
								return takeOverEditRow(tree, () =>
									openEditor(props as Required<UploadSheetProps>),
								)
							} catch (error) {
								logger.error('Could not take over the Edit Image row:', error)
								return tree
							}
						},
					}
				})
				return Reflect.apply(original, this, [wrapped, ...args.slice(1)])
			}),
		)
	},
	SettingsComponent,
})
