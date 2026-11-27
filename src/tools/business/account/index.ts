import { loginDeviceToolModules } from './login-devices.js'
import { deviceLockToolModules } from './device-lock.js'
import { automaticCapabilityToolModules } from './automatic-capabilities.js'
import { accountModelToolModules } from './models.js'
import { aiPointsToolModules } from './ai-points.js'
import { jiwoBeansToolModules } from './jiwo-beans.js'
import type { ArkmeToolModule } from '../../contract/module.js'
import { userProfileToolModule } from './profile.js'
import { setArkmeIdToolModule } from './set-id.js'
import { backgroundSoundPreferenceToolModules } from './background-sound.js'

export const accountBusinessToolModules: readonly ArkmeToolModule[] = [
  userProfileToolModule,
  ...deviceLockToolModules,
  ...loginDeviceToolModules,
  ...aiPointsToolModules,
  ...jiwoBeansToolModules,
  ...accountModelToolModules,
  ...automaticCapabilityToolModules,
  ...backgroundSoundPreferenceToolModules,
  setArkmeIdToolModule,
]
