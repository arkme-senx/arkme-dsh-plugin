import { authAccountHostRoutes } from './auth-account.js'
import { chatMessagesHostRoutes } from './chat-messages.js'
import { devicesHostRoutes } from './devices.js'
import { extensionsMiniAppsRemoteHostRoutes } from './extensions-miniapps-remote.js'
import { recordsCalendarArrangementsHostRoutes } from './records-calendar-arrangements.js'
import { recordingsCallsHostRoutes } from './recordings-calls.js'
import { socialDirectoryHostRoutes } from './social-directory.js'
import { teamHostRoutes } from './team.js'
import { mergeHostRouteTables, type HostRouteContext, type HostRouteHandler, type HostRouteTable } from './types.js'

export { mergeHostRouteTables, type HostRouteContext, type HostRouteHandler, type HostRouteTable }

export const HOST_ROUTE_TABLE: HostRouteTable = mergeHostRouteTables(
  authAccountHostRoutes,
  chatMessagesHostRoutes,
  socialDirectoryHostRoutes,
  teamHostRoutes,
  recordsCalendarArrangementsHostRoutes,
  recordingsCallsHostRoutes,
  devicesHostRoutes,
  extensionsMiniAppsRemoteHostRoutes,
)
