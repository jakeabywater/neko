// The composer: what the remote is sent as the text box changes the way iOS changes it (typing, a
// correction, a predictive word, a deletion, a caret moved by a tap or the space bar, a line break).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { TextInput, chars, diff, keysymOf } from './textinput.ts'

const BS = 0xff08
const RET = 0xff0d
const SHIFT = 0xffe1
const CTRL = 0xffe3
const LEFT = 0xff51
const RIGHT = 0xff53
const HOME = 0xff50
const END = 0xff57

// a stand-in remote text box that applies the keys the way Chromium does
const remoteBox = () => {
  let text: string[] = []
  let caret = 0
  let ctrl = false
  return {
    key(k: number) {
      if (k === CTRL) return
      if (k === LEFT) caret = Math.max(0, caret - 1)
      else if (k === RIGHT) caret = Math.min(text.length, caret + 1)
      else if (k === HOME && ctrl) caret = 0
      else if (k === END && ctrl) caret = text.length
      else if (k === BS) {
        if (caret > 0) text.splice(--caret, 1)
      } else if (k !== SHIFT) {
        text.splice(caret++, 0, String.fromCodePoint(k & 0xffffff))
      }
    },
    set ctrl(v: boolean) {
      ctrl = v
    },
    get value() {
      return chars(text.join('')).join('')
    },
    get caret() {
      return caret
    },
    load(t: string, c: number) {
      text = [...t]
      caret = c
    },
  }
}

const setup = () => {
  const sent: number[] = []
  const box = remoteBox()
  let caretAt: number | null = null
  const input = {
    value: '',
    get selectionEnd() {
      return caretAt ?? this.value.length
    },
    setSelectionRange(_a: number, b: number) {
      caretAt = b
    },
  } as unknown as HTMLTextAreaElement
  const text = new TextInput(
    input,
    (k, down) => {
      if (k === CTRL) box.ctrl = down
      if (down) box.key(k)
      if (down || k === SHIFT) sent.push(down ? k : -k)
    },
    () => true,
  )
  // the browser changed the composer to `v` with the caret at `caret` (default: the end);
  // returns what the remote got, as text with ⌫ ⏎ ← → and [ ] for Shift down and up
  const edit = (v: string, caret?: number) => {
    sent.length = 0
    input.value = v
    caretAt = caret ?? null
    text.sync()
    const show = (k: number) =>
      k === SHIFT
        ? '['
        : k === -SHIFT
          ? ']'
          : k === BS
            ? '⌫'
            : k === RET
              ? '⏎'
              : k === LEFT
                ? '←'
                : k === RIGHT
                  ? '→'
                  : k === CTRL
                    ? '^'
                    : k === HOME
                      ? 'Home'
                      : k === END
                        ? 'End'
                        : String.fromCodePoint(k & 0xffffff)
    return sent.map(show).join('')
  }
  return { input, text, edit, box }
}

test('diff: where the change is, what goes, what comes', () => {
  const d = (a: string, b: string, c?: number) => diff(chars(a), chars(b), c)
  assert.deepEqual(d('teh', 'the'), { at: 1, erase: 2, insert: 'he' })
  assert.deepEqual(d('hel', 'hello '), { at: 3, erase: 0, insert: 'lo ' })
  assert.deepEqual(d('abc', 'ab'), { at: 2, erase: 1, insert: '' })
  assert.deepEqual(d('a😀', 'a'), { at: 1, erase: 1, insert: '' }, 'an emoji is one character')
  assert.deepEqual(d('a👍🏽b', 'ab'), { at: 1, erase: 1, insert: '' }, 'an emoji with a skin tone is one character')
  // deleting one of two equal letters: the caret says which
  assert.deepEqual(d('hello', 'helo', 2), { at: 2, erase: 1, insert: '' })
  assert.deepEqual(d('hello', 'helo', 3), { at: 3, erase: 1, insert: '' })
  assert.deepEqual(d('ab', 'aXb', 2), { at: 1, erase: 0, insert: 'X' })
  assert.equal(keysymOf('a'), 0x61)
  assert.equal(keysymOf('é'), 0xe9)
  assert.equal(keysymOf('😀'), 0x0100_0000 | 0x1f600)
  assert.equal(keysymOf('\n'), RET)
})

test('uppercase letters and shifted symbols are typed with Shift held: the server looks keys up with the held modifiers', () => {
  const { edit } = setup()
  assert.equal(edit('Hi'), '[H]i')
  assert.equal(edit('Hi! '), '[!] ')
  assert.equal(edit('Hi! Is it "OK"? @me 1,2.'), '[I]s it ["][O][K]["][?] [@]me 1,2.')
  assert.equal(edit('Hi! Is it "OK"? @me 1,2.É'), '[É]')
})

test('typing, an autocorrection on space, a predictive word, deleting', () => {
  const { edit, box } = setup()
  assert.equal(edit('t'), 't')
  assert.equal(edit('te'), 'e')
  assert.equal(edit('teh'), 'h')
  assert.equal(edit('the '), '⌫⌫he ')
  edit('the wor')
  assert.equal(edit('the world '), 'ld ')
  assert.equal(edit('the world'), '⌫')
  assert.equal(edit('the words'), '⌫⌫ds')
  assert.equal(box.value, 'the words')
})

test('the caret moved (a tap, the space bar): the remote caret follows only when the text changes', () => {
  const { edit, box } = setup()
  edit('I love this so much')
  // caret moved back after "love" (nothing is sent for a move alone), then a typo fixed there
  assert.equal(edit('I lov this so much', 5), '^Home→→→→→→⌫')
  assert.equal(box.value, 'I lov this so much')
  assert.equal(edit('I love this so much', 6), 'e')
  // a word inserted further on
  assert.equal(edit('I love this so very much', 20), '^End←←←←very ')
  assert.equal(box.value, 'I love this so very much')
  // back to the end, typing again
  assert.equal(edit('I love this so very much!'), '^End[!]')
  assert.equal(box.value, 'I love this so very much!')
  assert.equal(box.caret, 25)
})

test('far moves use Ctrl+Home and Ctrl+End', () => {
  const { edit, box } = setup()
  const long = 'x'.repeat(100)
  edit(long)
  assert.equal(edit('A' + long, 1), '^Home[A]')
  assert.equal(box.value, 'A' + long)
  assert.equal(edit('A' + long + 'B'), '^End[B]')
  assert.equal(box.value, 'A' + long + 'B')
})

test('a selection replaced, and a deletion after the caret', () => {
  const { edit, box } = setup()
  edit('see you tomorrow')
  assert.equal(edit('see you later', 13), '⌫⌫⌫⌫⌫⌫⌫⌫later')
  assert.equal(box.value, 'see you later')
  // forward delete of "you " with the caret after "see "
  assert.equal(edit('see later', 4), '←←←←←⌫⌫⌫⌫')
  assert.equal(box.value, 'see later')
})

test('seed: the composer starts as a copy of the remote box, caret included', () => {
  const { input, text, edit, box } = setup()
  box.load('draft text', 6)
  text.seed('draft text', 6)
  assert.equal(input.value, 'draft text')
  assert.deepEqual(text.state, { text: 'draft text', caret: 6 })
  assert.equal(edit('draft new text', 10), 'new ')
  assert.equal(box.value, 'draft new text')
  assert.equal(edit('draft new text!'), '^End[!]')
  assert.equal(box.value, 'draft new text!')
})

test('a line break types Return and starts afresh; reset empties the composer without sending', () => {
  const { input, text, edit } = setup()
  edit('hi')
  assert.equal(edit('hi\n'), '⏎')
  assert.equal(input.value, '')
  assert.equal(edit('x'), 'x')
  text.reset()
  assert.equal(input.value, '')
  assert.equal(edit('y'), 'y', 'nothing to erase after a reset')
})

test('long text is kept whole', () => {
  const { input, edit, box } = setup()
  let v = ''
  for (const w of 'one two three four five six seven eight nine ten eleven twelve thirteen'.split(' ')) {
    v += w + ' '
    edit(v)
  }
  assert.equal(input.value, v)
  assert.equal(box.value, v)
  assert.equal(edit(v.replace('thirteen ', 'thirty ')), '←⌫⌫⌫y')
  assert.equal(box.value, v.replace('thirteen ', 'thirty '))
})
