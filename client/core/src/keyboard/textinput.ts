// On-screen keyboards (iOS, Android) predict and autocorrect from the text around the caret, and
// iOS moves the caret natively (tap, loupe, hold the space bar and slide). So on touch devices the
// on-screen keyboard types into a real text box, the composer, that holds a copy of the remote text
// box. Every change is sent to the remote as keys: the caret is moved to where the change is (arrow
// keys, sent only when something changes), then BackSpace for each character that went, then the
// new characters. The copy starts from what the remote box holds (seed) or empty (reset), and
// anything that may change the remote box behind its back (Enter, Escape, a click) starts afresh.
// Physical-keyboard typing on desktops does not come through here (see enabled).

const XK_BackSpace = 0xff08
const XK_Return = 0xff0d
const XK_Shift_L = 0xffe1
const XK_Control_L = 0xffe3
const XK_Home = 0xff50
const XK_Left = 0xff51
const XK_Right = 0xff53
const XK_End = 0xff57

// keys that only move the local caret: the remote caret follows when the text next changes
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

// the X11 keysym for one character (Unicode keysyms above Latin-1, as the Guacamole keyboard does)
export function keysymOf(ch: string): number {
  if (ch === '\n' || ch === '\r') return XK_Return
  if (ch === '\t') return 0xff09
  const cp = ch.codePointAt(0)!
  return cp <= 0xff ? cp : 0x01000000 | cp
}

// The server looks a keysym up among the keys as they type with the modifiers now held, so 'A'
// or '!' sent alone becomes 'a' or a new key; with Shift held it finds the shifted key (or makes
// a new key whose shifted level it is). Uppercase letters and the shifted symbols of a US layout.
export function needsShift(ch: string): boolean {
  return ch !== ch.toLowerCase() || '~!@#$%^&*()_+{}|:"<>?'.includes(ch)
}

// what the user sees as characters (an emoji with skin tone or a flag is one): the remote caret
// moves over these with one arrow key each and Chromium erases them with one BackSpace each
const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
export function chars(s: string): string[] {
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : [...s]
}

export interface Edit {
  at: number // characters kept at the start
  erase: number // characters taken out after them
  insert: string // what goes in their place
}

// what turns `before` into `after`, in characters. `caret` (characters into `after`, where the
// caret is now) settles where the change was when the text alone cannot say (deleting one 'l' of
// "hello"): the change starts at the caret or before it.
export function diff(before: string[], after: string[], caret = after.length): Edit {
  let p = 0
  while (p < before.length && p < after.length && before[p] === after[p]) p++
  p = Math.min(p, Math.max(0, caret))
  let s = 0
  const maxS = Math.min(before.length, after.length) - p
  while (s < maxS && before[before.length - 1 - s] === after[after.length - 1 - s]) s++
  return { at: p, erase: before.length - s - p, insert: after.slice(p, after.length - s).join('') }
}

export class TextInput {
  private sent: string[] = [] // what the remote box holds, as far as we know: the composer as it was
  private remoteCaret = 0 // where the remote caret is, in characters
  private diverted = new Set<string>() // keys left to the browser, whose keyup the Guacamole keyboard must not see
  private readonly input: HTMLTextAreaElement
  private readonly key: (keysym: number, down: boolean) => void // a key event on the remote
  readonly enabled: () => boolean

  constructor(input: HTMLTextAreaElement, key: (keysym: number, down: boolean) => void, enabled: () => boolean) {
    this.input = input
    this.key = key
    this.enabled = enabled
  }

  // forget the copy: the remote box may have changed (sent, emptied, clicked into)
  reset() {
    this.sent = []
    this.remoteCaret = 0
    this.input.value = ''
  }

  // the remote box holds `text` with its caret `caret` UTF-16 units in: show the same
  seed(text: string, caret = text.length) {
    caret = Math.max(0, Math.min(caret, text.length))
    this.input.value = text
    this.sent = chars(text)
    this.remoteCaret = chars(text.slice(0, caret)).length
    try {
      this.input.setSelectionRange(caret, caret)
    } catch {
      // not focusable right now (hidden): the caret is placed when it is
    }
  }

  // for tests and the page: what the remote box is thought to hold, and its caret
  get state() {
    return { text: this.sent.join(''), caret: this.remoteCaret }
  }

  private tap(keysym: number) {
    this.key(keysym, true)
    this.key(keysym, false)
  }

  // one character, with Shift around it when it needs it
  private type(ch: string) {
    const shift = needsShift(ch)
    if (shift) this.key(XK_Shift_L, true)
    for (const c of ch) this.tap(keysymOf(c)) // a cluster (emoji + modifier) is typed code point by code point
    if (shift) this.key(XK_Shift_L, false)
  }

  // the remote caret to `to` (characters), by the fewest keys: arrows from where it is, or from
  // the start or the end of the box (Ctrl+Home, Ctrl+End) when that is nearer
  private moveTo(to: number) {
    const from = this.remoteCaret
    const len = this.sent.length
    const direct = Math.abs(to - from)
    const fromStart = to + 2
    const fromEnd = len - to + 2
    let pos = from
    if (fromStart < direct && fromStart <= fromEnd) {
      this.ctrl(XK_Home)
      pos = 0
    } else if (fromEnd < direct) {
      this.ctrl(XK_End)
      pos = len
    }
    for (; pos < to; pos++) this.tap(XK_Right)
    for (; pos > to; pos--) this.tap(XK_Left)
    this.remoteCaret = to
  }

  private ctrl(keysym: number) {
    this.key(XK_Control_L, true)
    this.tap(keysym)
    this.key(XK_Control_L, false)
  }

  // where the local caret is, in characters
  private localCaret(value: string) {
    const end = this.input.selectionEnd
    return typeof end === 'number' ? chars(value.slice(0, end)).length : chars(value).length
  }

  // the composer changed: bring the remote in line
  sync() {
    const value = this.input.value
    const after = chars(value)
    const { at, erase, insert } = diff(this.sent, after, this.localCaret(value))
    if (!erase && !insert) return
    this.moveTo(at + erase)
    for (let i = 0; i < erase; i++) this.tap(XK_BackSpace)
    for (const ch of chars(insert)) this.type(ch)
    this.sent = after
    this.remoteCaret = at + chars(insert).length
    // a line break was typed as Return, which sends a chat message: start afresh
    if (/[\n\r]/.test(insert)) this.reset()
  }

  // Listens on `wrap` (an ancestor of the composer) in the capture phase, so it runs before the
  // Guacamole keyboard's listeners on the composer and can keep events from them.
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
      this.input,
      'neko-text-seed',
      (e: CustomEvent<{ text?: string; caret?: number }>) => this.seed(String(e.detail?.text ?? ''), e.detail?.caret),
    )
    on(
      wrap,
      'keydown',
      own((e: KeyboardEvent) => {
        if (this.isText(e)) {
          // the browser edits the composer, and the input event that follows is synced
          e.stopPropagation()
          // iOS gives the keypress and keyup of a key a different code or key than its keydown,
          // so remember both
          if (e.code) this.diverted.add(e.code)
          this.diverted.add(e.key)
          return
        }
        // Shift and Caps Lock only change the letters that come as text, which carry their own
        // Shift. Passed on, the remote never had Shift held when the letter came (iOS: "Hi" came
        // out "hi"), so keep them from the Guacamole keyboard. Caret keys move the local caret
        // only; the remote caret follows with the next change.
        if (e.key === 'Shift' || e.key === 'CapsLock' || (CARET_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey)) {
          e.stopPropagation()
          this.diverted.add(e.key)
          return
        }
        // Enter, Escape, Tab, BackSpace in an empty box ...: the Guacamole keyboard sends it, and
        // the remote box may change in ways the copy cannot follow
        this.reset()
      }),
      capture,
    )
    on(
      wrap,
      'keypress',
      // the Guacamole keyboard types printable keys on keypress and cancels it, which stops the
      // browser editing the composer, so keep every text keypress from it (iOS: Shift then H came
      // out as "h" and no input event followed)
      own((e: KeyboardEvent) => {
        if (this.isText(e) || this.diverted.has(e.code) || this.diverted.has(e.key)) e.stopPropagation()
      }),
      capture,
    )
    on(
      wrap,
      'keyup',
      own((e: KeyboardEvent) => {
        const byCode = e.code !== '' && this.diverted.delete(e.code)
        const byKey = this.diverted.delete(e.key)
        if (byCode || byKey) e.stopPropagation()
      }),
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
  // keys an IME holds back, and Backspace while there is text to take it from
  private isText(e: KeyboardEvent) {
    // keyCode 229: an IME is handling the key (some browsers do not set isComposing)
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    if (e.isComposing || e.keyCode === 229 || e.key === 'Process' || e.key === 'Unidentified') return true
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    if ([...e.key].length === 1) return true
    return (e.key === 'Backspace' || e.key === 'Delete') && this.input.value !== ''
  }
}
