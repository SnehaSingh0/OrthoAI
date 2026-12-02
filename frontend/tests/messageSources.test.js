import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import test from 'node:test'
import MessageSources from '../src/components/MessageSources.js'

test('renders source links with publisher and safe new-tab attributes', () => {
  const markup = renderToStaticMarkup(
    createElement(MessageSources, {
      sources: [
        {
          title: 'Knee pain',
          url: 'https://www.nhs.uk/conditions/knee-pain/',
          publisher: 'NHS',
        },
      ],
    }),
  )

  assert.match(markup, /aria-label="Sources"/)
  assert.match(markup, /<a href="https:\/\/www\.nhs\.uk\/conditions\/knee-pain\/" target="_blank" rel="noopener noreferrer">Knee pain<\/a>/)
  assert.match(markup, /NHS/)
})

test('does not render a sources section for missing, empty, or unsafe sources', () => {
  for (const sources of [
    undefined,
    [],
    [{ title: 'Unsafe', url: 'javascript:alert(1)' }],
    [{ title: 'No URL' }],
  ]) {
    const markup = renderToStaticMarkup(
      createElement(MessageSources, { sources }),
    )
    assert.equal(markup, '')
  }
})
