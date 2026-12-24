/**
 * What adacompact keeps with the conversation: its whole record, as plain JSON.
 * The exact shape is `State` in core/types.ts; `v` is that shape's version.
 */
export type SavedRecord = { readonly v: number } & { readonly [key: string]: unknown }

declare module 'claude-code' {
  interface PluginState {
    adacompact: { record: SavedRecord }
  }
}
