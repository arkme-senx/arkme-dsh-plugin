import { addGroupBotToolModule } from './add-group.js'
import { createBotToolModule } from './create.js'
import { connectOpenClawBotToolModule } from './connect-openclaw.js'
import { listBotsToolModule } from './list.js'
import { listGroupBotsToolModule } from './list-group.js'
import { botManageToolModules } from './manage.js'
import { openBotChatToolModule } from './open-chat.js'
import { removeGroupBotToolModule } from './remove-group.js'

export const botToolModules = [
  listBotsToolModule,
  createBotToolModule,
  connectOpenClawBotToolModule,
  openBotChatToolModule,
  ...botManageToolModules,
  listGroupBotsToolModule,
  addGroupBotToolModule,
  removeGroupBotToolModule,
] as const
