/** @typedef {import('json-schema').JSONSchema7} JSONSchema7 */

import { ROLES } from '../../src/domain/auth/permissions.js'

/** 拒绝未声明字段 */
export const STRICT_OBJECT = { additionalProperties: false }

/** Fastify 构造选项：保留 additionalProperties 校验，避免 Ajv 默认 strip 未知字段 */
export const FASTIFY_SCHEMA_OPTIONS = {
  ajv: {
    customOptions: {
      removeAdditional: false,
    },
  },
}

/**
 * 角色枚举直接引用 ROLES（src/domain/auth/permissions.js 是唯一真源），
 * 不再手抄一份——批次 2 要把这份清单通过 /api/internal/roles 交给 C，
 * 手抄的副本迟早与真源漂移。
 * @type {JSONSchema7}
 */
export const userRoleSchema = {
  type: 'string',
  enum: [...ROLES],
}

/** @type {JSONSchema7} */
export const userStatusSchema = {
  type: 'string',
  enum: ['active', 'disabled'],
}

/** @type {JSONSchema7} */
export const actionItemStatusSchema = {
  type: 'string',
  enum: [
    'pending_evaluation',
    'in_progress',
    'completed',
    'suspended',
    'not_implemented',
    'abnormal_terminated',
  ],
}

/** @type {JSONSchema7} */
export const backgroundTaskTypeSchema = {
  type: 'string',
  enum: ['import', 'retag'],
}

/** @type {JSONSchema7} */
export const uuidParamSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 64 },
  },
}

/**
 * @param {unknown} err
 * @returns {string}
 */
export function formatSchemaValidationError(err) {
  const validation = /** @type {{ validation?: { message?: string; instancePath?: string }[] }} */ (
    err
  ).validation
  if (!Array.isArray(validation) || !validation.length) {
    return err instanceof Error ? err.message : '请求参数不合法'
  }
  const first = validation[0]
  const path = first.instancePath?.replace(/^\//, '') || 'body'
  const detail = first.message || '不合法'
  return `参数 ${path} ${detail}`
}
