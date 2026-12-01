export interface Settings {
	/** Tapping a picked image opens the editor; holding it opens Discord's menu. */
	openOnTap: boolean
}

export const DefaultSettings: Settings = {
	openOnTap: false,
}
