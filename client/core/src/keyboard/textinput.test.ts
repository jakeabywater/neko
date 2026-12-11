// The on-screen keyboard text buffer: what the remote is sent as the textarea changes the way iOS
// changes it (typing, a correction, a predictive word, a deletion, a line break).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { TextInput, diff, keysymOf } from './textinput.ts'

const BS = 0xff08
const RET = 0xff0d
const SHIFT = 0xffe1

const setup = () => {
  const sent: number[] = []
  const input = { value: '', setSelectionRange() {} } as unknown as HTMLTextAreaElement
  const text = new TextInput(
    input,
    // key presses, and Shift releases as -SHIFT
    (k, down) => (down || k === SHIFT) && sent.push(down ? k : -k),
    () => true,
  )
  // the browser changed the textarea to `v`; returns what the remote got, as text with ⌫ and ⏎,
  // and [ ] for Shift down and up
  const edit = (v: string) => {
    sent.length = 0
    input.value = v
    text.sync()
    const show = (k: number) =>
      k === SHIFT ? '[' : k === -SHIFT ? ']' : k === BS ? '⌫' : k === RET ? '⏎' : String.fromCodePoint(k & 0xffffff)
    return sent.map(show).join('')
  }
  return { input, text, edit }
}

test('diff: characters to erase from the end, then the text to type', () => {
  assert.deepEqual(diff('teh', 'the'), { erase: 2, insert: 'he' })
  assert.deepEqual(diff('hel', 'hello '), { erase: 0, insert: 'lo ' })
  assert.deepEqual(diff('abc', 'ab'), { erase: 1, insert: '' })
  assert.deepEqual(diff('a😀', 'a'), { erase: 1, insert: '' }, 'an emoji is one character')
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
  const { input, edit } = setup()
  assert.equal(edit('t'), 't')
  assert.equal(edit('te'), 'e')
  assert.equal(edit('teh'), 'h')
  // insertReplacementText / delete + insert: the field ends as "the " either way
  assert.equal(edit('the '), '⌫⌫he ')
  // predictive tap: "wor" becomes "world " (the suggestion adds a space)
  edit('the wor')
  assert.equal(edit('the world '), 'ld ')
  // deleteContentBackward
  assert.equal(edit('the world'), '⌫')
  assert.equal(input.value, 'the world')
  // a suggestion that changes the whole word
  assert.equal(edit('the words'), '⌫⌫ds')
})

test('a line break types Return and starts afresh; reset empties the field without sending', () => {
  const { input, text, edit } = setup()
  edit('hi')
  assert.equal(edit('hi\n'), '⏎')
  assert.equal(input.value, '')
  assert.equal(edit('x'), 'x')
  text.reset()
  assert.equal(input.value, '')
  assert.equal(edit('y'), 'y', 'nothing to erase after a reset')
})

test('the kept text is cut to the last words at a word break, never mid-word', () => {
  const { input, edit } = setup()
  let v = ''
  for (const w of 'one two three four five six seven eight nine ten eleven twelve thirteen'.split(' ')) {
    v = input.value + w
    edit(v) // mid-word: never cut
    assert.ok(input.value.endsWith(w))
    edit(input.value + ' ')
  }
  assert.ok(input.value.length <= 64 && input.value.length >= 24, input.value)
  assert.match(input.value, /^\S/, 'starts at a word')
  // still in sync: a correction of the last word only erases that word
  const before = input.value
  assert.equal(edit(before.replace(/thirteen $/, 'thirty ')), '⌫⌫⌫⌫y ')
})
