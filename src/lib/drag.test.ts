import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownTargets, type DropTarget } from './drag.ts'

const target = (id: string, sprocket = false): DropTarget => ({ id, name: id, help: '', tone: 'plain', icon: 'comment', sprocket, run: () => {} })

test("shows Sprocket's targets only while it answers, and four at most", () => {
  const all = [target('change', true), target('explain', true), target('comment'), target('viewed'), target('more')]
  assert.deepEqual(shownTargets(all, true).map((t) => t.id), ['change', 'explain', 'comment', 'viewed'])
  assert.deepEqual(shownTargets(all, false).map((t) => t.id), ['comment', 'viewed', 'more'])
})
