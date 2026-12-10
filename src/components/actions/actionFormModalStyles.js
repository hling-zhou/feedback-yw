/**
 * 举措表单弹窗布局单源（2026-12-10 抽取）：Actions「添加/编辑举措」与
 * ObservationTab「升级为举措」共用，禁各处自写。
 *
 * antd 6 Modal 结构：container（整体）→ wrapper（弹层壳）→ body（内容区）。
 * 目标形态：限制整体高度、内容区滚动、标题栏与底部按钮固定。
 */
export const ACTION_FORM_MODAL_CLASS_NAMES = {
  wrapper: 'action-form-modal-wrap',
}

// CSSProperties 显式注解：字面量推断成 string 触发 antd DeepStylesType 的 TS2322
// （Actions.jsx 旧同款错误在基线中已存在一条，本次抽取单源时顺手消灭）
/** @type {import('react').CSSProperties} */
const CONTAINER_STYLE = {
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 'calc(100vh - 48px)',
  overflow: 'hidden',
}

/** @type {import('react').CSSProperties} */
const BODY_STYLE = {
  flex: '1 1 auto',
  overflowY: 'auto',
  minHeight: 0,
}

export const ACTION_FORM_MODAL_STYLES = {
  container: CONTAINER_STYLE,
  body: BODY_STYLE,
}
