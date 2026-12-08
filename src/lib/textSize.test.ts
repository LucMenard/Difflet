import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCodeSize, parseTextSize, stepTextSize } from './textSize.ts'

test('a stored text size is read back, anything else is the default', () => {
  assert.equal(parseTextSize('larger'), 'larger')
  assert.equal(parseTextSize('small'), 'small')
  assert.equal(parseTextSize(null), 'default')
  assert.equal(parseTextSize('huge'), 'default')
  assert.equal(parseTextSize('toString'), 'default')
})

test('a stored code size is read back when it is one of the sizes offered', () => {
  assert.equal(parseCodeSize('14'), 14)
  assert.equal(parseCodeSize('16'), 16)
  assert.equal(parseCodeSize('15'), 12)
  assert.equal(parseCodeSize(null), 12)
  assert.equal(parseCodeSize('abc'), 12)
})

test('Ctrl + and Ctrl − step one size, and stop at the ends', () => {
  assert.equal(stepTextSize('default', 1), 'large')
  assert.equal(stepTextSize('large', 1), 'larger')
  assert.equal(stepTextSize('larger', 1), 'larger')
  assert.equal(stepTextSize('default', -1), 'small')
  assert.equal(stepTextSize('small', -1), 'small')
})
