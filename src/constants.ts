// The plugin's fixed facts: its one name. Every id derives from `colab`; the host range lives in package.json, whose
// capabilities.plugin.host is the one authority `assertHost` reads.
export const PLUGIN_NAME = "colab"
export const DISPLAY_NAME = "Colab"
export const ACCESS_VALUES = ["all", "ask-changes", "read-only"] as const
export type Access = (typeof ACCESS_VALUES)[number]
