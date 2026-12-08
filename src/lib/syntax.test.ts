import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCodeColours } from './codeColours.ts'
import { parsePatch } from './diff.ts'
import { colourRows } from './highlight.ts'
import { markdownBlocks } from './markdownDiff.ts'
import { languageById, languageOf, markTemplateActions, normalizeExtension } from './syntax.ts'

test('the language comes from the extension, yours first', () => {
  assert.equal(languageOf('infra/main.tofu')?.id, 'hcl')
  assert.equal(languageOf('charts/shop/values-eu.yaml')?.id, 'yaml')
  assert.equal(languageOf('Deploy.PS1')?.id, 'powershell')
  assert.equal(languageOf('charts/shop/templates/_helpers.tpl')?.id, 'gotmpl')
  assert.equal(languageOf('README.md')?.id, 'markdown')
  assert.equal(languageOf('Dockerfile'), null)
  assert.equal(languageOf('.gitignore'), null)
  assert.equal(languageOf('notes.txt'), null)
  assert.equal(languageOf('values.j2', { j2: 'yaml' })?.id, 'yaml')
  assert.equal(languageOf('main.tf', { tf: 'json' })?.id, 'json')
  // A mapping to a language that doesn't exist (edited by hand) falls back to the built-in one
  assert.equal(languageOf('main.tf', { tf: 'cobol' })?.id, 'hcl')
  assert.equal(languageOf('x.toString'), null)
})

test('an extension is read without its dot, and must be a plain word', () => {
  assert.equal(normalizeExtension('.J2'), 'j2')
  assert.equal(normalizeExtension('*.tfvars'), 'tfvars')
  assert.equal(normalizeExtension(' yaml-tmpl '), 'yaml-tmpl')
  assert.equal(normalizeExtension('a b'), null)
  assert.equal(normalizeExtension(''), null)
  assert.equal(normalizeExtension('../x'), null)
})

test("a Go template's actions are picked out, cutting the tokens they cross", () => {
  const tokens = [
    { content: 'image: ', color: 'k' },
    { content: '"{{ .Values.image }}:', color: 's' },
    { content: '{{ .Chart.AppVersion }}"', color: 's' },
  ]
  const out = markTemplateActions(tokens, 'T')
  assert.equal(out.map((t) => t.content).join(''), tokens.map((t) => t.content).join(''))
  assert.deepEqual(
    out.filter((t) => t.color === 'T').map((t) => t.content),
    ['{{ .Values.image }}', '{{ .Chart.AppVersion }}'],
  )
  assert.deepEqual(out[1], { content: '"', color: 's' })
  const plain = [{ content: 'a: 1', color: 'k' }]
  assert.equal(markTemplateActions(plain, 'T'), plain)
})

test('the Code colours settings keep what is well-formed', () => {
  assert.deepEqual(parseCodeColours(null), { on: true, soft: false, renderMarkdown: false, extensions: {} })
  assert.deepEqual(parseCodeColours('not json'), { on: true, soft: false, renderMarkdown: false, extensions: {} })
  assert.deepEqual(parseCodeColours('[1]'), { on: true, soft: false, renderMarkdown: false, extensions: {} })
  assert.deepEqual(parseCodeColours(JSON.stringify({ on: false, soft: true, renderMarkdown: 'yes', extensions: { '.J2': 'yaml', x: 'cobol', 'a b': 'json', tf: 3 } })), {
    on: false,
    soft: true,
    renderMarkdown: false,
    extensions: { j2: 'yaml' },
  })
})

test("a Markdown diff's runs of kept, added and removed lines make its blocks", () => {
  const rows = parsePatch(['@@ -1,3 +1,3 @@', ' # Title', ' ', '-Old text', '+New **text**', '+and more', '@@ -20,1 +20,1 @@', ' - item', '\\ No newline at end of file'].join('\n'))
  assert.deepEqual(markdownBlocks(rows), [
    { kind: 'ctx', text: '# Title\n' },
    { kind: 'del', text: 'Old text' },
    { kind: 'add', text: 'New **text**\nand more' },
    { kind: 'gap', text: '' },
    { kind: 'ctx', text: '- item' },
  ])
  assert.deepEqual(markdownBlocks([]), [])
})

test("each side of a diff is coloured as its own text, so a comment that spans lines stays one", async () => {
  const rows = parsePatch(['@@ -1,3 +1,3 @@', ' /* a comment', '-   old */ int a;', '+   new */ int b;', ' class C {}'].join('\n'))
  const tokens = await colourRows(rows, languageById('csharp')!)
  const colourOf = (i: number, word: string) => tokens[i]?.find((t) => t.content.includes(word))?.color
  assert.equal(tokens[0], null)
  assert.equal(colourOf(1, 'comment'), 'var(--sx-c)')
  // Both the removed and the added line are still in the comment that the context line opened
  assert.equal(colourOf(2, 'old'), 'var(--sx-c)')
  assert.equal(colourOf(3, 'new'), 'var(--sx-c)')
  assert.equal(colourOf(3, 'int'), 'var(--sx-w)')
  assert.equal(colourOf(4, 'class'), 'var(--sx-w)')
})

test('YAML keys, strings, numbers and comments each have their colour; a new hunk starts afresh', async () => {
  const rows = parsePatch(['@@ -1,2 +1,2 @@', ' image:', '+  tag: "1.5.0" # pinned', '+  replicas: 3', '@@ -40,1 +40,1 @@', ' name: shop'].join('\n'))
  const tokens = await colourRows(rows, languageById('yaml')!)
  const colourOf = (i: number, word: string) => tokens[i]?.find((t) => t.content.includes(word))?.color
  assert.equal(colourOf(2, 'tag'), 'var(--sx-k)')
  assert.equal(colourOf(2, '1.5.0'), 'var(--sx-s)')
  assert.equal(colourOf(2, 'pinned'), 'var(--sx-c)')
  assert.equal(colourOf(3, '3'), 'var(--sx-n)')
  assert.equal(colourOf(5, 'name'), 'var(--sx-k)')
})
