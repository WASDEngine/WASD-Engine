/**
 * Text in Apple's property lists, such as an app's `Info.plist`.
 * @module @deepseek-ai/dsh-unreal/src/plist
 */

/**
 * Write text where it goes into a property list.
 * @param text - the text.
 * @returns the text, with the characters escaped that XML gives a meaning.
 */
export function plistText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
