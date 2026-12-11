import { describe, expect, it } from 'vitest'
import {
  commitToWhatsNewItem,
  formatCommitBodyAsSummary,
  groupWhatsNewItemsByMonth,
  hasUnreadWhatsNewFeed,
  latestWhatsNewSignal,
  modulesFromScope,
  normalizeCommitBody,
  normalizeWhatsNewFeed,
  parseChangelogCategory,
  parseChangelogVisibility,
  parseConventionalSubject,
  truncateWhatsNewItems,
} from './whatsNewFeed.js'

describe('whatsNewFeed parse', () => {
  it('parses conventional subjects', () => {
    expect(parseConventionalSubject('feat(actions): 增加数据来源筛选')).toEqual({
      type: 'feat',
      scope: 'actions',
      title: '增加数据来源筛选',
    })
    expect(parseConventionalSubject('fix: 修复复制全文失败')).toEqual({
      type: 'fix',
      scope: '',
      title: '修复复制全文失败',
    })
    expect(parseConventionalSubject('Merge pull request #1')).toBeNull()
    expect(parseConventionalSubject('chore: bump deps')).toEqual({
      type: 'chore',
      scope: '',
      title: 'bump deps',
    })
  })

  it('maps scope to modules', () => {
    expect(modulesFromScope('actions')).toEqual(['actions'])
    expect(modulesFromScope('taxonomy')).toEqual(['tags'])
    expect(modulesFromScope('')).toEqual([])
    expect(modulesFromScope('unknown-scope')).toEqual(['other'])
    expect(modulesFromScope('competitor-dirty')).toEqual(['competitor_dirty'])
    expect(modulesFromScope('whats-new')).toEqual(['other'])
  })

  it('keeps full body and strips git trailers from summary', () => {
    expect(
      formatCommitBodyAsSummary(
        '第一段说明。\n\n第二段细节。\n\nCo-authored-by: Cursor <cursoragent@cursor.com>\nSigned-off-by: Dev <dev@example.com>\n',
      ),
    ).toBe('第一段说明。\n\n第二段细节。')

    expect(
      commitToWhatsNewItem({
        hash: 'abc1234',
        subject: 'feat(feedbacks): 会议待办',
        date: '2026-07-28',
        body: '详情一行\n\n更多说明\n\nSigned-off-by: Dev <dev@example.com>',
      }),
    ).toMatchObject({
      id: 'abc1234',
      category: 'feature',
      modules: ['feedbacks'],
      title: '会议待办',
      publishedAt: '2026-07-28',
      summary: '详情一行\n\n更多说明',
    })
    expect(
      commitToWhatsNewItem({
        hash: 'x',
        subject: 'chore: ignore',
        date: '2026-07-28',
      }),
    ).toBeNull()
  })

  it('normalizes escaped newlines in commit body', () => {
    expect(normalizeCommitBody('第一行\\n\\n第二行\\nChangelog: skip')).toBe(
      '第一行\n\n第二行\nChangelog: skip',
    )
    expect(formatCommitBodyAsSummary('第一行\\n\\n第二行\\n\\nSigned-off-by: Dev <dev@example.com>')).toBe(
      '第一行\n\n第二行',
    )
  })

  it('honors Changelog skip/show trailers', () => {
    expect(parseChangelogVisibility('说明\n\nChangelog: skip\n')).toBe('skip')
    expect(parseChangelogVisibility('说明\n\nChangelog: show\n')).toBe('show')
    expect(parseChangelogVisibility('说明\n\nChangelog: hide\n')).toBe('skip')
    expect(parseChangelogVisibility('说明\\n\\nChangelog: skip')).toBe('skip')

    expect(
      commitToWhatsNewItem({
        hash: 'skip1',
        subject: 'feat(workbench): 不该出现',
        date: '2026-07-28',
        body: '内部调整\n\nChangelog: skip',
      }),
    ).toBeNull()

    expect(
      commitToWhatsNewItem({
        hash: 'show1',
        subject: 'chore(settings): 强制展示',
        date: '2026-07-28',
        body: '需要告知用户\n\nChangelog: show',
      }),
    ).toMatchObject({
      id: 'show1',
      title: '强制展示',
      category: 'improvement',
      summary: '需要告知用户',
      modules: ['settings'],
    })

    expect(
      commitToWhatsNewItem({
        hash: 'skip2',
        subject: 'fix(tags): 也不该出现',
        date: '2026-07-28',
        body: '修复说明\\n\\nChangelog: skip',
      }),
    ).toBeNull()
  })

  it('declared category trailer overrides type inference (12-06 拍板)', () => {
    // 显式声明覆盖 type 推断：feat + Changelog: fix → 问题修复
    expect(
      commitToWhatsNewItem({
        hash: 'decl1',
        subject: 'feat(topicReport): 手动触发即深读',
        date: '2026-12-06',
        body: '接通的是一直存在但未生效的设计意图\n\nChangelog: fix',
      }),
    ).toMatchObject({ id: 'decl1', category: 'fix' })

    // 反向：fix + Changelog: feature → 新功能
    expect(
      commitToWhatsNewItem({
        hash: 'decl2',
        subject: 'fix(workbench): 全新入口',
        date: '2026-12-06',
        body: '说明\n\nChangelog: feature',
      }),
    ).toMatchObject({ id: 'decl2', category: 'feature' })

    // 大小写不敏感 + 末尾多 trailer 时取最后一个声明
    expect(parseChangelogCategory('说明\n\nChangelog: FIX')).toBe('fix')
    expect(parseChangelogCategory('说明\n\nChangelog: feature\nChangelog: fix')).toBe('fix')
    expect(parseChangelogCategory('说明\n\nChangelog: improvement')).toBe('improvement')
    expect(parseChangelogCategory('说明\n\n无声明')).toBeNull()

    // 声明只覆盖类别、不改变收录规则：chore + Changelog: fix 仍不收录（无 show 强制）
    expect(
      commitToWhatsNewItem({
        hash: 'decl3',
        subject: 'chore: 内部调整',
        date: '2026-12-06',
        body: '说明\n\nChangelog: fix',
      }),
    ).toBeNull()
  })

  it('groups by month and truncates', () => {
    const items = [
      { id: '1', title: 'a', category: 'feature', modules: [], publishedAt: '2026-07-01' },
      { id: '2', title: 'b', category: 'fix', modules: [], publishedAt: '2026-06-15' },
    ]
    expect(Object.keys(groupWhatsNewItemsByMonth(items)).sort()).toEqual(['2026-06', '2026-07'])
    expect(truncateWhatsNewItems(items, 1)).toHaveLength(1)
  })

  it('normalizes feed and unread signal', () => {
    const feed = normalizeWhatsNewFeed({
      generatedAt: '2026-07-29T00:00:00.000Z',
      items: [
        { id: '1', title: 't', category: 'feature', publishedAt: '2026-07-20', modules: [] },
        { id: 'bad', title: '', category: 'feature', publishedAt: '2026-07-21' },
      ],
    })
    expect(feed.items).toHaveLength(1)
    expect(latestWhatsNewSignal(feed)).toBe('2026-07-20')
    expect(hasUnreadWhatsNewFeed(feed, null)).toBe(true)
    expect(hasUnreadWhatsNewFeed(feed, '2026-07-21')).toBe(false)
    expect(hasUnreadWhatsNewFeed(feed, '2026-07-19')).toBe(true)
  })
})
