// Class name join helper used by the adapted Rare UI components.
export const cn = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ')
