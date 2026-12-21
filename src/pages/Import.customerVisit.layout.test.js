import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Import customer visit upload rules', () => {
  const source = readFileSync(resolve(import.meta.dirname, 'Import.jsx'), 'utf8')

  it('allows multi-file customer visit upload and shows the new template hint', () => {
    expect(source).toContain("const singleFileEnrichImport = followUpImport")
    expect(source).toContain('省代表回访支持最多')
    // 2026-11-09 锚点改为稳定前缀：可选列说明文案多次演进，具体列举不再锚定
    expect(source).toContain(
      '模板需含数据月份、客户名称、客户编码、产品名称、回访结果',
    )
    expect(source).toContain('拖拽或点击选择省代表回访文件（可多选）')
  })

  it('12-18 设计 D9：导入页去掉「评分来源」（字段映射项与三处提示文案）', () => {
    const typesSource = readFileSync(resolve(import.meta.dirname, '../lib/types.js'), 'utf8')
    // 导入页字段映射清单不再登记「评分来源」列
    expect(typesSource).not.toContain("label: '评分来源'")
    // 三处提示文案（表头校验提示 / 多文件导入提示 / 未识别表头提示）均不再提及
    expect(source).not.toContain('评分来源')
    expect(source).toContain('登录账号名称、相应投诉工单、内部评估、经办人、备注、集团名称为可选列')
    expect(source).toContain('登录账号名称、原工单编号为可选列')
    expect(source).toContain('用户信息/客户反馈摘要、内部结论等列')
  })

  // 2026-12-19 设计 §3.8 F5：导入不再挂接明细，matchedCount / metaOnlyCount 随 matchLibraryRecord 一起删除。
  // 提交判断若仍读 matchedCount（恒 undefined）会把导入挡住——锚定只看回访记录数。
  it('12-19 设计 F5：提交与结果显示只看回访记录数，不再读取匹配统计与挂接文案', () => {
    expect(source).toContain('if (!customerVisitPreview?.visitMetaCount) {')
    expect(source).toContain('customerVisitPreview.visitMetaCount > 0,')
    expect(source).toContain('added: dry.visitMetaCount,')
    expect(source).not.toContain('matchedCount')
    expect(source).not.toContain('metaOnlyCount')
    // 预览阶段不再为了软匹配拉全库记录
    expect(source).not.toContain('loadPostUseLibraryRecords')
    expect(source).not.toContain('isPostUseRatingLibraryRecord')
    // 用户可见文案：不再描述「软匹配 / 匹配挂接 / 挂接到匹配的评价明细」
    expect(source).not.toContain('软匹配挂到')
    expect(source).not.toContain('匹配挂接')
    expect(source).not.toContain('并已挂接到匹配的评价明细')
  })
})
