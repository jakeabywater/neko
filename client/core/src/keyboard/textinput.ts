// On-screen keyboards (iOS, Android) predict and autocorrect from the text around the caret. The
// Guacamole keyboard types each input event's data and the textarea is emptied after it, so the
// keyboard never has any context: suggestions do not fit and a correction (which replaces text the
// field no longer holds) never reaches the remote. On touch devices this keeps the text typed since
// the last reset in the textarea instead, and on every change sends the remote the difference:
// BackSpace for each character that went, then the new characters. The remote caret is assumed to
// sit at the end of that text, so anything that may move it (Enter, arrows, a tap) starts afresh.
// Physical-keyboard typing on desktops does not come through here (see enabled).

const XK_BackSpace = 0xff08
const XK_Return = 0xff0d

const MAX_LENGTH = 64 // once the kept text is longer than this at a word break ...
const KEEP_LENGTH = 24 // ... the last words, about this long, are kept

// the X11 keysym for one character (Unicode keysyms above Latin-1, as the Guacamole keyboard does)
export function keysymOf(ch: string): number {
  if (ch === '\n' || ch === '\r') return XK_Return
  if (ch === '\t') return 0xff09
  const cp = ch.codePointAt(0)!
  return cp <= 0xff ? cp : 0x01000000 | cp
}

// what turns `before` into `after` with the caret at the end: how many characters to delete
// from the end, then what to type (characters, not UTF-16 units, so emoji are whole)
export function diff(before: string, after: string): { erase: number; insert: string } {
  const a = [...before]
  const b = [...after]
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  return { erase: a.length - p, insert: b.slice(p).join('') }
}

export class TextInput {
  private sent = '' // what the remote was sent since the last reset: the textarea as it was
  private diverted = new Set<string>() // keys left to the browser, whose keyup the Guacamole keyboard must not see
  private readonly input: HTMLTextAreaElement
  private readonly tap: (keysym: number) => void // press and release one key on the remote
  readonly enabled: () => boolean

  constructor(input: HTMLTextAreaElement, tap: (keysym: number) => void, enabled: () => boolean) {
    this.input = input
    this.tap = tap
    this.enabled = enabled
  }

  // forget the kept text: the remote caret may have moved
  reset() {
    this.sent = ''
    this.input.value = ''
  }

  // the textarea changed: bring the remote in line
  sync() {
    const value = this.input.value
    const { erase, insert } = diff(this.sent, value)
    for (let i = 0; i < erase; i++) this.tap(XK_BackSpace)
    for (const ch of insert) this.tap(keysymOf(ch))
    this.sent = value
    if (/[\n\r]/.test(insert)) return this.reset()
    // keep it short, but only cut at a word break, so the word being typed is never disturbed
    if (value.length > MAX_LENGTH && /\s$/.test(value)) {
      const cut = value.slice(0, -KEEP_LENGTH).search(/\s\S*$/)
      if (cut >= 0) {
        this.sent = this.input.value = value.slice(cut + 1)
        this.input.setSelectionRange(this.sent.length, this.sent.length)
      }
    }
  }

  // Listens on `wrap` (an ancestor of the textarea) in the capture phase, so it runs before the
  // Guacamole keyboard's listeners on the textarea and can keep events from them.
  listen(
    wrap: HTMLElement,
    on: (el: EventTarget, ev: string, fn: (e: any) => void, opts?: AddEventListenerOptions) => void,
  ) {
    const capture = { capture: true }
    const own = (fn: (e: any) => void) => (e: Event) => {
      if (e.target !== this.input || !this.enabled()) return
      fn(e)
    }
    on(
      wrap,
      'keydown',
      own((e: KeyboardEvent) => {
        if (this.isText(e)) {
          // the browser edits the textarea, and the input event that follows is synced
          e.stopPropagation()
          this.diverted.add(e.code || e.key)
          return
        }
        // Shift and Caps Lock only change the letters that come as text
        if (e.key !== 'Shift' && e.key !== 'CapsLock') this.reset()
      }),
      capture,
    )
    on(
      wrap,
      'keypress',
      own((e: KeyboardEvent) => this.diverted.has(e.code || e.key) && e.stopPropagation()),
      capture,
    )
    on(
      wrap,
      'keyup',
      own((e: KeyboardEvent) => this.diverted.delete(e.code || e.key) && e.stopPropagation()),
      capture,
    )
    for (const ev of ['input', 'compositionstart', 'compositionupdate', 'compositionend'])
      on(
        wrap,
        ev,
        own((e: InputEvent | CompositionEvent) => {
          e.stopPropagation()
          if (ev === 'compositionend' || (ev === 'input' && !(e as InputEvent).isComposing)) this.sync()
        }),
        capture,
      )
  }

  // keys whose effect is an edit of the text: printable characters without a shortcut modifier,
  // keys an IME holds back, and Backspace while there is kept text to take it from
  private isText(e: KeyboardEvent) {
    // keyCode 229: an IME is handling the key (some browsers do not set isComposing)
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    if (e.isComposing || e.keyCode === 229 || e.key === 'Process' || e.key === 'Unidentified') return true
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    if ([...e.key].length === 1) return true
    return e.key === 'Backspace' && this.input.value !== ''
  }
}
