import { describe, expect, it } from 'vitest'
import { buildWhatsNewFeed } from './generate-whats-new.mjs'

describe('buildWhatsNewFeed', () => {
  it('only keeps feat/fix after mapping', () => {
    const feed = buildWhatsNewFeed({
      since: 'aaa',
      repoCommit: 'bbb',
      now: '2026-07-29T12:00:00.000Z',
      repoUrl: 'https://github.com/acme/app',
      overrides: {
        '111aaaa': {
          summary: '- 覆盖摘要',
        },
      },
      commits: [
        {
          hash: '111aaaa',
          date: '2026-07-28',
          subject: 'feat(actions): 新筛选',
          body: '',
        },
        {
          hash: '222bbbb',
          date: '2026-07-27',
          subject: 'chore: ignore me',
          body: '',
        },
        {
          hash: '333cccc',
          date: '2026-07-26',
          subject: 'fix: 修 bug',
          body: '',
        },
      ],
    })
    expect(feed.since).toBe('aaa')
    expect(feed.items).toHaveLength(2)
    expect(feed.items[0].commitUrl).toBe('https://github.com/acme/app/commit/111aaaa')
    expect(feed.items[0].summary).toBe('- 覆盖摘要')
    expect(feed.items.map((i) => i.category)).toEqual(['feature', 'fix'])
  })

  it('drops items whose override is hidden:true (12-06 方案 A)', () => {
    const feed = buildWhatsNewFeed({
      since: 'aaa',
      repoCommit: 'bbb',
      now: '2026-07-29T12:00:00.000Z',
      overrides: {
        '111aaaa': { hidden: true },
      },
      commits: [
        { hash: '111aaaa', date: '2026-07-28', subject: 'feat(actions): 新筛选', body: '' },
        { hash: '333cccc', date: '2026-07-26', subject: 'fix: 修 bug', body: '' },
      ],
    })
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0].id).toBe('333cccc')
  })

  it('hidden:false / 无 hidden 字段的 override 不移除条目', () => {
    const feed = buildWhatsNewFeed({
      since: 'aaa',
      repoCommit: 'bbb',
      now: '2026-07-29T12:00:00.000Z',
      overrides: {
        '111aaaa': { hidden: false, title: '覆盖标题' },
        '333cccc': { summary: '仅覆盖摘要' },
      },
      commits: [
        { hash: '111aaaa', date: '2026-07-28', subject: 'feat(actions): 新筛选', body: '' },
        { hash: '333cccc', date: '2026-07-26', subject: 'fix: 修 bug', body: '' },
      ],
    })
    expect(feed.items).toHaveLength(2)
    expect(feed.items.find((i) => i.id === '111aaaa')?.title).toBe('覆盖标题')
    expect(feed.items.find((i) => i.id === '333cccc')?.summary).toBe('仅覆盖摘要')
  })
})
