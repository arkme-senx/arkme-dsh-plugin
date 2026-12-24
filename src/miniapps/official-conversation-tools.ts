// PARITY_SPEC: docs/feature-parity/common-groups-miniapp.md (跨端对齐必读：官方公开「共同群聊」小程序双环境标识与宿主/客户端共用过滤逻辑)
/**
 * Shared pure constants & predicates for official conversation MiniApps, usable by both
 * trusted Node host (`src/host-api.ts`) and browser renderer (`src/client/*`).
 */

export const COMMON_GROUPS_MINIAPP_DISPLAY_NAME = '共同群聊'
export const COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID = 'mp-3d59659d6fbc471d96a07d4e6a28a9cf'
export const COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID = 'mp-de1ee4d91700488e97fb934b0c83168c'
export const COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE = /^mp-[0-9a-f]{32}$/

export function isOfficialCommonGroupsMiniAppExtensionId(extensionId: string | null | undefined): boolean {
  const normalized = (extensionId ?? '').trim().toLowerCase()
  if (!COMMON_GROUPS_MINIAPP_EXTENSION_ID_RE.test(normalized)) return false
  return (
    normalized === COMMON_GROUPS_MINIAPP_PROD_EXTENSION_ID ||
    normalized === COMMON_GROUPS_MINIAPP_TEST_EXTENSION_ID
  )
}
