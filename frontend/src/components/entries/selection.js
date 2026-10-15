/** ⌘-click (macOS) or Ctrl-click selects entries for documents; a plain click only focuses. */
export const isMultiClick = (event) => Boolean(event && (event.metaKey || event.ctrlKey))
