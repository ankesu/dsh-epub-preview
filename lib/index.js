/**
 * dsh-epub-preview — host half.
 *
 * The reader itself runs entirely in the client: it registers an EPUB
 * implementation with the document preview service. The host half exists only
 * so the bundle has a valid entry point; it has no services of its own.
 */
export const name = 'dsh-epub-preview'
export function apply() {}
