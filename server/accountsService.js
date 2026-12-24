/**
 * 统一账号服务 C 的调用客户端。
 *
 * A 侧所有主动调用 C 的地方都走这里，统一三件事：
 * - 共享密钥：`X-Internal-Token`，值来自环境变量 INTERNAL_TOKEN
 * - 超时：默认 8 秒，避免 C 无响应时把 A 的请求线程拖住
 * - 错误归一化：网络错误、非 2xx、业务错误码都收敛成可判断的返回值
 *
 * 为什么不让调用方直接 fetch：
 * 角色回传、ticket 核销、密码代验三处对「C 不可用」的处理策略不同
 * （回传要报错、核销要提示重试、代验要判失败），但「怎么算失败」必须一致，
 * 否则同一场故障在不同入口表现不一，排查时难以归因。
 *
 * 地址未配置时一律抛 AccountsServiceUnavailable，不静默跳过——
 * 静默跳过会让「忘了配」表现为「功能不生效」，很难发现。
 */

import { resolveAccountsServiceBase, resolveInternalToken } from './config.js'

/** 默认超时，单位毫秒 */
const DEFAULT_TIMEOUT_MS = 8000

/**
 * C 不可用（未配置地址、网络失败、超时、5xx）。
 * 调用方据此决定给用户什么提示。
 */
export class AccountsServiceUnavailable extends Error {
  /**
   * @param {string} message
   * @param {unknown} [cause]
   */
  constructor(message, cause) {
    super(message)
    this.name = 'AccountsServiceUnavailable'
    this.cause = cause
  }
}

/**
 * C 明确拒绝了这次调用（4xx，带业务错误码）。
 * 与「不可用」区分：这类错误重试也没用，要改数据或改参数。
 */
export class AccountsServiceRejected extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {number} status
   * @param {unknown} [payload]
   */
  constructor(message, code, status, payload) {
    super(message)
    this.name = 'AccountsServiceRejected'
    this.code = code
    this.status = status
    this.payload = payload
  }
}

/**
 * 发一个请求到 C。
 * @param {string} path 以 / 开头的接口路径
 * @param {{ method?: string, body?: unknown, timeoutMs?: number }} [options]
 * @returns {Promise<any>} 解析后的 `data` 字段
 */
export async function callAccountsService(path, options = {}) {
  const base = resolveAccountsServiceBase()
  const token = resolveInternalToken()

  if (!base) {
    throw new AccountsServiceUnavailable(
      '未配置 ACCOUNTS_SERVICE_BASE，无法连接统一账号服务',
    )
  }
  if (!token) {
    throw new AccountsServiceUnavailable('未配置 INTERNAL_TOKEN，无法调用统一账号服务')
  }

  const url = `${base}${path}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  let res
  try {
    res = await fetch(url, {
      method: options.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': token,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    })
  } catch (err) {
    const reason = err?.name === 'AbortError' ? '请求超时' : err?.message || '网络错误'
    throw new AccountsServiceUnavailable(`统一账号服务不可用：${reason}`, err)
  } finally {
    clearTimeout(timer)
  }

  let payload = null
  try {
    payload = await res.json()
  } catch {
    payload = null
  }

  if (res.status >= 500) {
    throw new AccountsServiceUnavailable(
      `统一账号服务异常（HTTP ${res.status}）`,
      payload,
    )
  }

  if (!res.ok) {
    throw new AccountsServiceRejected(
      payload?.message || `统一账号服务拒绝了请求（HTTP ${res.status}）`,
      payload?.code || 'rejected',
      res.status,
      payload,
    )
  }

  return payload?.data ?? payload
}

/**
 * A13：回传 A 角色修改。
 *
 * 返回体含 `session_version`（C 分配），A 用它写本地会话版本，
 * 使已签发的 JWT 因版本落后而失效——改角色即踢下线。
 *
 * @param {{ username: string, roleA: string, roleVersion: number }} input
 * @returns {Promise<{ role_a: string, role_version_a: number, status: string, session_version: number }>}
 */
export async function reportRoleToAccounts({ username, roleA, roleVersion }) {
  return callAccountsService('/api/internal/role-report', {
    body: {
      username,
      role_a: roleA,
      role_version: roleVersion,
    },
  })
}

/**
 * 阶段 3：用一次性 ticket 换取用户信息。
 * C 侧会校验签名、有效期、jti 是否已用、session_version 是否仍一致。
 *
 * @param {string} ticket
 * @returns {Promise<{ user: Record<string, unknown>, session_version: number }>}
 */
export async function consumeTicketAtAccounts(ticket) {
  return callAccountsService('/api/sso/consume', { body: { ticket } })
}

/**
 * A9：MCP 密钥页的密码二次验证。
 * C 只回答对不对，不签发会话。
 *
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{ ok: boolean }>}
 */
export async function verifyPasswordAtAccounts(username, password) {
  return callAccountsService('/api/sso/verify-password', {
    body: { username, password },
  })
}

/**
 * A12 的对向调用：取 C 侧的 A 角色清单（实际清单由 A 提供，此函数供自检与调试）。
 * @returns {Promise<{ roles: string[], default_role: string, labels: Record<string,string> }>}
 */
export async function fetchRoleCatalogFromAccounts() {
  return callAccountsService('/api/platform-roles/a', { method: 'GET' })
}

/** 仅供测试：判断当前是否具备调用 C 的配置 */
export function isAccountsServiceConfigured() {
  return Boolean(resolveAccountsServiceBase() && resolveInternalToken())
}
