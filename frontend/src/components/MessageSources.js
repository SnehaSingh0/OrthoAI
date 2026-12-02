import { createElement } from 'react'

function getSafeSource(source) {
  if (
    typeof source?.title !== 'string' ||
    !source.title.trim() ||
    typeof source?.url !== 'string' ||
    !source.url.trim()
  ) {
    return null
  }

  let url
  try {
    url = new URL(source.url.trim())
  } catch {
    return null
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    return null
  }

  return {
    title: source.title.trim(),
    url: source.url.trim(),
    publisher:
      typeof source.publisher === 'string' ? source.publisher.trim() : '',
  }
}

function MessageSources({ sources }) {
  const safeSources = Array.isArray(sources)
    ? sources.map(getSafeSource).filter(Boolean)
    : []

  const uniqueSources = [
    ...new Map(safeSources.map((source) => [source.url, source])).values(),
  ]

  if (uniqueSources.length === 0) {
    return null
  }

  return createElement(
    'section',
    { className: 'message-sources', 'aria-label': 'Sources' },
    createElement('h3', { className: 'message-sources__heading' }, 'Sources'),
    createElement(
      'ul',
      { className: 'message-sources__list' },
      ...uniqueSources.map((source) =>
        createElement(
          'li',
          { className: 'message-sources__item', key: source.url },
          createElement(
            'a',
            {
              href: source.url,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            source.title,
          ),
          source.publisher
            ? createElement(
                'span',
                { className: 'message-sources__publisher' },
                source.publisher,
              )
            : null,
        ),
      ),
    ),
  )
}

export default MessageSources
