/**
 * The text forms session search works in. {@link normalizeSearchText} is what
 * gets compared, for both the text being searched and the query;
 * {@link cleanSearchText} is the same text with its capitals, for showing.
 *
 * Transcripts store raw Markdown with its original line breaks, but people
 * search for what they saw or copied: rendered text, where `**` and backticks
 * are gone, wrapped at whatever width the terminal had. Comparing raw text
 * missed nearly every such search, so formatting marks are dropped and any run
 * of whitespace counts as one space.
 *
 * Collapsing whitespace also removes "\n", which callers join separate
 * messages and fields with so a match cannot span two of them. Clean each
 * piece first, then join.
 */
export function cleanSearchText(text: string): string {
  return text
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/(^| )#{1,6} /g, "$1") // Markdown headings; "#123" and "C#" stay
    .trim();
}

export function normalizeSearchText(text: string): string {
  return cleanSearchText(text).toLowerCase();
}
