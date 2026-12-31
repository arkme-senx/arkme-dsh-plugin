/** Application copy only. User-authored text is never looked up in this table. */
export const arkmeEnglish: Record<string, string> = Object.fromEntries(`
录音时间所属时区|Recording source timezone
来源时区|Source timezone
来源时区 {v0}|Source timezone: {v0}
确认所选时间与时区|Confirm selected times and timezone
确认时间与时区|Confirm time and timezone
日历与归档时区：{v0}|Calendar and archive timezone: {v0}
请选择 UTC 偏移|Choose UTC offset
UTC 偏移 {v0}|UTC offset: {v0}
请确认旧队列的录音来源时区后再导入|Confirm the recording source timezone before continuing this older queue.
未从文件识别到录音时间，请确认或修改后再导入|No recording time was found in the file. Confirm or edit the time before importing.
录音时间无效，或该时间在所选时区不存在|The recording time is invalid or does not exist in the selected timezone.
该时间因夏令时出现两次，请选择 UTC 偏移|This time occurs twice because of daylight saving. Choose a UTC offset.
所选 UTC 偏移与录音时间不匹配|The UTC offset does not match this recording time.
录音来源时区无效|Invalid recording source timezone.
所选文件的归档时区不同，请分批导入|The selected files have different archive timezones. Import them separately.
录音时区确认失败|Could not confirm the recording timezone.
请选择明确的录音时区|Choose an explicit recording timezone.
请选择有效的录音来源时区|Choose a valid recording source timezone.
本机设置保存失败，请重新选择后重试|Could not save your settings on this computer. Select the option again to retry.
最近授权于 {time}|Last authorized {time}
{name}（本机）|{name} (Local)
{name} 中已存在自定义或非当前账号/环境的 jotmo 配置，为避免覆盖原有设置未自动替换，请手动检查或更新。|A custom jotmo MCP entry (or one from another account/environment) already exists in {name} and was kept untouched. Review or update it manually.
{name} 配置文件不是有效 JSON，请先手动检查后再试。|{name} config file is not valid JSON. Fix it manually and retry.
无法自动完成 {name} 授权配置，请重试或展开手动方式。|Could not complete {name} setup automatically. Retry or use the manual option below.
即我账号已变化，请重新打开弹窗后再试。|Your Arkme account changed. Reopen this dialog and retry.
服务端授权已立即失效，但未能自动清理本机配置文件中的 jotmo 条目，请手动检查移除。|Server authorization was revoked immediately, but the local jotmo config entry could not be cleaned automatically. Remove it manually.
本机专属连接密钥状态暂时无法读取，部分已连接记录可能未完整显示，请稍后重新打开弹窗刷新。|Could not load local dedicated key connections right now. Some connected records may be missing; reopen this dialog to refresh.
Antigravity（反重力）|Antigravity
一键连接 Codex|One-click connect Codex
一键连接 Claude Code|One-click connect Claude Code
一键连接 Antigravity|One-click connect Antigravity
一键连接 Today AI|One-click connect Today AI
重新生成密钥并打开 Today|Generate new key & open Today
打开 Today 凭据窗口|Open Today credentials window
正在打开 Today…|Opening Today…
下载 Today|Download Today
复制地址并打开 Claude 设置|Copy URL & open Claude settings
仅复制地址|Copy URL only
复制 JSON 配置|Copy JSON config
打开开发者控制台|Open Developer Console
本机已安装|Installed
本机已安装 · 支持一键连接|Installed · One-click connect
本机已安装 Claude Code · 支持一键连接|Claude Code installed · One-click connect
网页 / 桌面端|Web / Desktop
Codex 已连接|Codex connected
Claude 已连接|Claude connected
Antigravity 已连接|Antigravity connected
Today AI 已连接|Today AI connected
管理 Codex|Manage Codex
连接 Codex|Connect Codex
管理 Claude|Manage Claude
连接 Claude|Connect Claude
管理 Antigravity|Manage Antigravity
连接 Antigravity|Connect Antigravity
管理 Today AI|Manage Today AI
连接 Today AI|Connect Today AI
手动命令方式|Manual command
手动 OAuth 命令方式|Manual OAuth command
手动配置方式|Manual configuration
同意后将生成独立专属连接密钥并自动写入本机 Claude Code 配置（仅当前用户可读），无需打开终端或重复登录，可随时在下方解除连接。|Approving creates a dedicated revocable key and writes it to your local Claude Code config (owner-read only). No terminal or second sign-in required.
同意后将生成独立专属连接密钥并自动写入 ~/.gemini/config/mcp_config.json（仅当前用户可读），无需打开终端或重复登录，可随时在下方解除连接。|Approving creates a dedicated revocable key and writes it to ~/.gemini/config/mcp_config.json (owner-read only). No terminal or second sign-in required.
同意后将生成独立专属连接密钥并自动复制到剪贴板，同时打开 Today「即我」凭据窗口（粘贴后点击连接即可）；可随时在下方解除连接。|Approving creates a dedicated revocable key, copies it to your clipboard, and opens Today's Arkme credentials dialog so you can paste and connect.
检测到本机已安装 Today，可一键生成专属密钥、自动复制到剪贴板并直接打开 Today「即我」凭据窗口，粘贴即可完成连接。|Today detected. Create a dedicated key, copy it automatically, and open Today's Arkme credentials window to paste and connect.
可一键生成 Today AI 专属连接密钥并自动复制到剪贴板，打开 Today 进入「连接应用 → 即我」粘贴即可完成连接。|Create and copy a dedicated Today AI key, then paste it under Connectors → Arkme in Today.
先在即我开发者控制台创建个人 API Key，再在 Today 的「连接应用 → 即我」中粘贴连接。|Create a personal API Key in the Arkme Developer Console, then paste it under Connectors → Arkme in Today.
也可在即我开发者控制台手动创建个人 API Key，并在 Today 的「连接应用 → 即我」中粘贴连接。|Or create a personal API Key in the Arkme Developer Console and paste it under Connectors → Arkme in Today.
Today 内置「即我」默认对接正式环境。如需连接 TEST 环境，请在 Today 的「添加自定义 MCP」中填写以下地址，并在开发者控制台创建个人 API Key：|Today's built-in Arkme connector targets production. For TEST, add a Custom MCP in Today with this URL and a personal API Key from the Developer Console:
Today 内置「即我」默认对接官方正式环境。当前为自定义开放平台环境，请在 Today 的「添加自定义 MCP」中填写以下 MCP 地址，并在开发者控制台创建个人 API Key：|Today's built-in Arkme connector targets official production. For this custom OpenAPI environment, add a Custom MCP in Today with this URL and a personal API Key from the Developer Console:
Today 内置「即我」连接器仅支持正式环境，非正式环境请使用自定义 MCP 配置。|Today's built-in Arkme connector only supports official production. Use Custom MCP for non-production environments.
正在确认当前开放平台环境…|Verifying OpenAPI environment…
复制 MCP 地址|Copy MCP URL
已生成密钥|Key issued
已生成专属密钥|Dedicated key issued
待撤销密钥|Revoke pending
重试撤销密钥|Retry revoking key
已撤销待处理密钥。|Pending key revoked.
已撤销当前密钥，但被替换的旧密钥未能确认撤销且本机登记写入失败。请前往开发者控制台检查并手动删除多余密钥。|Current key revoked, but revocation of the replaced key could not be confirmed and the local registry could not be updated. Check the Developer Console and delete any extra key manually.
服务端密钥已撤销，但未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。|The server key was revoked, but the local authorization registry could not be updated. Check file permissions and reopen this dialog, or verify in the Developer Console.
已撤销当前密钥，但被替换的旧密钥尚未确认撤销。请在下方继续重试撤销或前往开发者控制台手动删除。|Current key revoked, but revocation of the replaced key is still pending. Retry revoking it below or delete it manually in the Developer Console.
已撤销当前密钥，但暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。|Current key revoked, but revocation of the replaced key could not be confirmed. Check the Developer Console and delete it manually if needed.
未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。|Could not update the local authorization registry. Check file permissions and reopen this dialog, or verify in the Developer Console.
本机配置清理失败，且被替换的旧密钥未能确认撤销与更新本机登记。请前往开发者控制台检查并手动删除多余密钥。|Local config cleanup failed, and neither revocation of the replaced key nor local registry update could be confirmed. Check the Developer Console and delete any extra key manually.
本机配置清理尚未完成，且被替换的旧密钥尚未确认撤销。请在下方重试撤销或前往开发者控制台手动删除。|Local config cleanup is still pending, and revocation of the replaced key is also pending. Retry revoking it below or delete it manually in the Developer Console.
本机配置清理尚未完成，且暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。|Local config cleanup is still pending, and revocation of the replaced key could not be confirmed. Check the Developer Console and delete it manually if needed.
已清理本机配置，但被替换的旧密钥未能确认撤销且本机登记写入失败。请前往开发者控制台检查并手动删除多余密钥。|Local config cleaned up, but revocation of the replaced key could not be confirmed and the local registry could not be updated. Check the Developer Console and delete any extra key manually.
已清理本机配置，但未能更新本机授权登记文件。请检查文件权限后重新打开弹窗，或前往开发者控制台确认。|Local config cleaned up, but the local authorization registry could not be updated. Check file permissions and reopen this dialog, or verify in the Developer Console.
已清理本机配置，但被替换的旧密钥尚未确认撤销。请在下方继续重试撤销或前往开发者控制台手动删除。|Local config cleaned up, but revocation of the replaced key is still pending. Retry revoking it below or delete it manually in the Developer Console.
已清理本机配置，但暂时无法确认被替换的旧密钥是否已自动撤销。请前往开发者控制台检查并手动删除。|Local config cleaned up, but revocation of the replaced key could not be confirmed. Check the Developer Console and delete it manually if needed.
暂时无法撤销该密钥，请稍后重试或前往开发者控制台手动删除。|Could not revoke this key right now. Retry shortly or delete it manually in the Developer Console.
存在尚未确认撤销的专属连接密钥，请立即重试撤销或前往开发者控制台手动删除。|A dedicated key could not be confirmed revoked. Retry revoking it now or delete it manually in the Developer Console.
已生成并复制 Today AI 专属密钥，并已打开 Today 凭据窗口。直接粘贴并点击「连接」即可完成。|Generated and copied your Today AI key and opened Today's credentials window. Paste and click Connect to finish.
已生成并复制 Today AI 专属密钥，但未检测到本机 Today 客户端。打开 Today 后进入「连接应用 → 即我」粘贴即可。|Generated and copied your Today AI key, but Today is not installed locally. Open Today and paste it under Connectors → Arkme.
已生成并复制 Today AI 专属密钥，请打开 Today 进入「连接应用 → 即我」直接粘贴连接。|Generated and copied your Today AI key. Open Today and paste it under Connectors → Arkme.
已打开 Today「即我」凭据窗口。请粘贴此前复制的专属密钥并点击「连接」；若剪贴板已变化，可点击「重新生成密钥并打开 Today」。|Opened Today's Arkme credentials window. Paste the key you copied and click Connect, or generate a new key if your clipboard changed.
未检测到本机 Today 客户端，请先下载安装或手动打开 Today。|Today desktop app was not detected locally. Download or open Today manually.
暂时无法打开 Today，请手动打开 Today 并进入「连接应用 → 即我」。|Could not open Today automatically. Open Today manually and go to Connectors → Arkme.
无法将密钥写入系统剪贴板，本次签发的密钥已自动撤销。请检查剪贴板权限后重试，或展开下方手动方式。|Could not copy the key to your clipboard, so the newly minted key was automatically revoked. Check clipboard permissions and retry, or use the manual option below.
无法将密钥写入系统剪贴板，且自动撤销尚未确认。请在下方重试撤销密钥，或前往开发者控制台手动删除。|Could not copy the key to your clipboard and automatic revocation could not be confirmed. Retry revoking it below or delete it manually in the Developer Console.
未能完成 {name} 授权配置，且自动撤销尚未确认。请在下方重试撤销密钥，或前往开发者控制台手动删除。|Could not complete {name} setup and automatic revocation could not be confirmed. Retry revoking it below or delete it manually in the Developer Console.
无法将密钥写入系统剪贴板，且暂时无法确认本次签发密钥是否已自动撤销。请稍后重新打开弹窗刷新，或前往开发者控制台检查并手动删除。|Could not copy the key to your clipboard and could not confirm whether the newly minted key was revoked. Reopen this dialog later to refresh or delete it in the Developer Console.
未能完成 {name} 授权配置，且暂时无法确认本次签发密钥是否已自动撤销。请稍后重新打开弹窗刷新，或前往开发者控制台检查并手动删除。|Could not complete {name} setup and could not confirm whether the newly minted key was revoked. Reopen this dialog later to refresh or delete it in the Developer Console.
未能完成 {name} 授权配置，本次签发的密钥已自动撤销，请重试或展开手动方式。|Could not complete {name} setup, so the newly minted key was automatically revoked. Retry or use the manual option below.
无法将密钥写入系统剪贴板，且未能确认自动撤销或保存待撤销记录。请前往开发者控制台检查并手动删除多余的 {name} 密钥。|Could not copy the key to your clipboard, and neither automatic revocation nor local pending tracking could be confirmed. Check the Developer Console and delete any extra {name} key manually.
未能完成 {name} 授权配置，且未能确认自动撤销或保存待撤销记录。请前往开发者控制台检查并手动删除多余的 {name} 密钥。|Could not complete {name} setup, and neither automatic revocation nor local pending tracking could be confirmed. Check the Developer Console and delete any extra {name} key manually.
已取消本次 Today AI 授权。|Canceled this Today AI authorization.
检测到本机已安装 Claude Code，可一键在当前即我窗口直接确认授权并写入配置，无需打开终端或重复登录。|Claude Code detected. Approve directly inside Arkme to write your local config with no terminal or second sign-in.
可一键在当前即我窗口确认授权并写入 Claude Code 用户配置（~/.claude.json），无需打开终端或重复登录。|Approve directly inside Arkme to write your Claude Code user config (~/.claude.json) with no terminal or second sign-in.
检测到本机已安装 Antigravity（反重力），可一键在当前即我窗口直接确认授权并写入全局 MCP 配置，无需打开终端或重复登录。|Antigravity detected. Approve directly inside Arkme to write your global MCP config with no terminal or second sign-in.
可一键在当前即我窗口确认授权并写入 Antigravity 全局配置（~/.gemini/config/mcp_config.json），Antigravity App、IDE 与 agy CLI 通用。|Approve directly inside Arkme to write your global Antigravity config (~/.gemini/config/mcp_config.json) shared by the App, IDE, and agy CLI.
也可在终端运行以下命令添加并授权：|Or run this command in your terminal to add and authorize:
在终端运行以下命令，Codex 会自动打开浏览器登录即我并同意授权（无需创建 API Key）。|Run this command in your terminal. Codex will open your browser to sign in to Arkme and approve access without creating an API Key.
需要重新授权时，运行|To re-authorize later, run
复制命令|Copy command
已复制 Codex 命令。|Copied Codex command.
已复制 Claude Code 命令。|Copied Claude Code command.
已复制 MCP 地址。|Copied MCP URL.
已复制 MCP 地址并打开 Claude 连接器设置，直接粘贴即可。|Copied the MCP URL and opened Claude Connectors settings. Paste it there.
已打开 Claude 连接器设置，请手动复制下方 MCP 地址后粘贴。|Opened Claude Connectors settings. Copy the MCP URL below and paste it there.
也可在终端运行以下命令添加，再在 Claude Code 中输入 /mcp 选择 jotmo 走浏览器授权：|Or run this command in your terminal, then run /mcp in Claude Code and select jotmo to sign in via browser:
先在即我开发者控制台创建个人 API Key，再在 ~/.gemini/config/mcp_config.json 中添加以下配置并替换密钥：|Create a personal API Key in the Arkme Developer Console, then add this entry to ~/.gemini/config/mcp_config.json with your key:
已复制 Antigravity MCP 配置模板。|Copied Antigravity MCP config template.
已取消本次 Claude Code 授权。|Canceled this Claude Code authorization.
已取消本次 Antigravity 授权。|Canceled this Antigravity authorization.
等待 Codex 授权…|Waiting for Codex authorization…
等待 Claude 授权…|Waiting for Claude authorization…
暂未检测到新授权。请确认 Codex 使用同一环境和即我账号。|No new authorization detected yet. Confirm Codex uses the same environment and Arkme account.
暂未检测到新授权。请确认 Claude 使用同一环境和即我账号。|No new authorization detected yet. Confirm Claude uses the same environment and Arkme account.
未检测到本机 Codex CLI，可使用下方手动命令完成连接。|Codex CLI was not detected locally. Use the manual command below to connect.
当前开放平台环境尚未启用 Codex 回环回调，请确认服务端已允许 http://127.0.0.1/callback。|Codex loopback callback is not enabled in this environment. Confirm http://127.0.0.1/callback is allowlisted on the server.
无法自动启动 Codex，请展开下方手动命令完成连接。|Could not start Codex automatically. Expand the manual command below to connect.
点击下方按钮复制地址并直达 Claude「连接器」设置，添加自定义连接器后粘贴地址。|Click below to copy the URL and open Claude Connectors settings, then add a custom connector and paste it.
选择「立即登录」和「自动注册」，在即我页面同意授权即可自动完成连接。|Choose "Sign in now" and "Auto-register", then approve on the Arkme page to finish connecting.
Claude 接入方式|Claude connection method
Codex 中已存在自定义 jotmo 配置，为避免覆盖原有设置未自动替换，请手动检查或使用下方命令更新。|A custom jotmo MCP entry already exists in Codex and was kept untouched. Review or update it manually with the command below.
已写入 Codex 配置并启动授权，请在浏览器中完成确认。|Wrote the Codex config and started authorization. Approve it in your browser to finish.
检测到本机已安装 Codex CLI，可一键写入即我 MCP 配置并在当前即我窗口直接确认授权，无需打开终端或重复登录。|Codex CLI detected. One-click configure Arkme MCP and approve directly inside Arkme without opening a terminal or signing in again.
正在准备 Codex 授权…|Preparing Codex authorization…
确认授权|Confirm authorization
允许 {name} 通过即我 MCP 使用你的账号能力|Allow {name} to access your Arkme account via MCP
该客户端通过本机回环回调接入，请确认此次连接是由你本人主动发起。|This client connects via a local loopback callback. Confirm that you initiated this request.
使用即我当前提供的全部公开 MCP 工具|Use all public MCP tools currently provided by Arkme
按你的账号权限读取数据，也可以执行创建、修改或删除等操作|Read data and perform create, update, or delete actions using your account permissions
查看录音列表|View recording list
读取录音转写|Read recording transcripts
授权后无需重复登录，你可随时在下方解除连接。|No second sign-in required. You can revoke this connection below at any time.
同意授权|Approve
正在完成授权…|Completing authorization…
拒绝|Deny
已取消本次 Codex 授权。|Canceled this Codex authorization.
授权请求已过期，请重新点击「一键连接 Codex」。|Authorization request expired. Click "One-click connect Codex" to try again.
当前即我账号状态不可用，无法完成授权。|Your Arkme account is currently inactive and cannot approve this authorization.
Codex 未完成本地凭证保存，请重试一键连接或使用下方手动命令。|Codex did not finish saving local credentials. Retry one-click connect or use the manual command below.
授权未能完成，请重试一键连接或使用下方手动命令。|Could not complete authorization. Retry one-click connect or use the manual command below.
暂时无法读取授权请求，请重试或使用下方手动命令。|Could not load the authorization request. Retry or use the manual command below.
登录已失效，请重新登录即我后再试。|Your session expired. Sign in to Arkme again and retry.
通话结束后自动生成 AI 总结|Automatically generate an AI summary after calls
通话 AI 总结|Call AI summary
呼叫阿森|Call Asen
自动识别快记中的实体，运行时消耗 AI 额度。|Automatically recognize entities in notes, using AI allowance.
通话结束后自动生成 AI 总结，生成时会消耗 AI 积分。|Automatically generate an AI summary after calls. Generation uses AI credits.
发生时间|Time recorded
已定位的转写|Located transcript
已定位原句|Original passage located
查看当天全部转写|View the full day
正在定位原句…|Locating the original passage…
加载更早的转写|Load earlier transcript
加载更晚的转写|Load later transcript
正在加载更早的转写…|Loading earlier transcript…
正在加载更晚的转写…|Loading later transcript…
重试加载更早的转写|Retry loading earlier transcript
重试加载更晚的转写|Retry loading later transcript
已到当天最早的转写|Start of the day's transcript
已到当天最晚的转写|End of the day's transcript
转写已更新，重新定位|Transcript updated. Locate again
原句定位失败|Could not locate the original passage
当前状态|Current status
已停用，停用后 Arkme 已启动|Disabled. Arkme started after disabling the extension.
插件名称|Plugin name
插件来源|Plugin source
安装包|Package archive
本地目录|Local directory
未记录|Not recorded
Harness 原始错误|Original Harness error
已复制诊断|Diagnostics copied
复制诊断信息|Copy diagnostics
发送给 Deepseek Harness 排查|Investigate with Deepseek Harness
正在准备诊断信息…|Preparing diagnostics…
诊断信息已填入，请确认后发送|Diagnostics are ready. Review and send.
复制失败，可手动选择并复制详细原因。|Copy failed. Select and copy the diagnostic details manually.
请根据以上诊断找到原插件项目。如果来源是安装包，请先定位源码。检查 Web 入口、激活函数和依赖服务的注册时机，复现后再修改。如果错误中出现 loading，它只表示检查当时的状态，请验证具体原因。修复并重新构建后，请告诉我何时点击「重新启用并重启」，以及用哪个实际操作验证插件功能。|Use these diagnostics to locate the original plugin project. If the source is a package archive, locate its source code first. Check the web entry point, activation function and when required services register. Reproduce the failure before editing. If the error says loading, verify the cause behind that observation. After fixing and rebuilding, tell me when to re-enable and restart, and how to verify the plugin works.
可用模型|Available models
即我可用模型|Arkme models
查看官方模型，可在对应功能中选用|Explore official models to use in the corresponding features
刷新模型目录|Refresh model catalog
关闭模型目录|Close model catalog
搜索模型名称或提供方|Search models or providers
筛选模型适用场景|Filter by use case
正在读取官方模型…|Loading official models…
暂时无法读取模型目录|Could not load the model catalog
部分场景暂时无法读取，已展示可确认的模型。|Some use cases are unavailable. Verified models are shown.
共 {v0} 个模型|{v0} models
没有找到匹配的模型|No matching models
该场景暂未提供可用模型|No models available for this use case
查看 {v0} 的能力与费用|View capabilities and pricing for {v0}
能力与费用|Capabilities and pricing
识别与分析|Recognition and analysis
使用 AI 积分|Uses AI points
计费信息待确认|Billing not confirmed
每 1,000 Token，单位：积分|AI points per 1,000 tokens
缓存输入|Cached input
该场景的计费详情暂未提供|Pricing details are not available for this use case
模型能力及费用以对应场景为准，实际费用按用量结算。|Capabilities and pricing vary by use case. Charges are based on actual usage.
模型目录会随官方开放情况更新|The catalog updates as official models become available
读取于 {v0}|Read at {v0}
选择导出文件夹|Choose export folder
更换导出文件夹|Change export folder
将快记与原文件直接保存到本地文件夹。|Save notes and original files directly to a local folder.
已选择文件夹|Folder selected
选择文件夹失败|Could not choose a folder
导出文件夹|Export folder
选择文件夹|Choose folder
正在选择…|Choosing…
先建立完整备份|Create a complete backup first
增量进度读取失败|Could not read incremental progress
尚未建立完整备份|No complete backup yet
自动保存新增、修改和移除的内容，包括补录的旧日期记录。增量不限次数，不占用全量导出额度。|Save new, changed and removed content, including backdated records. Incremental exports are unlimited and do not use the full export allowance.
已保存阅读位置，联网后同步已读状态|Reading position saved. Read status will sync when connected.
本机没有已保存的聊天记录，联网后重试|No chat history is saved on this device. Reconnect and try again.
本机没有已保存的更早消息，联网后重试|No earlier messages are saved on this device. Reconnect and try again.
当前离线，显示本机已保存的聊天记录|Offline. Showing chat history saved on this device.
离线时无法读取云端记录|Cloud records are unavailable offline.
当前离线，将导出上次完整保存的本地副本。|You are offline. The last complete local copy will be exported.
复用本地备份，仅同步变化，不占用全量导出次数。|Reuse the local backup and sync changes without using the full export allowance.
日期与全部导出共用原有云端导出额度；本地已有原文件会优先复用。|Date and full cloud exports share the existing allowance. Locally saved originals are reused first.
数据截至：|Data as of:
以上为所选范围的本地已保存数量，完成同步后更新。|These are locally saved counts for the selected range. They update after syncing.
请先在所选文件夹建立完整备份，再使用增量。|Create a complete backup in the selected folder before using incremental export.
当前服务尚未支持文件夹导出，请更新后重试。|This server does not support folder export yet. Update and retry.
包含图片、语音等原文件|Include original images, audio and other files
原文件|Original files
不含隐私锁定内容。导出成功后自动保存增量进度。|Privacy-locked content is excluded. Incremental progress is saved automatically after a successful export.
正在写入本地文件夹|Writing to the local folder
正在确认导出信息…|Checking export details…
增量导出|Incremental export
按日期导出|Export by date
全部导出|Export all
正在准备导出…|Preparing export…
正在同步快记和原文件…|Syncing notes and original files…
正在生成并校验备份文件…|Generating and verifying backup files…
正在确认备份已保存…|Confirming the saved backup…
已同步 {v0} 条快记|Synced {v0} notes
正在取消导出…|Canceling export…
取消请求已发出，已保存内容保留；若仍在收尾，请稍后重试。|Cancellation requested. Saved content is retained; retry after any ongoing cleanup.
导出已取消，已下载的原文件保留供重试。|Export canceled. Downloaded originals are kept for retry.
已导出到本地文件夹|Exported to the local folder
内容与原文件已保存，无需另行下载。|Content and originals are saved. No separate download is needed.
继续导出|Export again
内容已保存，导出额度确认暂未完成，请勿重复发起云端全量导出。|Content is saved, but allowance confirmation is pending. Do not start another full cloud export.
增量同步不限次数|Unlimited incremental syncs
云端全量及日期导出沿用原有额度|Full and date cloud exports use the existing allowance
导出到文件夹|Export to folder
确认导出到所选文件夹？|Export to the selected folder?
将保存所选内容及原文件，成功后使用一次云端导出额度。取消或失败不扣次数。|Save the selected content and originals. A successful export uses one cloud export allowance. Cancellation or failure does not use it.
选择导出日期|Choose export dates
查看 Arko 回复建议|View Arko suggestions
Arko 回复建议|Arko suggestions
正在帮你想一句更合适的话…|Thinking of a suitable response…
暂未获得回复建议|No suggestion is available yet
查看建议|View suggestions
展开查看|View more
关闭建议|Close suggestions
重新读取|Reload
为什么这样建议|Why this suggestion
建议暂时无法更新|Suggestions could not be refreshed
当前输入框暂不可用|The composer is currently unavailable
导出日期范围|Export date range
保存确认失败，请重试。|Could not confirm the saved backup. Please retry.
上次成功保存：|Last successfully saved:
先保存一份完整备份|Save a complete backup first
正在读取增量进度…|Loading incremental progress…
正在统计本次导出范围…|Counting content in this export…
请先完成一次全部导出并确认保存，再使用增量。|Export all content and confirm the file is saved before using incremental export.
选择全部|Select all content
新增 {v0} 条 · 更新 {v1} 条 · 移除 {v2} 条|{v0} new · {v1} updated · {v2} removed
暂无新增或更新内容。|No new or updated content.
已确认保存，日期导出不会改变增量进度。|Save confirmed. Date exports do not change incremental progress.
已确认保存，下次将自动选择增量。|Save confirmed. Incremental export will be selected next time.
文件完整保存后，请确认保存；取消下载请勿确认。|Confirm once the complete file is saved. Do not confirm a canceled download.
我已保存|I have saved it
确认导出所选内容？|Export the selected content?
将按当前范围生成备份，并使用导出额度。|Create a backup for the selected range using your export allowance.
确认文件已完整保存？|Is the complete file saved?
只有文件已完整保存到你的电脑后才确认。仅生成备份或取消下载，不应更新增量进度。|Confirm only after the complete file is saved on your computer. Generating an archive or canceling its download must not advance incremental progress.
确认已保存|Confirm saved
正在更新进度…|Updating progress…
按日期|By date
增量|Incremental
开始日期|Start date
结束日期|End date
快捷日期|Date shortcuts
本月|This month
最近7天|Last 7 days
上月|Last month
请选择开始日期和结束日期。|Choose a start date and an end date.
日期无效，请重新选择。|Invalid date. Please choose again.
结束日期不能早于开始日期。|The end date cannot be before the start date.
按记录显示日期筛选，包含结束日期全天。|Filter by the date shown on each record, including the entire end date.
增量导出说明|About incremental export
增量进度尚未接通|Incremental progress is not connected yet
接通后自动选择上次成功保存后新增和修改的内容，包括补录的旧日期记录。|Once connected, selects new and updated content since the last successfully saved backup, including backdated records.
首次需要建立完整备份；取消或保存失败不会推进进度。增量包需与此前备份一起保留。|A full backup is required first. Canceling or failing to save will not advance progress. Keep incremental archives with previous backups.
接通后将显示本次范围的记录和附件数量。|Record and attachment counts for this selection will appear once connected.
包含图片、语音等附件|Include images, audio, and other attachments
不含隐私锁定内容。|Privacy-locked content is excluded.
当前仍可选择全部内容并包含附件进行导出。|You can currently export all content with attachments.
暂无可导出的记录。|No records to export.
接通前不会创建导出任务或使用额度。|No export task or allowance will be used until connected.
最近生成备份：|Last archive generated:
原句待定位，可查看原通话|Quote not located. You can open the original call.
原句待定位，暂不高亮任何语句|Quote not located. No transcript segment is highlighted.
通话转写处理中，可查看原通话|Transcript processing. You can open the original call.
通话转写处理中，暂不高亮语句|Transcript processing. No transcript segment is highlighted.
即我设置|Arkme settings
即我设置分类|Arkme settings categories
语言|Language
显示时区|Display time zone
中国（北京时间 UTC+08:00）|China (Beijing time UTC+08:00)
其他时区|Other time zones
外观|Appearance
浅色|Light
深色|Dark
跟随系统|System
长图|Long image
停止听写|Stop dictation
正在识别语音|Recognizing speech
正在开启麦克风…|Starting microphone…
正在实时听写，文字会持续更新|Listening live. Text updates continuously.
正在识别剩余语音…|Recognizing remaining speech…
听写已停止|Dictation stopped
重试写入|Retry inserting text
复制识别结果|Copy recognized text
关闭听写提示|Close dictation notice
请先将光标放到可编辑的正文中|Place the cursor in editable text first.
标记|Highlight
取消标记|Remove highlight
共享标记|Shared highlight
标记（仅此电脑）|Highlight (this computer)
取消标记（仅此电脑）|Remove highlight (this computer)
标记范围|Highlight visibility
会话成员可见|Visible to chat members
仅此电脑可见|Only on this computer
在我的设备间同步|Sync across my devices
标记范围：{v0}|Highlight visibility: {v0}
同步失败，已有内容仍可阅读|Sync failed. Existing content is still available.
尚未开启分析|Analysis is off
暂时无法确认分析设置|Analysis settings are temporarily unavailable
「探索 → 个人档案」|Explore → Personal profile
手机快记列表或详情|Mobile: note list or details
手机聊天页面|Mobile: chat page
左侧「安排」|Plans in the left navigation
「探索 → 目标」|Explore → Goals
开启后自动分析，消耗 AI 额度。|Enabled features analyze automatically and use your AI allowance.
开启后自动处理，按模型使用偏好调用。官方模型消耗积分，自提供模型使用提供方账号额度。|Automatic processing follows your model preferences. Official models use Arkme points; your models use the provider account allowance.
额度使用说明|AI allowance usage
AI 自动分析|Automatic AI analysis
自动使用额度|Automatic allowance usage
录音时说「帮我记一下」和要记的内容，上传后保存为快记，必要时由你确认。仅处理开启后新上传的录音，使用 AI 额度。|While recording, say “帮我记一下” followed by your note. After upload, it is saved as a note, with your confirmation when needed. Only recordings newly uploaded after enabling are processed. Uses AI allowance.
自动分析开启后的新录音与聊天内容，识别相关的线下交流并融入对应会话上下文，仅你可见；单日设有 AI 额度封顶。|Automatically analyze new recordings and chats after enabling to link related in-person conversations into your private chat context (subject to a daily AI quota cap).
自动识别快记实体|Automatically recognize entities in notes
从新快记中识别人物、地点等实体。|Recognize people, places, and other entities in new notes.
识别开启后新增的快记中的人物、地点等实体，使用 AI 额度。|Recognize people, places, and other entities in notes added after enabling. Uses AI allowance.
快记实体识别|Note entity recognition
自动分析目标|Automatically analyze goals
录音口令记事|Voice-command notes
在私聊和群聊消息下方提供建议，仅你可见。|Offers suggestions beneath private and group chat messages, visible only to you.
在聊天中回看相关的线下交流，仅你可见。|Revisit related in-person conversations from your chats, visible only to you.
阅读新快记，有想法时在快记下方回应你。|Reads new notes and responds beneath them when it has an insight.
开启后会自动使用 AI 额度。|Uses AI allowance automatically when enabled.
持续更新个人档案。首次开启会分析所选来源的历史材料。|Keep your personal profile up to date. The first analysis includes historical material from your selected sources.
目标|Goals
自动识别设置|Automatic recognition settings
开启功能|Enable feature
自动整理个人档案|Automatically organize personal profile
阿森有想法（快记）|Asen’s thoughts (notes)
阿森有想法（聊天）|Asen’s thoughts (chats)
自动识别安排|Automatically identify plans
阿森会阅读你开启后新增的快记，在有想法时给出回应。|Asen reads notes added after you enable this feature and responds when it has something to offer.
阿森会根据你开启后的聊天内容给出想法，仅你自己可见。|Asen offers thoughts on chats after you enable this feature. Only you can see them.
使用说明|Usage details
个人档案已授权，重试启动分析|Profile authorized. Retry starting analysis
操作未完成，已重新读取当前设置。请检查后重试。|The operation did not complete. Current settings have been reloaded. Review them and try again.
无法读取当前设置，请重试|Could not load current settings. Please try again.
正在读取设置…|Loading settings…
正在开启…|Enabling…
同意并开启|Agree and enable
开启自动 AI|Enable automatic AI
目标自动更新|Automatic goal updates
聊天建议|Chat suggestions
快记建议|Note suggestions
个人档案|Personal profile
根据开启后的新材料自动更新目标。|Automatically update goals using new material after opt-in.
录音语音触发|Recording voice triggers
录音 {startTime}|Recording {startTime}
未命名录音|Unnamed recording
确认保存当前内容|Confirm saving the displayed content
内容边界待确认，仅保存当前显示的文字。请试听核对后保存。|The content boundary is uncertain. Only the displayed text will be saved. Listen and verify before saving.
原文或原音已更新，这条旧识别记录无法保存。请查看当前录音，或忽略此记录。|The transcript or audio has changed, so this old candidate cannot be saved. Review the current recording or ignore this candidate.
上下文超出处理范围，仅保留可核验的原音范围，无法生成完整记事。|The context exceeds the processing limit. Only the verifiable source audio range is retained; a complete note could not be produced.
录音日历「更多 → 语音触发」|Recording calendar → More → Voice triggers
从开启后的快记、录音总结和通话中识别自己的安排。|Identify your tasks from notes, recording summaries and calls after opt-in.
自动 AI|Automatic AI
当天录音实体|Entities from this recording day
实体|Entities
查看录音实体|View recording entities
查看实体 {name}|View entity {name}
关闭实体列表|Close entity list
实体类型|Entity type
录音内容已更新，请刷新实体列表|Recording content changed. Refresh the entity list.
识别未完成，已有结果仅供参考|Recognition is incomplete. Existing results are provisional.
当天录音尚无实体识别结果|No recognition results for this day yet.
识别中，结果可能继续更新|Recognizing entities. Results may change.
等待实体识别|Waiting to recognize entities
正在准备识别|Preparing entity recognition
正在处理实体|Processing entities
等待转写完成|Waiting for transcription
等待剩余转写完成|Waiting for the remaining transcription
尚未识别实体|Entities have not been recognized yet
部分转写异常|Some transcription is unavailable
部分转写异常，已有实体可查看|Some transcription is unavailable. Existing entities are still accessible
转写异常，暂无法继续识别|Transcription is unavailable. Recognition cannot continue yet
开始识别|Start recognition
正在提交…|Submitting…
未能确认识别已开始，请刷新后重试|Could not confirm recognition started. Refresh before retrying
正在识别实体|Recognizing entities
正在核对实体|Reviewing entities
正在保存结果|Saving results
正在恢复识别|Recovering recognition
当天识别结果|Recognition results for this day
正在读取实体…|Loading entities…
暂时无法显示实体列表|Entity list is unavailable.
实体更新失败，请刷新重试|Could not refresh entities. Try again.
自动更新已暂停，请手动刷新|Automatic updates paused. Refresh to continue.
刷新实体|Refresh entities
当前类型下没有实体|No entities in this category.
暂无已识别实体|No recognized entities yet.
{count} 次提及|{count} mentions
提及位置不可用，请刷新实体列表|Mention locations are unavailable. Refresh the entity list.
正在读取提及…|Loading mentions…
原文位置已不可用|Original location unavailable
暂无可用提及|No available mentions
上一页提及|Previous mentions
下一页提及|Next mentions
原文已更新，请刷新录音后重试|Transcript changed. Refresh the recording and try again.
上一页实体|Previous entities
下一页实体|Next entities
人物|People
组织|Organizations
宠物|Pets
事件|Events
项目|Projects
作品|Works
品牌|Brands
团队搜索结果|Team search result
申请已提交，等待审批|Request submitted, awaiting approval
申请加入团队|Apply to join team
模型请求失败，请稍后重试或选择其他模型。|The model request failed. Try again later or choose another model.
模型生成超时，请重试或选择其他模型。|Generation timed out. Try again or choose another model.
模型生成已中断，请重试。|Generation was interrupted. Try again.
模型输出不完整，请重试或选择其他模型。|The model returned an incomplete result. Try again or choose another model.
当天录音内容超出本次处理范围，请联系开发团队。|This day's recordings exceed the processing limit. Contact the development team.
生成内容未通过完整性检查，请重试。|The generated content failed the completeness check. Try again.
生成未完成，请重试或选择其他模型。|Generation did not complete. Try again or choose another model.
正在读取模型…|Loading models…
选择模型并重试|Choose a model and retry
暂无可用生成模型，请稍后重试。|No generation models are available. Try again later.
位置来源|Location sources
位置日期|Location date
查看所有位置|View all locations
全部日期|All dates
返回 {date}|Back to {date}
当前日期显示个人记录的设备位置|This date shows device locations from your own records.
返回位置|Back to locations
定位到当前位置|Go to current location
当前位置|Current location
正在获取当前位置…|Getting current location…
请在系统或浏览器设置中允许位置访问后重试|Allow location access in your system or browser settings, then try again.
请开启系统定位服务后重试|Turn on system location services, then try again.
请完成位置授权后重试|Allow location access, then try again.
当前环境不支持定位，请在支持定位的客户端或浏览器中打开|Location is unavailable here. Open in a client or browser that supports location.
获取当前位置超时，请重试|Getting your location timed out. Try again.
暂时无法定位到当前位置，请重试|Could not get your current location. Try again.
百度地图加载失败，可选择下方地点查看记录|Baidu Maps could not load. Select a location below to view its records.
可查看的地点|Available locations
位置来源筛选|Filter location sources
筛选位置来源|Filter location sources
关闭地点记录|Close location records
该地点的记录|Records at this location
{count} 条位置记录|{count} location records
快记的位置|Locations in my notes
我发送的位置|Locations I sent
发给我的位置|Locations sent to me
群聊中的位置|Locations in group chats
部分历史安排无法确认来源日期，当前仅显示已确认属于当天的安排。|Some historical plans have no confirmed source date. Only plans confirmed for this day are shown.
部分总结尚未完成安排识别，当前仅显示已确认的安排。|Plan recognition is incomplete for some summaries. Only confirmed plans are shown.
当天暂无可用于核对识别结果的已完成总结。|No completed summary is available to verify plan recognition for this day.
部分总结暂不可核验，尚不能确认当天安排已全部识别。|Some summaries cannot be verified yet. Complete plan recognition for this day is not confirmed.
部分安排的原总结暂不可核验，当前仅显示已确认的安排。|The original summaries for some plans cannot be verified yet. Only confirmed plans are shown.
当天录音安排的识别完整性尚未确认，当前仅显示已确认的安排。|Complete plan recognition for this day is not confirmed. Only confirmed plans are shown.
识别安排|Detected plans
查看当天录音识别的安排|View plans detected from this day's recordings
当天录音识别的安排|Plans from this day's recordings
由当天录音总结识别，与安排板块保持同步。|Detected from this day's recording summary and kept in sync with Plans.
{count} 项|{count} plans
共 {count} 项|{count} plans in total
已识别 {count} 项|{count} plans detected so far
识别安排加载失败，请刷新重试。|Couldn't load detected plans. Refresh to retry.
当天录音与安排的关联暂不可用，已有安排仍可在安排板块查看。|Recording-to-plan links are temporarily unavailable. Existing plans are still available in Plans.
录音安排仍在整理，当前数量可能不完整。|Recording plans are still being processed. The count may be incomplete.
当天录音尚未识别出安排|No plans detected from this day's recordings yet
前往安排|Go to Plans
来自录音 · 来源暂不可定位|From a recording · source location unavailable
查看来源录音总结|View the source recording summary
来源：{date}录音|Source: recording on {date}
来源总结版本暂不可用，当前显示该日可用内容。|The source summary version is unavailable. Showing available content for that day.
默认日期：{date}|Default date: {date}
未写日期时使用此日期，内容中的明确日期优先。|Used when no date is specified. Explicit dates in your text take priority.
当前服务暂不支持日历默认日期，尚未提交安排；输入已保留。|Calendar default dates are not supported by the service yet. No plan was submitted; your input is saved.
安排已保存，正在识别内容和日期…|Plan saved. Interpreting its content and date…
统计尚未启用|Statistics not enabled
录音转写统计尚未启用|Recording transcription statistics are not enabled yet
来源明细|Source breakdown
收起来源明细|Hide source breakdown
录音转写已用比例|Recording transcription quota used
录音总时长|Total recording duration
录音来源用量明细|Recording usage by source
人声时长|Speech duration
实扣额度|Quota deducted
减免|Waived
开始录音|Start recording
正在准备录音…|Preparing recording…
正在保存录音…|Saving recording…
正在上传录音…|Uploading recording…
文件上传|File uploads
还有 {v0} 段录音待结算，当前用量仅含已结算部分|{v0} recording segments await settlement. Usage includes settled segments only.
录音按人声时长计量，录音静音时长不计量|Recordings are measured by speech duration; silence is not counted.
个人世界|Personal world
说话人排序|Sort speakers
经常出现|Most frequent
最近出现|Most recent
正在补齐说话人列表，排序仍在更新…|Loading the remaining speakers. Order is still updating…
列表尚未完整，当前仅对已加载的说话人排序和搜索。|The list is incomplete. Sorting and search cover loaded speakers only.
显示更多说话人|Show more speakers
语音通话邀请|Voice call invitation
视频通话邀请|Video call invitation
公开快记|Public note
AI 对话|AI conversation
群聊 / 主题邀请|Group / topic invitation
声纹录入邀请|Voiceprint invitation
自动贴图邀请|Auto-sticker invitation
市集扩展|Marketplace extension
点击查看分享内容|Open shared content
分享内容暂不可用|Shared content is unavailable
分享已失效|Share link has expired
分享内容审核中|Shared content is under review
请打开链接确认访问权限|Open the link to check access
预览暂时无法加载，可点击查看|Preview unavailable. Open to view.
正在读取分享预览…|Loading share preview…
另外 {count} 个链接|{count} more links
{count} 条记录|{count} records
今天已识别|Identified today
当天已识别|Identified on this day
今天到期|Due today
当天到期|Due on this day
当天安排|Arrangements for this day
当天暂无安排|No arrangements for this day
未来安排|Upcoming arrangements
刷新当天安排|Refresh arrangements for this day
安排时间|Arrangement time
安排内容|Arrangement details
日期|Date
时间|Time
创建安排|Create arrangement
请选择有效的安排时间|Choose a valid arrangement time
安排内容最多500字|Arrangement details can contain up to 500 characters
输入想做的事…|Enter what you want to do…
正在加载当天安排…|Loading arrangements for this day…
当天正在更新…|Updating…
更新失败，已保留当前内容|Update failed. Current content has been kept.
暂无安排|No arrangements
到期时间|Due time
添加安排|Add arrangement
输入安排内容|Arrangement content
输入安排内容…|Enter arrangement content…
待创建的安排内容|Draft arrangement content
输入想做的事，完成后先保存，再由AI识别安排。|Describe what you want to do. Finish saves it first, then AI recognizes the arrangements.
移除此条内容|Remove this entry
最多输入10条，每条500字，总计2000字|Up to 10 entries, 500 characters each and 2,000 in total
正在创建…|Creating…
未能确认创建结果，输入已保留；重试不会重复创建。|Could not confirm creation. Your input is retained; retrying will not duplicate it.
AI识别中…|AI recognition in progress…
今天创建|Created today
当天创建|Created on this day
更新识别结果|Update recognition result
安排已保存，未完成AI识别|Saved; AI recognition did not complete
安排已保存，未完成AI识别，可在安排模块查看原始内容。|Saved, but AI recognition did not complete. View the original content in Plans.
安排已保存，AI识别尚未结束，可稍后更新结果。|Saved. AI recognition is still running; you can update the result later.
安排已保存，暂未获取识别结果，请稍后重试。|Saved. Recognition results are unavailable; try again later.
安排已不可访问，请刷新确认。|Arrangement is unavailable. Refresh to check.
待确认的内容|Content
展开|Expand
创建原文|Original source
创建原文加载失败|Unable to load original source
创建原文暂不可查看|Original source is currently unavailable
暂无创建原文|No original source
内容加载失败|Unable to load content
暂无关联内容|No related content
按空格开始排序，方向键移动，空格放置，Escape 取消。按 Enter 展开原文。|Press Space to pick up, arrow keys to move, Space to drop, or Escape to cancel. Press Enter to expand the source.
已开始拖动安排|Arrangement picked up
已更新安排插入位置|Arrangement insertion position updated
当前位置不可放置|Cannot drop at this position
拖动结束|Drag ended
已取消拖动|Drag cancelled
当前服务暂不支持手动排序|Manual sorting is unavailable for this service
正在推进的事项|Work in progress
每一步都算数|Every step counts
已识别 · 待确认|Identified · Awaiting confirmation
已识别|Identified
跟进中|Following
返回日历|Back to calendar
通知时间|Notification time
未设置通知时间|No notification time set
通知|Notifications
通知类型|Notification types
通知消息|Notification messages
新的通知会显示在这里|New notifications will appear here
展开全文|Show full message
查看互动|View interaction
安排暂时无法加载|This arrangement is temporarily unavailable
新消息|New messages
全部已读|Mark all as read
暂时没有通知|No notifications yet
切换其他类型查看通知|Switch to another type to view notifications
安排、互动和表态会集中显示在这里|Arrangements, interactions, and reactions appear here
安排、互动和表态通知|Arrangement, interaction, and reaction notifications
安排提醒|Arrangement reminder
表态|Reactions
收到表态|Received a reaction
收到{name}的表态|Received a reaction from {name}
会话暂不可用|Conversation temporarily unavailable
私聊|Direct chat
群聊|Group chat
新通知|New notification
点击查看原消息|Click to view the original message
世界互动暂时无法加载|World interactions are temporarily unavailable
部分世界互动暂时无法加载|Some world interactions are temporarily unavailable
查看世界互动|View world interactions
AI 来信|AI letters
AI 来信暂时无法加载|AI letters are temporarily unavailable
查看 AI 来信|View AI letters
正在加载通知…|Loading notifications…
通知暂时无法加载|Notifications are temporarily unavailable
安排加载失败|Unable to load arrangements
暂无安排，可将其他区块的安排拖到这里|No arrangements. Drag one here from another column.
安排未能完成移动，已重新读取实际状态；请确认后重试。|The move could not be completed. Review the refreshed status and try again.
部分安排暂未同步，请重试加载后再操作。|Some arrangements could not be refreshed. Retry loading before continuing.
录音记录|Recording history
最近录音记录|Recent recordings
各设备同步的录音记录，按开始时间倒序|Synced recordings from your devices, newest start time first
录音设备|Recording device
录音模式|Recording mode
累计时长|Recorded duration
服务端确认停止|Stop confirmed by server
关闭录音记录|Close recording history
当前账号已上传的录音，按开始时间倒序|Uploaded recordings for this account, newest start time first
设备录音|Device recording
文件录音|Audio file
正在加载录音记录…|Loading recordings…
录音记录加载失败|Could not load recordings
暂无录音记录|No recordings yet
绑定手机号后即可使用社交功能|Link a phone number to use social features.
去绑定|Link phone number
用量与额度|Usage & limits
详情 ›|Details ›
月度赠送 Token|Monthly included tokens
已用|Used
/ 剩余|/ Remaining
查看会员 Token 权益 ›|View included tokens ›
月度额度与充值余额分开计量，不合并折算|Monthly tokens and prepaid credit are tracked separately.
AI 充值余额|AI credit balance
充值 ›|Add credit ›
可用|Available
任务预占|Reserved for tasks
，结算后释放未用部分|; unused credit is released after settlement
用于按余额计费的 AI 功能，不代表月度 Token 用尽后自动接续|For credit-billed AI features. Not an automatic fallback when monthly tokens run out.
云端存储|Cloud storage
/ 共|/ Total
查看存储权益 ›|View storage benefits ›
语音转文字|Speech to text
查看语音转文字权益 ›|View speech-to-text benefits ›
语音输入与快记语音的月度权益，不含下方录音文件转写|Monthly allowance for voice input and voice notes; excludes recording-file transcription below.
录音转写|Recording transcription
暂未做限制|No limit currently
用量统计待接入|Usage reporting coming soon
指录音板块的文件转写，不含 AI 总结|Recording-file transcription; excludes AI summaries
登录后查看用量与额度|Sign in to view usage and limits
查看会员权益 ›|View membership benefits ›
思考过程|Reasoning
Agent · 内容由 AI 生成，仅供参考|Agent · AI-generated content; verify important information
模型选择|Models
上一次发送结果尚未确认，请先用原请求标识完成对账。|The previous request is unconfirmed. Check its status before retrying.
重试确认|Check again
放弃本次发送|Discard pending send
正在加载更早内容…|Loading earlier content…
暂无对话记录|No conversations yet
思考内容|Reasoning
选择模型|Choose a model
仅影响之后发起的新任务，进行中的任务会继续使用原模型|Applies to new tasks only. Running tasks keep their current model.
推荐|Recommended
关闭|Close
清除上下文|Clear context
将创建新的 Agent 会话，已有聊天记录不会删除。|Starts a new Agent session. Existing chat history will be kept.
取消|Cancel
确认|Confirm
添加长文|Add an article
＋新建长文|＋ New article
预览|Preview
正在加载…|Loading…
重试|Retry
加载更多|Load more
只添加到输入框，不会立即发送|Adds to your draft without sending
欢迎加入|Welcome
群里有 Arkme 的内测用户、作者（群主）和团队伙伴。|Meet Arkme testers, its creator, and the team in this group.
来唠唠嗑、反馈 Bug、问问题、提建议，都可以～你的想法，或许会成为 Arkme 的下一次改变。|Chat, report bugs, ask questions, or share ideas. Your feedback could shape Arkme's next update.
刚开始用 Arkme？可以先逛逛：|New to Arkme? Start here:
先去试试，用着有疑问或新想法，随时回来聊。|Give it a try, and come back with any questions or ideas.
预占余额|Reserved credit
当前运行的任务预先占用的余额，任务完成后将返还剩余余额。|Credit reserved for running tasks. Unused credit is released when tasks finish.
充值|Add credit
余额充值|Add credit
APP 与 Arkme 3.0 共用积分，充值到账后即可使用|AI points are shared between the app and Arkme 3.0, and available once credited.
当前余额|Current balance
刷新|Refresh
充值套餐|Credit packages
正在加载充值套餐…|Loading credit packages…
暂无可购买套餐|No packages available
支付方式|Payment method
订单号：|Order:
暂时无法查询订单状态|Unable to check order status
下次重试约|Next retry in about
秒后|seconds
支付宝收银台已在浏览器中打开|Alipay checkout opened in your browser
完成支付后返回 Arkme，页面会自动确认结果。|Return to Arkme after paying. Payment will be confirmed automatically.
使用微信扫码支付|Scan with WeChat to pay
支付操作暂不可用|Payment is temporarily unavailable
支付金额|Amount
· 剩余|· Remaining
支付已确认，无需重复支付|Payment confirmed. Do not pay again.
余额到账中，到账后会自动刷新当前余额。|Your credit is being added. The balance will refresh automatically.
已到账|Credit added
已到账，正在刷新当前余额|Credit added. Refreshing balance…
当前余额已刷新：|Balance refreshed:
余额暂未刷新：|Balance not yet refreshed:
支付凭据已过期，请重新生成。|Payment details expired. Generate new ones.
订单已关闭。|Order closed.
订单支付失败。|Payment failed.
重新生成|Generate again
刷新余额|Refresh balance
重新打开支付页面|Reopen checkout
立即重试|Retry now
正在加载 Bot 对话…|Loading Bot conversation…
创建 Bot|Create Bot
接入方式|Connection method
简介（可选）|Description (optional)
消息免打扰|Mute notifications
删除 Bot|Delete Bot
名称|Name
更换头像|Change avatar
启用关键词校验|Require keyword validation
关键词|Keywords
启用签名 Token 校验|Require signature token validation
启用 IP 白名单|Enable IP allowlist
IP 白名单（每行一个）|IP allowlist (one per line)
Webhook 地址|Webhook URL
凭据预览|Credential preview
显示完整凭据|Show full credentials
群聊中允许 @ 此 Bot|Allow mentioning this Bot in groups
尚未加入群聊|No groups joined
回到今日|Today
重试互动|Retry interactions
暂无聊天记录|No messages yet
更早月份|Earlier months
你|You
正在更新…|Updating…
这一天还没有快记|No notes for this day
加载中…|Loading…
视频记录|Video recording
切换视角|Switch view
示例画面|Demo video
视频记录暂不可用|Video recording unavailable
AI 摘要|AI summary
通话转写|Call transcript
段对话|segments
0 段对话|0 segments
▦ 画面排版|▦ Layout
我|Me
与|with
通话|Calls
选择通话方式|Choose call type
语音通话|Voice call
视频通话|Video call
联系人与通话入口|Contacts & calls
先找到联系人，再发起语音或视频通话；也可以邀请对方主动联系你。|Find a contact to start a voice or video call, or invite someone to call you.
让对方扫描二维码或打开主页链接，在 Arkme 中认识并联系你。|Share your QR code or profile link so others can find you on Arkme.
即我号：|Arkme ID:
复制主页链接|Copy profile link
分享|Share
返回|Back
邀请他人向我发起通话|Invite someone to call me
选择通话类型，生成可分享的邀请链接。|Choose a call type to create a shareable invitation link.
复制链接|Copy link
分享邀请|Share invitation
添加联系人|Add contact
扫一扫二维码添加好友|Scan a QR code to add a contact
已在联系人中 · 点击选择通话方式|Already a contact · Click to choose call type
没有在当前联系人中找到“|No contact found for “
正在读取当前账号资料…|Loading your profile…
暂时无法读取当前账号资料|Unable to load your profile
当前为通话演示版，正式接入账号资料后会打开完整主页。|This is a call demo. Your full profile will be available when account access is connected.
第一版演示|Demo
找联系人，发起语音或视频通话；通话结束后可回放、看摘要和逐句转写。|Start a voice or video call, then review recordings, summaries, and transcripts.
联系人|Contacts
选择联系人即可通话|Choose a contact to call
添加|Add
没有找到相关通话|No matching calls
选择一条通话记录|Select a call
从左侧选择联系人，查看通话详情、回放和转写。|Select a contact on the left to view call details, recordings, and transcripts.
通话详情|Call details
的|'s
这次|This
没有接通|Not connected
接通并完成录制后，可以在这里回放、查看摘要和转写。|Recordings, summaries, and transcripts appear here after a recorded call.
12 秒交互演示 · 完整通话|12-second demo · Full call
· 正式版播放原录音|· Original recording available in the full version
· 由通话语音自动转写|· Automatically transcribed from the call
已挂断通话|Call ended
生成邀请链接，分享给对方后，对方可向你发起通话。|Create and share an invitation link so someone can call you.
通话类型|Call type
有效期|Validity
失效时间|Expires at
可关闭此弹窗。保持桌面端登录并运行，即可接听对方来电。|You can close this dialog. Keep Arkme running and signed in to receive calls.
预览暂不可用|Preview unavailable
AI 摘要：|AI summary:
摘要生成中…|Generating summary…
摘要生成失败，查看详情|Summary failed. View details.
预览加载失败，查看详情|Preview failed. View details.
示例|Demo
让每一次重要的声音与相见，都能被好好记住。|Remember every meaningful conversation.
发起通话|Start a call
最近联系人|Recent contacts
最近通话|Recent calls
正在读取通话记录...|Loading calls…
加载更多…|Load more…
没有更多了|No more results
从一次问候开始|Start with a hello
找一位想联系的人，聊过的声音和画面会留在这里。|Call someone. Your conversations and recordings will appear here.
正在准备通话…|Preparing call…
分享链接，让对方联系我|Share a link to receive a call
没有可呼叫联系人|No contacts available to call
仅使用麦克风|Microphone only
使用摄像头和麦克风|Camera and microphone
还没有找到这个联系人对应的私聊会话，暂时不能从通话页直接呼叫。请先从对话里打开该联系人，或搜索已有私聊联系人。|No direct chat was found for this contact. Open their conversation or search for an existing contact first.
跳过引导|Skip tour
上一步|Previous
视频加载失败，请重试|Video failed to load. Please retry.
禁止再次加入此群|Prevent rejoining this group
开启后，后续邀请、添加或入群审批都会被拒绝，可在群聊设置中解除。|Future invitations and join requests will be blocked. You can lift this restriction in group settings.
主题内昵称：|Name in this topic:
正在加载快记…|Loading notes…
暂无快记|No notes yet
加载快记失败|Failed to load notes
预览中|Previewing
加载更早消息|Load earlier messages
正在加载消息…|Loading messages…
暂无消息|No messages
识别二维码图片添加好友|Add a contact from a QR image
正在处理…|Processing…
这是你自己，不能添加为联系人|You cannot add yourself as a contact
该账号当前无法添加|This account cannot be added right now
二维码加载中…|Loading QR code…
将好友的个人二维码置于框内|Place your contact's QR code in the frame
粘贴或拖入二维码截图|Paste or drop a QR code screenshot
支持 ⌘V / Ctrl+V，也可以直接选择电脑中的图片|Press ⌘V / Ctrl+V, or choose an image from your computer
选择二维码图片|Choose QR code image
条新消息|new messages
未读消息|Unread messages
向下浏览未读消息|Jump down to unread messages
暂时无法定位未读消息，请重试|Could not find the first unread message. Try again.
暂时无法回到底部，请重试|Unable to jump to the latest message. Please retry.
已移除，可在团队中重新打开|Removed. Reopen it from Teams.
已移除对话，可在联系人中找回|Conversation removed. Find it again in Contacts.
搜索结果暂不完整，请缩小范围或调整关键词|Results may be incomplete. Narrow your search or change the keywords.
查看媒体消息|View media message
查看文件消息|View file message
暂无搜索结果|No results
加载详情…|Loading details…
该附件已不存在或暂不可访问，请返回结果重新选择|This attachment is unavailable. Go back and choose another result.
返回结果|Back to results
定位到消息|Go to message
DSH 内测|DSH beta
还没加入 DSH 内测群？|Not in the DSH beta group yet?
和内测用户一起聊聊|Chat with fellow beta testers
DSH 内测群|DSH beta group
加入群聊|Join group
登录后查看数据管理|Sign in to manage your data
‹ 数据管理|‹ Data management
管理、迁入和保留属于你的记录。|Manage, import, and preserve your records.
开放平台|Open platform
让其他 AI 使用你的即我数据|Connect other AI assistants to your Arkme data
将记录、录音转写、对话和安排接入其他 AI 助手或自己的应用。|Use your notes, recording transcripts, conversations, and arrangements with other AI assistants or your own apps.
前往开放平台|Open platform
复制 Agent 接入指南|Copy Agent setup guide
复制失败，请打开指南后复制链接。|Could not copy. Open the guide to copy its link.
查看接入指南|View setup guide
最近删除|Recently deleted
导入数据|Import data
导出数据|Export data
在网页中导入|Import on the web
与 Flutter 桌面端使用同一个导入页面。请在网页中登录同一账号，再选择要导入的文件。|Uses the same import page as the Flutter desktop app. Sign in with the same account and choose your files.
打开导入网页 ↗|Open import page ↗
不会自动上传文件，也不会通过链接传递你的登录凭证。|Files are not uploaded automatically. The link does not contain your credentials.
。浏览不会自动清除数据。|. Browsing does not delete any data.
恢复|Restore
恢复“|Restore “
导出全部非隐私锁定快记，包含 Markdown 正文、图片和语音附件。|Export all unlocked notes, including Markdown, images and voice attachments.
记录顺序|Record order
从新到旧|Newest first
从旧到新|Oldest first
仅查看不会消耗次数，确认导出后将使用导出额度。关闭此页面会取消正在进行的导出。|Viewing does not use your allowance. Confirming an export does. Closing this page cancels an ongoing export.
正在生成备份，已读取 {v0} 条|Preparing backup · {v0} records read
取消导出|Cancel export
导出 ZIP 备份|Export ZIP backup
下载 ZIP 备份|Download ZIP backup
备份已生成，共 {v0} 条。|Backup ready · {v0} records.
下载链接有效期为 1 小时，请及时保存。|The download expires in one hour. Save it now.
备份可正常下载，但导出次数确认暂未完成，请勿重复创建备份。|The backup is available, but quota confirmation is pending. Do not create another backup.
确认导出完整备份？|Export a complete backup?
将导出全部非隐私锁定快记及其附件，并使用导出额度。|Export all unlocked notes and their attachments using your export allowance.
确认导出|Confirm export
导出已取消，未完成的备份已清理。|Export cancelled. The incomplete backup is being removed.
当前暂不满足导出条件，请稍后重试。|Export is currently unavailable. Try again later.
将快记与附件保存到本地，随时查看。|Keep a local copy of your notes and attachments.
刷新导出信息|Refresh export information
备份内容|Backup contents
条快记|Notes
段语音|Voice recordings
导出范围|Export scope
全部快记|All notes
不含隐私锁定内容|Excludes privacy-locked content
备份格式|Backup format
附件|Attachments
正在生成备份|Preparing your backup
已读取 {v0} 条|{v0} records read
导出进度|Export progress
请保持此页面打开|Keep this page open
备份已就绪|Your backup is ready
共 {v0} 条快记|{v0} notes
下载链接 1 小时内有效|Download available for one hour
导出备份|Export backup
确认导出后将使用导出额度|Confirming an export uses your allowance
完整备份|Full backup
条快记 ·|notes ·
个语音 ·|audio clips ·
张图片|images
最近导出：|Last export:
当前插件尚未接入完整文件打包下载。请先在即我手机端或 Flutter 桌面端的「数据管理 → 导出」完成备份。|Full archive download is not yet available here. Use Data management → Export in the mobile or Flutter desktop app.
这里只查询导出条件，不会创建导出任务或消耗导出次数。|This only checks export availability. It does not start an export or use your export allowance.
AI 小结|AI recap
仅基于已加载内容|Based only on loaded content
取消生成|Cancel generation
内容或范围已变化，可手动更新小结。|Content or filters have changed. You can update the recap.
将向账号的云端 AI 发送当前筛选下|The account's cloud AI will receive
段活动预览摘录（最多 24 段 / 6000 字符），可能消耗额度。不额外读取历史，不发送位置字段、原始音视频，不创建 Arko 对话。|activity excerpts (up to 24 / 6,000 characters). This may use your allowance. No extra history, location fields, or original media are sent, and no Arko conversation is created.
查看本次发送的摘录|View excerpts to be sent
确认生成|Generate recap
暂不生成|Not now
正在整理摘录，不会执行其他任务…|Summarizing excerpts. No other tasks will be performed…
来源|Source
基于|Based on
段活动摘录，非完整全天回顾。AI 生成，可能有误，请核对来源。|activity excerpts, not a complete daily review. AI may make mistakes; check the sources.
已有录音回顾|Recording recaps
的录音来源回顾，不代表全天全部活动，也不对应某一小段录音。|recording recap; not a full-day review or a summary of a single clip.
部分录音回顾读取失败，可刷新当天活动重试。|Some recording recaps failed to load. Refresh this day to retry.
此处展示部分回顾，完整内容可在录音板块查看。|Only some recaps are shown. See Recordings for the full content.
我的一天|My day
活动片段|Activity timeline
原始明细|Original records
查看范围|Scope
部分来源已加载|Some sources loaded
当前来源已加载|Current sources loaded
{v0}尚未完整覆盖；有更多页面时可继续加载。|{v0} is not fully covered yet; load more pages when available.
部分数据尚未完整同步。|Some data has not finished syncing.
当前仅显示部分来源。|Only some sources are shown.
概览只统计当前筛选下已加载、可查看的内容，不是全天总量。|This overview counts accessible, loaded content matching your filters, not the full day's totals.
地点|Location
其他群动态|Other group activity
多维活动数据尚未接入，原有日历仍可使用。|Multi-source activity is unavailable. The original calendar remains available.
正在加载当天活动…|Loading this day's activity…
录音处理版本：{v0}|Recording processing version: {v0}
新录音和新导入使用此版本，历史录音保留原处理版本|New recordings and imports use this version. Historical recordings keep their original version.
音频文件列表|Audio files
当天暂无音频文件|No audio files for this day
暂未找到当天文件，列表尚未查全|No files found for this day yet. More files remain to be checked.
共 {v0} 个文件|{v0} files
共 {v0} 个|{v0} total
已选 {v0} 个|{v0} selected
选择音频文件|Choose audio files
{v0} 个文件处理中|{v0} files processing
{v0} 个文件待导入|{v0} files ready to import
导入处理说明|About import processing
关闭窗口后音频仍会在后台处理。|Audio will continue processing in the background after you close this window.
已找到 {v0} 个文件|{v0} files found so far
文件列表未能继续加载，请重试|Could not load more files. Please retry.
部分未完成文件暂未同步，请重试|Some unfinished files could not be synced. Please retry.
未完成文件加载失败，请重试|Could not load unfinished files. Please retry.
重试加载|Retry loading
仅筛选已确认地点的活动。列表自动补读最多 8 个可见活动的地点，其他活动可展开后手动查看；没有地点标签不代表当时没有位置。|Shows confirmed locations only. Locations load for up to 8 visible activities; expand others to check manually. No label does not mean no location was recorded.
正在加载原始记录…|Loading original records…
重试详情|Retry details
内容已不可访问，请刷新当天活动。|Content is no longer accessible. Refresh this day.
正在读取地点…|Loading location…
重试地点|Retry location
加载更多原始记录|Load more original records
前往原始来源|Open original source
查看活动及其预览不会更改会话已读状态。地点仅来自已加载记录的位置线索，不是全天完整轨迹。|Viewing activities does not mark chats as read. Locations come from loaded records, not a complete daily route.
这条记录没有可确认的设备采集位置，不代表当时没有外出。|No confirmed device location is available for this record. This does not mean you stayed indoors.
采集时间|Captured at
来源设备|Source device
坐标|Coordinates
定位精度|Accuracy
约|About
米|m
这是一次设备定位，不代表连续轨迹、停留时长或整段录音的地点。|A single device location, not a route, visit duration, or location for the entire recording.
录音覆盖范围暂不可用，不代表当天没有录音。|Recording coverage is unavailable. This does not mean there were no recordings.
当天开始|Start of day
当天结束|End of day
已有录音|Recorded
已识别人声|Speech detected
录音覆盖数据不完整，未覆盖区间不能断言为无录音。|Coverage data is incomplete. Uncovered periods may still contain recordings.
已有录音，暂无已识别人声信息；不代表静音。|Audio was recorded, but speech-detection data is unavailable. This does not mean silence.
最近表情保存未确认|Recent emoji save is unconfirmed
重试保存|Retry saving
正在加载最近表情…|Loading recent emoji…
最近表情加载失败|Failed to load recent emoji
最近使用|Recent
默认表情|Default emoji
创作者：牛mo王|Creator: 牛mo王
加载失败|Failed to load
上传中|Uploading
点击重试|Click to retry
处理中|Processing
不可用|Unavailable
暂无收藏表情，点击 + 添加|No saved emoji. Click + to add some.
裁剪扩展头像|Crop extension icon
拖动图片调整位置，使用滑块缩放；最终会生成正方形头像并自动压缩。|Drag to position the image and use the slider to zoom. The square icon will be compressed automatically.
缩放|Zoom
扩展头像|Extension icon
编辑扩展|Edit extension
说明|Description
可见范围|Visibility
请选择可见范围|Choose visibility
仅自己|Only me
公开|Public
该历史可见范围已隐藏，请选择仅自己或公开后保存。|This legacy visibility is no longer supported. Choose Only me or Public before saving.
待上传|Pending upload
扩展预览图|Extension screenshots
发布后可上传预览图|Upload screenshots after publishing
选择图片|Choose images
最多 20 张，第一张作为封面|Up to 20 images. The first is the cover.
封面|Cover
这张预览图暂时无法加载|This preview could not be loaded
版本|Version
更新说明|Release notes
GitHub 仓库（可选）|GitHub repository (optional)
打开扩展管理|Manage extensions
知道了|Got it
评论回复|Replies
原评论|Original comment
全部回复|All replies
还没有回复。|No replies yet.
回复原文 ·|Reply to ·
回复|Reply
用户评价|Reviews
条评论|comments
正在加载评论…|Loading comments…
分享扩展|Share extension
网页链接|Web link
复制|Copy
搜索关联快记中的文件|Search files in related notes
查看来源|View source
文件大小：|File size:
正在加载文件...|Loading file…
打开|Open
另存为|Save as
打开文件夹|Open folder
正在打开…|Opening…
正在保存...|Saving…
重试预览|Retry preview
群成员|Group members
正在读取群成员…|Loading group members…
筛选当前页成员|Filter members on this page
回到第一页|Back to first page
下一页成员|Next page of members
当前 Provider 不支持团队提及候选，请升级|This provider does not support Team mention candidates. Please update.
，点击重试|. Click to retry.
暂无群成员|No group members
已添加|Added
人|people
正在加载群成员|Loading group members
未选择对象|Nothing selected
我的会话|My conversations
正在读取可添加对象…|Loading available contacts…
正在搜索群成员…|Searching group members…
没有找到相关对象|No matches found
暂无陌生人|No other contacts
暂无群聊|No groups
当前没有可添加到本群的 Bot|No Bots available to add to this group
邀请协作者|Invite members
发起人：|Created by:
邀请链接生成失败，请重试|Failed to create invitation. Please retry.
邀请链接已复制|Invitation link copied
扫码加入，或转发邀请链接|Scan to join, or share the invitation link
正在读取 AI 润色设置…|Loading AI polish settings…
不润色|No polishing
新建规则|New rule
服务端未授予当前账号该群的 AI 润色设置权限|You do not have permission to manage this group's AI polish settings
正在整理规则…|Preparing rule…
AI 表达润色|AI writing polish
禁止加入名单|Blocked members
名单中的用户无法通过邀请、添加或入群审批再次加入此群。|Listed users cannot rejoin via invitations or join requests.
正在读取限制名单…|Loading blocked members…
暂无被限制的用户|No blocked members
已禁止再次加入|Rejoining blocked
解除限制|Unblock
重命名|Rename
保存|Save
正在读取昵称…|Loading nickname…
正在加载链接…|Loading links…
加载更多链接|Load more links
字|characters
✎ 编辑|✎ Edit
正在加载长文…|Loading articles…
Markdown 长文暂不可编辑，草稿已保留。|This Markdown article cannot be edited right now. Your draft is saved.
加载更多长文|Load more articles
：不可用]|: unavailable]
稍后|Later
运行能力|Capabilities
进入 TA 的世界|Visit their world
TA 的全部插件|All extensions by this creator
已自动停用|Automatically disabled
更新|Updates
V3 原生|V3 native
详情|Details
市集|Marketplace
正在加载更多…|Loading more…
加载更多失败|Failed to load more
暂无插件|No extensions
该作者暂未发布公开插件|This creator has no public extensions yet
重新加载|Reload
查看|View
媒体暂不可访问，点击重试|Media is temporarily unavailable. Click to retry
该扩展的制品上传或发布尚未完成，目前没有可安装版本。|This extension has not finished uploading or publishing. No installable version is available.
关于|About
已安装版本|Installed version
市场最新版本|Latest marketplace version
创建时间|Created
卸载只删除当前设备中的扩展制品和 Profile 依赖；如果只是暂时不使用，请关闭上方开关。|Uninstall removes local extension files and profile dependencies. To disable temporarily, use the switch above.
确认卸载|Confirm uninstall
卸载本地扩展|Uninstall local extension
删除会将这个扩展从市集中移除，但不会自动卸载当前设备中的本地副本。|Deletion removes this extension from the marketplace, but does not uninstall the local copy.
确认删除|Confirm deletion
删除市集扩展|Delete marketplace extension
即我会员|Arkme membership
让记录、整理与协作更从容|More room to capture, organize, and collaborate
核心权益|Key benefits
查看完整权益对比 ↗|Compare all benefits ↗
与手机端共用权益说明|Benefits shared with the mobile app
无需重复开通，当前会员权益可在同一账号下使用。|Your membership works across devices on the same account. No second subscription needed.
套餐暂时无法读取。|Plans are temporarily unavailable.
正在读取在售套餐…|Loading available plans…
暂无在售|Not available
套餐|plan
开通|Subscribe
价格来自当前在售套餐。|Prices reflect currently available plans.
桌面端支付开发中，敬请期待。本次不会创建订单或扣款。|Desktop payments are coming soon. No order will be created and you will not be charged.
AI智能体|AI agent
转发给|Forward to
复制文本|Copy text
退出多选|Exit selection
加载中...|Loading…
暂无更多人员信息|No more people
举报和反馈|Report & feedback
你的反馈可以帮助我们持续优化，Arkme 会及时处理。|Your feedback helps us improve. The Arkme team will review it.
举报补充说明|Additional details
快记详情未加载成功：|Failed to load note details:
字数|Characters
记录时长|Duration
查阅/回顾|Views / reviews
次|times
正在补全记忆快照…|Loading memory snapshot…
去开启›|Enable ›
未开启背景音|Background sound off
未录制背景音|No background sound recorded
未授权麦克风|Microphone not authorized
去授权›|Authorize ›
麦克风权限已拒绝|Microphone permission denied
去设置›|Settings ›
当前环境不支持麦克风录音|Microphone recording unsupported
背景音麦克风已授权，后续输入时自动记录|Background sound microphone authorized; future notes will record automatically
‹ 返回模型列表|‹ Back to models
思考强度|Reasoning effort
正在加载模型…|Loading models…
去充值|Add credit
暂无可用模型|No models available
暂无可 @ 的对象|No one available to mention
共|Total
条延展|extensions
已编辑|Edited
内容较多，当前展示部分转发记录|Only some forwarded records are shown
部分媒体暂时无法加载，请刷新对话后重试|Some media could not be loaded. Refresh the conversation and retry.
内容较多，当前展示部分转发内容|Only some forwarded content is shown
原快记暂不可查看|Original note unavailable
使用反馈与建议|Feedback & suggestions
如有使用问题、功能疑问或改进建议，请在下方留言。反馈异常时，可附上操作步骤及截图。|Leave questions or suggestions below. For issues, include the steps and screenshots if possible.
返回联系人目录|Back to contacts
数字为个人记录数，圆点为录音索引。录音归属与覆盖范围以当天结果为准。|Numbers count personal records; dots indicate recordings. See each day for ownership and coverage.
录音月历暂不可用，仍可点选日期查看。|Recording calendar unavailable. You can still select a date.
刷新月历|Refresh calendar
原版日历|Original calendar
查看完整快记|View full note
发现插件新版本|Extension update available
当前 v|Current v
→ 最新 v|→ Latest v
查看完整更新说明|View full release notes
我的世界|My world
数据管理|Data management
设置|Settings
创建群聊|Create group
群聊名称|Group name
最新|Latest
部分历史附件暂不可用|Some earlier attachments are unavailable
此版本保存时附件尚未上传完成|The attachment had not finished uploading when this version was saved
此版本保存时附件上传失败|The attachment upload had failed when this version was saved
附件暂不可用|Attachment unavailable
正在加载编辑记录…|Loading edit history…
暂无编辑记录|No edit history
手动编辑|Manual edit
AI 润色|AI polish
正文|Body
新增|Added
原始消息|Original message
AI 改写|AI rewrite
其他变更|Other change
改动较多，按整段对比|Extensive changes; comparing whole blocks
未改动内容已折叠|Unchanged content collapsed
标题有修改|Title changed
正文修改 {v0} 处|{v0} text changes
文字格式已调整|Text format changed
新增 {v0} 个附件|{v0} attachments added
移除 {v0} 个附件|{v0} attachments removed
附件名称已修改|Attachment name changed
附件顺序已调整|Attachment order changed
文字、标题和可比较附件未变化|No changes to text, title or comparable attachments
版本先后顺序不明确，暂不对比|Version order is uncertain; comparison unavailable
上一版本加载后显示差异|Differences will appear after the preceding version loads
缺少上一版本，无法完整对比|Previous version missing; full comparison unavailable
对比基准：{v0}|Compared with: {v0}
差异保留 Markdown 格式标记|Differences include Markdown formatting syntax
新增附件|Added attachment
移除附件|Removed attachment
未命名附件|Unnamed attachment
附件改名|Renamed attachment
部分历史附件信息不完整，附件变化暂无法完整对比|Historical attachment data is incomplete; full attachment comparison unavailable
收起上下文|Collapse context
展开上下文|Expand context
收起全文|Collapse full version
查看此版全文|View full version
重新加载历史附件|Reload earlier attachments
刷新并重新选择|Refresh and select again
音频文字正在导入&转写中|Importing and transcribing audio
暂无数据|No data
历史版本：|Version history:
模型：|Model:
待办：|To-do:
场景 ·|Scene ·
心情 ·|Mood ·
示例体验 · 我的一天|Demo · My day
声纹管理|Voiceprints
正在读取录音…|Loading recordings…
录音加载中…|Loading recording…
已选择|Selected
相关快记加载失败|Failed to load related notes
相关快记|Related notes
条|items
正在加载相关快记…|Loading related notes…
暂无相关快记|No related notes
正在加载快记详情…|Loading note details…
图片预览失败|Image preview failed
截图|Screenshot
屏幕共享已停止。拖动框选需要的区域，或使用整张图片。|Screen sharing has stopped. Drag to select an area, or use the full image.
使用整张|Use full image
上传|Upload
查看链接消息|View link message
暂无相关内容|No matching content
快记暂不可用：|Notes unavailable:
内容查找暂不可用：|Content search unavailable:
重试内容查找|Retry content search
会话名称查找未完成：|Conversation name search incomplete:
重试名称查找|Retry name search
正在查找会话名称…|Searching conversation names…
昵称：|Nickname:
DSH 任务暂不可用：|DSH tasks unavailable:
记录详情|Record details
打开会话|Open conversation
当前仅显示本页匹配记录。|Only matching records on this page are shown.
选择一个主题查看关联快记|Select a topic to view related notes
该会话查询失败：|Conversation search failed:
已匹配会话名称，没有匹配的消息内容。可打开会话继续查看。|Conversation name matched, but no messages matched. Open the conversation to explore.
录音·转写暂不可用：|Recordings and transcripts unavailable:
搜索中…|Searching…
一句话，找到所有内容|Find anything with a few words
搜索历史|Search history
快速查找|Quick find
按内容类型浏览|Browse by content type
搜索快记|Search notes
文字背景音|Text background audio
扫码查看我的主页|Scan to view my profile
即我号|Arkme ID
需字母开头 · 最少|Start with a letter · At least
位 · 暂仅可设置一次|characters · Can only be set once
确认创建|Confirm creation
当前绑定的手机号码为|Current phone number:
手机号|Phone number
验证码|Verification code
通过分享链接查看 · 只读|Shared link · Read only
个评分|ratings
扩展说明|Extension description
查看 GitHub 仓库|View GitHub repository
分享链接仅用于查看，不授予安装、评论、执行或管理权限。|This link grants viewing access only, not installation, commenting, execution, or management permissions.
退出了群聊|left the group
正在加载链接内容...|Loading link content…
此链接生成时间：|Link created:
正在给|Messaging
发消息|now
AI润色已开启|AI polish enabled
正在加载发给自己的内容…|Loading saved notes…
恢复编辑|Resume editing
核对中…|Checking…
取回编辑|Restore to input
输入框已有新内容，取回编辑将替换当前草稿，是否继续？|The input box already has new content. Restoring this draft will replace it. Continue?
原团队发言身份已失效，请重新选择后再编辑|The original team identity is no longer available. Choose an identity before editing.
原个人发言身份已失效，请核对后再试|The original personal identity is no longer available. Check and try again.
正在核验发言身份，请稍后重试取回编辑|Verifying speaking identity. Try restoring again in a moment.
团队发言身份暂不可用，请核验后重试取回编辑|Team speaking identity is currently unavailable. Verify and try restoring again.
核对结果|Check result
核对发送结果|Check send result
清除|Clear
去看看|View
重新编辑:|Editing:
· 点击发送重试|· Click Send to retry
部分附件不可用，请移除后重新添加|Some attachments are unavailable. Remove and add them again.
使用|Use
标签加载失败，|Failed to load tags.
Enter发送|Enter to send
/ Shift+Enter换行|/ Shift+Enter for a new line
Enter发送 / Shift+Enter换行|Enter to send / Shift+Enter for a new line
指定主题|Choose topic
删除|Delete
发给自己|Saved notes
默认分类|Default category
发送给：|Send to:
指定主题 · 已选|Topic · Selected
当前：|Current:
全部|All
移入|Move into
当前主题|Current topic
加载子主题|Load subtopics
拖到这里，变为一级主题|Drop here to make a top-level topic
移出主题|Move out of topic
新主题|New topic
有最新内容的主题靠前|Topics with recent activity first
最多|Most
最多内容的主题靠前|Topics with the most content first
自定义|Custom
可按住主题拖动排序|Drag topics to reorder
将在「|Create under “
」下创建|”
主题名称|Topic name
主题|Topics
正在加载主题…|Loading topics…
”中的|” in
将|Move
系统主题 ·|System topic ·
转写、日总结与时间轴|Transcripts, daily summaries, and timeline
通话记录、录音与 AI 摘要|Call history, recordings, and AI summaries
日历|Calendar
按日期查看快记|Browse notes by date
搜索|Search
快记、主题、录音与 AI 视频|Notes, topics, recordings, and AI videos
通过手机号或即我号搜索|Search by phone number or Arkme ID
新建主题|New topic
搜索对话或消息|Search chats or messages
登录解锁更多功能|Sign in for more features
同步失败|Sync failed
暂时无法加载会话列表|Unable to load conversations right now
会话列表|Conversations
团队会话和文件夹|Team conversations and folders
团队文件夹|Team folders
团队会话|Team conversations
团队入口设置|Team entry settings
群互动|Group interactions
本机会话设置|Local conversation settings
重试中|Retrying
加载或播放失败，请点击播放重试。|Could not load or play audio. Click Play to retry.
下载|Download
我的声音|My voice
管理声纹录入、识别与播放能力|Manage voice enrollment, recognition, and playback
正在加载我的声音…|Loading my voice…
我识别到的人|Recognized people
已识别的声音及我获得的播放权限|Recognized voices and playback permissions granted to me
刷新识别|Refresh recognition
复制邀请链接|Copy invitation link
邀请由对方明确授权，不会自动改变任何人的权限。|The other person must explicitly authorize access. Invitations do not change permissions automatically.
正在加载我识别到的人…|Loading recognized people…
还没有识别到其他人|No other people recognized yet
查看识别详情|View recognition details
加载更多识别人|Load more recognized people
谁能播放我的声音|Who can play my voice
我主动授予的播放权限|Playback permissions I have granted
刷新授权|Refresh permissions
正在加载谁能播放我的声音…|Loading voice permissions…
还没有人可以播放你的声音|No one has permission to play your voice
加载更多授权|Load more permissions
识别详情|Recognition details
正在加载识别详情…|Loading recognition details…
正在加载声纹记录…|Loading voiceprint records…
暂无声纹记录|No voiceprint records
声纹记录|Voiceprint records
· 命中|· Matches
邀请对方授权|Request permission
查找用户|Find a user
正在查找邀请对象…|Finding people to invite…
复制专属邀请|Copy personal invitation
‹ 返回录音|‹ Back to recordings
账户与声音|Account & voice
管理你的声纹、对外授权和录音中已识别的人。授权变更均需由你明确操作。|Manage your voiceprint, permissions, and people recognized in recordings. Permission changes always require your explicit action.
录入我的声纹|Enroll my voice
请在安静环境中，用自然语速连续说话 3 至 60 秒。|Speak naturally for 3 to 60 seconds in a quiet place.
Arkme 是你的 AI 个人全息记忆中枢，可以记录生活灵感、日程安排和重要瞬间。它会帮你整理日常想法、回顾关键记忆，并在需要时陪你重新看见自己的生活脉络。|Arkme is your personal AI memory hub. Capture ideas, plans, and important moments. Organize your thoughts, revisit meaningful memories, and rediscover the story of your life.
停止录音|Stop recording
正在加载公开插件…|Loading public extensions…
当前公开插件|Public extensions
个|items
查看全部|View all
提醒|Reminder
录入声纹后就能听见这条文字|Enroll your voice to hear this text
再想想|Not now
世界|World
看看大家此刻正在记录什么|See what others are sharing
的世界|'s world
TA 公开分享的内容|Publicly shared content
发布|Publish
待预览|Preview pending
发世界|Post to World
记录此刻，也分享给世界。发布失败时会显示原因，草稿不会被清空，可以继续编辑后重试。|Capture and share a moment. If publishing fails, your draft is kept so you can edit and retry.
发布后会作为公开动态展示|Your post will be public
图片|Images
张，单张不超过 20MB|images, up to 20 MB each
添加图片|Add images
可一次选择多张图片|Select multiple images at once
继续添加|Add more
收起|Collapse
取消回复|Cancel reply
评论加载中…|Loading comments…
还没有评论|No comments yet
多选暂不可用|Multiple selection unavailable
已选|Selected
请扩大窗口以勾选消息|Widen the window to select messages
退出|Exit
展开另外|Show another
条更早互动|earlier interactions
这条快记正文暂时不可用，请稍后重试。|This note's content is unavailable. Please try later.
结束并保存|Stop & save
本次最长|Maximum duration:
分钟 · 请勿关闭页面或让电脑休眠|minutes · Keep this page open and your computer awake
待提交录音（仅当前浏览器保存）|Pending recordings (saved in this browser only)
重试上传|Retry upload
下载备份|Download backup
查看处理进度|View progress
我的|Mine
他人|Others
上传文件|Upload files
已完成|Completed
点击、拖拽上传音频文件（支持多选）|Click or drop audio files here (multiple files supported)
支持 WAV、MP3、M4A 格式|WAV, MP3, and M4A supported
松开上传至 Arkme|Drop to upload to Arkme
文件名称|File name
录音时长|Duration
文件大小|File size
数据归属|Data ownership
上传状态|Upload status
处理耗时|Processing time
个文件|files
导入|Import
暂时无法加载已完成任务|Unable to load completed tasks
请检查网络后重新加载|Check your connection and reload
暂无已完成任务|No completed tasks
导入完成的音频会显示在这里|Imported audio will appear here
当前显示上次结果，云端同步失败|Showing previous results. Cloud sync failed.
正在加载更多...|Loading more…
发现|Found
个重复文件|duplicate files
将跳过这些文件，并继续导入其余音频|These files will be skipped. Other audio will be imported.
跳过并继续|Skip & continue
是否删除|Delete
删除后无法恢复|This cannot be undone
确定修改音频文件的数据归属吗？|Change this audio file's data ownership?
我的数据写入时间轴，他人仅保存|My data appears on the timeline; others' data is only saved
阶段 / 模型|Stage / model
状态|Status
开始时间|Started
结束时间|Ended
用户耗时|User time
模型耗时|Model time
关系 / 说明|Relation / notes
暂无耗时信息|No timing data
已录 00:00:|Recorded 00:00:
即我|Arkme
今天|Today
安排|Plans
录音|Recordings
单击文字，长按语音|Click for text, hold for voice
快记|Notes
探索|Explore
时间轴|Timeline
总结|Summary
转写|Transcript
文件|Files
暂无时间轴|No timeline yet
可根据当天转写生成时间轴|Generate a timeline from this day's transcript
在手机上开启全天候录音|Start all-day recording on your phone
打开手机即我，登录同一账号|Open Arkme on your phone and sign in with the same account
操作演示，请在手机上开启|Demo only. Start recording on your phone.
重新播放|Replay
我知道了|Got it
本机正在录音|Recording on this device
点击查看录音 · 本机保存中|View recording · Saving locally
正在读取候选…|Loading candidates…
添加“|Add “
”为说话人|” as a speaker
批量修改|Update all
处“|instances of “
仅修改当前片段|Update this segment only
跟随播放|Follow playback
滚轮缩放|Scroll to zoom
录音处理中，人声结果待更新|Processing recording. Speech results pending.
无录音|No recording
导入音频|Import audio
占比|Share
个片段|segments
总时长:|Total duration:
转写对比|Compare transcripts
豆包转写中…|Transcribing with Doubao…
秒|s
个片段转写失败|segments failed to transcribe
个片段未识别到人声|segments had no detected speech
正在读取发给自己入口…|Loading Saved notes…
正在检查自己和主题转发能力…|Checking forwarding availability…
服务端暂不支持向自己或主题转发录音|Forwarding recordings to yourself or topics is not supported by the server yet
已转发|Forwarded
正在读取目标…|Loading destinations…
加载更多目标|Load more destinations
录音片段（|Recording segment (
上一个|Previous
下一个|Next
与 Arkme 沟通任务|Work with Arkme
+ 开始第一个任务|+ Start your first task
想先从什么开始？|What would you like to start with?
我的内容|My content
任务工作区|Task workspace
选择 Agent 要处理的目录|Choose a directory for the Agent
正在读取目录…|Loading directories…
当前目录没有子目录|No subdirectories
上一级|Parent directory
正在加载联系人资料…|Loading contact details…
昵称|Nickname
联系人资料|Contact details
备注|Note
编辑|Edit
语音聊天|Voice call
视频聊天|Video call
修改备注|Edit contact name
备注名|Contact name
图片加载失败|Image failed to load
图片加载中…|Loading image…
附件上传中|Attachment is uploading
附件上传失败|Attachment upload failed
附件暂不可用，请重新加载|Attachment is unavailable. Reload to retry.
附件已移除或暂不可用|The attachment was removed or is unavailable.
正在加载 TA 的世界…|Loading their world…
暂无公开快记|No public notes
群内昵称|Group nickname
简介|Description
此 Bot 暂不支持私聊|This Bot does not support direct messages
返回候选摘要|Back to candidate summary
标记为说话人|Identify speaker
选择已有说话人，或创建一个新身份|Choose an existing speaker or create a new identity
出现|Appeared on
天 · 相关片段|days · Related segments
正在加载说话人选项…|Loading speakers…
选择说话人|Choose speaker
新建说话人|New speaker
重新加载选项|Reload options
正在加载团队成员…|Loading team members…
团|Team
位成员|members
团队成员|Team members
声音片段|Voice clips
试听相关片段，确认这是谁的声音|Listen to clips to identify this voice
正在加载声音片段…|Loading voice clips…
暂无可听声音片段|No playable voice clips
标记成功|Speaker identified
说话人已标记，联系人目录正在刷新。|Speaker identified. Refreshing contacts…
最近：|Latest:
天|days
有效声音|Valid audio
相关片段|Related segments
推测说话人|Suggested speaker
正在加载候选详情…|Loading candidate details…
去听声音|Listen to voice
重试候选详情|Retry candidate details
你与|You and
的线下交流记录|'s in-person conversations
正在读取相关录音…|Loading related recordings…
暂无相关录音|No related recordings
没有更多内容了|No more content
正在加载原文…|Loading original text…
重新加载原文|Reload original text
对话|Chats
我的账户|My account
华为 ID|Huawei ID
已绑定|Connected
未绑定|Not connected
邮箱|Email
微信号|WeChat
绑定|Connect
换绑|Change
解/换绑|Disconnect / change
解绑手机号|Disconnect phone number
返回更换手机号|Back to changing phone number
确认解绑|Confirm disconnect
当前仅绑定了手机号，请先绑定其他登录方式|Link another sign-in method before unlinking your phone number.
账号状态未确认，请重新打开账号设置|Account status could not be confirmed. Reopen account settings.
绑定中…|Connecting…
通用|General
隐私与权限|Privacy & permissions
表态记录隐私锁|Reaction history privacy lock
开启后，在数据管理、时间轴和 AI 查询中隐藏你的表态操作记录，不影响消息上的表态。|Hide your reaction history from data management, the timeline and AI queries. Reactions on messages are unchanged.
设置已在其他设备更新，请重新操作|This setting changed on another device. Please try again.
用户协议|Terms of service
隐私条款|Privacy policy
个人资料|Profile
个人菜单|Profile menu
免费版|Free
读取中|Loading
读取中…|Loading…
正在保存…|Saving…
读取失败|Could not load
保存失败|Could not save
待确认|Unconfirmed
正在读取会员状态|Loading membership
会员状态暂时无法确认，点击重试|Membership unavailable. Click to retry.
查看更多存储、转写与协作权益|Explore storage, transcription, and collaboration benefits
永久会员|Lifetime membership
有效期以手机端为准|Check the mobile app for expiry
{date} 到期|Expires {date}
赠送会员 · {date}|Gifted membership · {date}
查看用量与额度详情|View usage and limits
月度 Token|Monthly tokens
录音文件转写暂未做限制；用量统计待接入，灰轨不代表已用为零|Recording transcription is not limited yet. Usage reporting is pending; the gray track does not mean zero usage.
刷新用量与额度|Refresh usage and limits
Token 额度已用比例|Token usage percentage
云端存储已用比例|Storage usage percentage
语音转文字已用比例|Speech-to-text usage percentage
用量与额度详情|Usage and limits details
Arko 操作|Arko actions
消息详情|Message details
作者头像|Author avatar
当前模型|Current model
发送|Send
停止当前任务|Stop task
停止当前 Arko 任务|Stop Arko task
搜索自己的长文|Search your articles
正在准备附件|Preparing attachments
待发送附件|Pending attachments
入群欢迎|Group welcome
预占余额说明|About reserved credit
微信支付二维码|WeChat Pay QR code
AI 余额充值流程|Add AI credit
Bot 设置|Bot settings
选择 Bot 头像文件|Choose Bot avatar
上传 Bot 头像|Upload Bot avatar
上传头像|Upload avatar
给 Bot 起个名字|Name your Bot
Bot 接入方式|Bot connection method
更换 Bot 头像|Change Bot avatar
编辑 Bot 资料|Edit Bot profile
上个月|Previous month
下个月|Next month
跳转月份|Go to month
跳转年月|Go to month and year
选择年月|Choose month and year
年月选择|Month and year
关闭年月选择|Close month and year picker
转写操作|Transcript actions
总结操作|Summary actions
时间轴操作|Timeline actions
录音状态|Recording status
取消多选|Cancel selection
正在准备转写对比|Preparing transcript comparison
调整日历高度|Resize calendar
拖动调整高度，方向键也可调整|Drag or use arrow keys to resize
打开快记详情|Open note details
当前用户头像|Your avatar
客户端日历|Calendar
当天内容|This day's content
刷新当天快记|Refresh daily notes
当天快记列表|Daily notes
播放视频记录|Play video recording
视频播放控制|Video controls
视频通话回放|Video call playback
视频回放画面排版|Video layout
我的 Arkme 主页二维码|My Arkme profile QR code
添加联系人页面|Add contact page
搜索联系人|Search contacts
联系人搜索结果|Contact search results
我的 Arkme 二维码|My Arkme QR code
通话记录列表|Call history
联系人快捷入口|Quick contacts
通话类型筛选|Filter call type
通话概览|Call overview
通话录音播放器|Call audio player
聊天式通话转写|Call transcript as chat
通话参与人|Call participants
联系人选择|Contact selection
通话邀请|Call invitation
邀请通话类型|Invitation call type
通话邀请链接|Call invitation link
通话视频预览|Call video preview
搜索通话记录|Search call history
正在准备通话|Preparing call
选择通话联系人|Choose a contact to call
搜索私聊联系人|Search direct contacts
推荐联系人|Suggested contacts
通话体验引导|Call tour
通话引导|Call tour
通话录像播放|Call video playback
通话录像|Call video
录像|Video recording
播放录像|Play video
播放|Play
下载录像|Download video
播放进度|Playback progress
正在加载日历|Loading calendar
移出群聊？|Remove from group?
确认移除|Confirm removal
移除中…|Removing…
调整成员快记侧栏宽度|Resize member notes panel
成员快记|Member notes
聊天预览|Chat preview
预览消息列表|Message previews
截屏|Screenshot
手机号或即我号|Phone number or Arkme ID
备注（可选）|Contact name (optional)
复制即我号|Copy Arkme ID
我的好友二维码|My contact QR code
好友二维码加载中|Loading contact QR code
识别联系人二维码|Read contact QR code
二维码识别|QR code scanner
回到底部|Jump to latest
搜索聊天记录|Search messages
聊天记录搜索|Message search
聊天搜索|Chat search
搜索聊天关键词|Search messages
聊天记录分类|Message categories
聊天搜索结果|Chat search results
Arkme 客户端|Arkme app
取消加入群聊|Cancel joining group
确认恢复记录|Confirm restoration
显示方式|Display mode
刷新当天活动|Refresh daily activity
活动类型|Activity type
活动详情|Activity details
记录地点|Recorded location
全天录音覆盖|Daily recording coverage
主题操作|Topic actions
视图选项|View options
选择表情|Choose emoji
表情选择器|Emoji picker
重试保存最近表情|Retry saving recent emoji
重试加载最近表情|Retry loading recent emoji
添加收藏表情|Add saved emoji
收藏表情操作|Saved emoji actions
待裁剪扩展头像|Extension icon to crop
头像缩放|Avatar zoom
更换扩展头像|Change extension icon
切换扩展预览图|Switch extension screenshot
回复列表|Replies
回复原文|Reply to original
选择评分|Choose rating
我的头像|My avatar
扩展评论|Extension reviews
分享弹窗|Share dialog
分享网页链接|Share web link
文件快速查找|Find files
复制图片|Copy image
复制视频|Copy video
当前客户端不支持复制视频|This client does not support copying videos
复制已取消|Copy cancelled
文件预览|File preview
文件操作|File actions
打开文件|Open file
另存为文件|Save file as
上一个文件|Previous file
下一个文件|Next file
搜索转发对象|Search forwarding destinations
添加成员|Add members
搜索成员候选人|Search people to add
清除搜索|Clear search
群聊邀请二维码|Group invitation QR code
规则列表|Rules
AI 润色设置|AI polish settings
润色规则描述|Polish rule description
例如：语气更轻松，保留原意，不要使用网络热梗|For example: use a relaxed tone, preserve meaning, and avoid internet slang
发送规则描述|Submit rule description
群聊设置|Group settings
解除加入限制？|Allow rejoining?
解除中…|Unblocking…
修改我在本群聊的昵称|Change my group nickname
仅在当前群聊中使用，最多10个字。|Used in this group only, up to 10 characters.
保存中…|Saving…
我在本群聊的昵称|My group nickname
功能引导|Feature tour
外部链接快速查找|Find external links
转发长文详情|Forwarded article details
长文|Articles
请输入标题|Enter a title
长文标题|Article title
请输入正文内容|Enter content
长文正文|Article content
长文快速查找|Find articles
长文库|Article library
长文工作区|Article workspace
所有长文|All articles
展开长文列表|Expand article list
收起长文列表|Collapse article list
文章大纲|Article outline
大纲|Outline
展开大纲|Expand outline
收起大纲|Collapse outline
标题导航|Heading navigation
关闭侧栏|Close sidebar
关闭长文库|Close article library
新建长文|New article
长文分类|Article categories
最近|Recent
我共享的|Shared by me
共享给我的|Shared with me
准备中…|Preparing…
后端接口开发中，开发完成后此功能完整可用。|The backend API is under development. This feature will be fully available once it is ready.
复制扩展链接|Copy extension link
扩展详情|Extension details
扩展统计|Extension statistics
GitHub 来源|GitHub source
在 GitHub 查看作者|View creator on GitHub
正在加载扩展|Loading extension
市集页面导航|Marketplace navigation
Arkme 市集|Arkme marketplace
搜索扩展、功能或作者|Search extensions, features, or creators
搜索扩展、功能或作者…|Search extensions, features, or creators…
清除作者筛选|Clear creator filter
正在加载扩展详情|Loading extension details
扩展详细信息|Extension information
扩展危险操作|Destructive extension actions
会员窗口|Membership dialog
会员等级|Membership tier
会员套餐|Membership plans
消息操作|Message actions
选择转发对象|Choose forwarding destination
转发对象选择|Forwarding destinations
附言（可选）|Message (optional)
转发|Forward
正在输入|Typing
正在输入的成员|Members typing
群消息已读详情|Group read receipts
未读|Unread
举报|Report
举报类型|Report category
请描述具体问题|Describe the issue
提交举报|Submit report
快记统计|Note statistics
记忆快照|Memory snapshot
撤回这条消息？|Recall this message?
撤回后，所有群成员都无法再查看这条消息。此操作不会移除或限制发送者。|After recall, no group member can view this message. The sender will not be removed or restricted.
确认撤回|Confirm recall
撤回中…|Recalling…
消息免打扰已开启|Notifications muted
选择要 @ 的对象|Choose someone to mention
添加延展附件|Add reply attachment
延展此快记|Expand this note
延展此快记...|Expand this note…
发送延展|Send reply
延展作者头像|Reply author avatar
快记延展列表|Note replies
查看原始快记|View original note
查看延展源：{v0}|View reply source: {v0}
返回延展快记|Back to reply
原延展暂时不可用|The previous reply is temporarily unavailable
所在主题|Topic
未指定主题|No topic
延展回复|Replies
暂无延展回复|No replies yet
相关快记列表|Related notes list
相关快记详情|Related note details
录音片段详情|Recording segment details
转发快记详情|Forwarded note details
调整对话列表宽度|Resize conversation list
Arkme 受限工作区导航|Arkme restricted workspace navigation
Arkme 功能导航栏|Arkme navigation
Arkme 主界面|Arkme workspace
个人活动日历|Personal activity calendar
选择活动日期|Choose activity date
完整快记详情|Full note details
插件更新|Extension updates
Arkme 功能导航|Arkme navigation
查看会员权益|View membership benefits
删除中…|Deleting…
暂无转写内容|No transcript yet
转写加载中|Loading transcript
示例录音内容|Demo recording
录音日历|Recording calendar
选择录音日期|Choose recording date
月|Month
年份|Year
新录音|New recording
录音详情|Recording details
录音内容|Recording content
对比|Compare
录音多选操作|Recording selection actions
录音体验引导|Recording tour
录音体验|Recording tour
相关快记作者头像|Related note author avatar
实况照片|Live Photo
上一个媒体|Previous media
下一个媒体|Next media
已读|Read
待裁剪的截图|Screenshot to crop
加载链接信息|Load link details
定位链接消息|Go to link message
全局搜索结果类型|Search result types
快记搜索结果|Note search results
主题搜索结果|Topic search results
正在查找会话名称|Searching conversation names
单击查看关联快记，双击打开会话|Click for related notes; double-click to open chat
单击查看匹配摘要，双击打开 DSH 对话|Click for matches; double-click to open DSH conversation
录音转写搜索结果|Transcript search results
搜索对话、快记或消息|Search chats, notes, or messages
全局搜索|Search everywhere
快速查找内容|Quick-find content
发给自己引导|Saved notes tour
我的二维码|My QR code
我的即我二维码|My Arkme QR code
请输入手机号|Enter phone number
Arkme 设置|Arkme settings
查看我的二维码|View my QR code
账号信息|Account information
ArkME 客户端|Arkme app
打开 APP 更新|Open app update
该功能仅在官网版本中可用。|This feature is only available in the website version.
ArkME 插件|Arkme extension
消息头像|Message avatar
原消息附件|Original attachments
分享快记头像|Shared note avatar
快记分享链接|Shared note link
快记分享链接详情|Shared note link details
分享快记链接|Share note link
记录此刻想法|Capture a thought
Arkme 对话目录|Arkme conversations
官方|Official
官方通知|Official notice
官方通知详情|Official notice details
返回通知列表|Back to notifications
通知列表|Notifications
按日期查看发给自己|Browse saved notes by date
按日期查看默认分类|Browse default category by date
按日期查看当前主题|Browse current topic by date
更多发给自己操作|More saved-note actions
正在加载会话内容|Loading conversation
重新编辑保存状态|Edit save status
附件发送状态|Attachment send status
清除发送记录|Clear send records
正在重新载入…|Reloading…
添加内容|Add content
移除待发送长文|Remove pending article
选择标签|Choose tags
转发对象列表|Forwarding destinations
发给自己暂不可用|Saved notes unavailable
说点什么...|Say something…
转发附言|Forwarding message
正在加载数量|Loading count
发给自己主题|Saved-note topics
选择主题|Choose topic
查看解散进度|View dissolution progress
当前主题路径|Current topic path
搜索主题名…|Search topic names…
打开主题|Open topic
搜索主题|Search topics
主题列表|Topic list
重命名主题|Rename topic
解散主题|Dissolve topic
系统主题说明|About system topics
联系作者|Contact creator
创建子主题|Create subtopic
排序方式|Sort by
Arkme 会话列表|Arkme conversations
添加联系人、群聊或 Bot|Add contact, group, or Bot
新任务|New task
Arkme 会话|Arkme conversation
试听本次声纹录音|Preview voice enrollment recording
邀请识别人授权|Request voice permission
邀请对象手机号或 Arkme ID|Phone number or Arkme ID to invite
手机号或 Arkme ID|Phone number or Arkme ID
Arkme 登录|Arkme sign-in
登录|Sign in
世界图片预览|World image preview
图片预览|Image preview
上一张图片|Previous image
下一张图片|Next image
打开全部评论|View all comments
邀请开启声纹|Invite voice enrollment
正在加载更多世界动态|Loading more posts
世界范围|World scope
发布窗口|Post dialog
世界内容|World content
分享此刻的想法…|Share a thought…
选择世界图片|Choose post images
继续添加图片|Add more images
收起评论|Collapse comments
Ctrl / ⌘ + Enter 发送|Ctrl / ⌘ + Enter to send
正在处理|Processing
重试开放平台 MCP 连接|Retry Open Platform MCP connection
多选操作|Selection actions
暂未接入|Not available yet
直接录音状态|Direct recording status
麦克风音量|Microphone level
选择录音文件|Choose recording files
待导入录音|Recordings to import
录音文件列表|Recording files
已完成录音导入|Completed imports
已完成任务内容|Completed task content
正在读取已完成任务|Loading completed tasks
已完成任务加载失败|Failed to load completed tasks
已完成任务表格|Completed tasks table
已完成任务列表|Completed tasks list
重复录音文件|Duplicate recordings
确认删除录音|Confirm recording deletion
取消删除|Cancel deletion
确认修改数据归属|Confirm ownership change
录音引导|Recording guide
说话人编辑|Speaker editor
编辑说话人|Edit speaker
说话人名称|Speaker name
Arkme 用户|Arkme user
添加新说话人|Add speaker
重试读取说话人候选|Retry speaker candidates
真实录音时间轴|Recording timeline
24 小时概览|24-hour overview
24 小时缩略导航|24-hour navigation
详细时间轴，可拖拽平移，滚轮缩放|Detailed timeline. Drag to pan and scroll to zoom.
录音覆盖图例|Recording coverage legend
正在读取录音|Loading recordings
当前窗口说话人统计|Speaker statistics for this range
当前窗口说话人图例|Speakers in this range
全天说话人统计|All-day speaker statistics
全天说话人图例|All-day speakers
关闭全天说话人统计|Close all-day speaker statistics
时间轴记录|Timeline entry
时间未标注|Time unavailable
场景类型|Scene
场景说明|Scene note
环境说明|Environment note
评价|Assessment
评价分数|Assessment score
事件标签|Event tags
时段总结|Period summary
参与者|Participants
说话人备注|Speaker note
待办|To-do
代表性原话|Representative quotes
对话摘要|Dialogue summaries
其他信息|Other information
暂停播放|Pause
转发录音片段|Forward recording segment
转发对象|Forwarding destination
录音转发|Forward recording
重新检查转发能力|Recheck forwarding availability
选择自己和主题|Choose yourself or a topic
已选转发目标|Selected destination
录音转发预览|Recording forward preview
查找转写|Find in transcript
搜索当天转写|Search this day's transcript
搜索命中数|Search matches
清除转写搜索|Clear transcript search
上一个匹配|Previous match
下一个匹配|Next match
开始 Arkme 任务|Start Arkme task
贴一段文字、拖入文件，或直接描述目标…|Paste text, drop a file, or describe your goal…
告诉 Arkme 你的目标|Tell Arkme your goal
添加附件|Add attachment
语音输入|Voice input
开始任务|Start task
可以试试|Try this
工作区选择|Workspace picker
目录路径|Directory path
联系人目录|Contact directory
搜索联系人目录|Search contact directory
编辑备注|Edit contact name
联系操作|Contact actions
输入备注名|Enter contact name
联系人世界|Contact's world
查看个人世界|View personal world
新说话人名称|New speaker name
请输入说话人名称|Enter speaker name
未标记说话人候选|Unidentified speaker candidates
未标记说话人候选摘要|Unidentified speaker summary
说话人统计|Speaker statistics
相关录音|Related recordings
按月份筛选|Filter by month
按时间筛选相关录音|Filter related recordings by time
相关录音详情|Related recording details
调整通话记录宽度|Resize call history
左右拖动调整通话记录宽度，双击恢复默认宽度|Drag to resize call history; double-click to reset
调整输入框高度|Resize composer
上下拖动调整输入框高度，双击恢复自动高度|Drag to resize the composer; double-click for automatic height
左右拖动调整详情宽度，双击恢复默认宽度|Drag to resize details; double-click to reset
头像|Avatar
修改昵称|Edit nickname
裁剪头像|Crop avatar
昵称需为 1–64 个字符|Nickname must be 1–64 characters
请选择不超过 10MB 的 PNG、JPG 或 WebP 图片|Choose a PNG, JPG, or WebP image up to 10 MB
头像上传失败|Avatar upload failed
保存失败，请重试|Save failed. Please retry.
邀请得会员|Invite & earn membership
社交平台|Social accounts
公众号|WeChat Official Account
公众号二维码|Official Account QR code
小红书|Xiaohongshu
抖音|Douyin
即刻|Jike
微博|Weibo
ICP备案号|ICP registration
增值电信业务经营许可证|Value-added telecom license
软著|Software copyright
登录后查看邀请奖励|Sign in to view invitation rewards
我的邀请码|My invitation code
已邀请 {count} 位好友|{count} friends invited
好友可在手机端的“邀请得会员”中填写邀请码，奖励以当前活动规则为准。|Friends can enter this code in Invite & earn membership on mobile. Rewards follow the current promotion rules.
复制邀请码|Copy invitation code
复制失败，请手动复制|Could not copy. Please copy manually.
邀请信息暂时无法读取|Invitation details unavailable
正在退出…|Signing out…
暂不可用|Unavailable
暂时无法读取，请刷新重试|Unable to load. Refresh to retry.
未开启|Off
已开启|On
系统通知未开启，点击前往设置|System notifications are off. Open settings.
尚未授权，点击开启|Not authorized. Click to enable.
由系统管理|Managed by the system
正在确认当前 Arkme Host 是否支持文字背景音…|Checking background audio support…
当前 Arkme Host 不支持文字背景音，请升级后重试|This Arkme Host does not support background audio. Update and retry.
正在确认当前账号的背景音会员权益…|Checking background audio benefits…
免费版暂不支持背景音|Background audio is not included in the free plan
背景音上传中...|Uploading background audio...
背景音上传失败|Background audio upload failed
背景音上传失败（原文件缺失）|Background audio upload failed (source file missing)
背景音上传已取消|Background audio upload cancelled
暂时无法确认会员权益|Membership benefits unavailable
已开启，输入时自动记录环境背景音并随本条快记保存|Enabled. Ambient audio is captured while typing and saved with this note.
已开启；输入时检测到麦克风权限已拒绝，请在浏览器站点设置中允许|Enabled, but microphone permission was denied. Allow it in your browser's site settings.
账号开关已开启，但当前浏览器不支持麦克风录音|Enabled for your account, but this browser cannot record microphone audio
已开启，首次输入时会请求麦克风权限|Enabled. Microphone permission will be requested when you start typing.
未开启，麦克风权限已拒绝|Off. Microphone permission was denied.
当前浏览器不支持麦克风录音|This browser does not support microphone recording
未开启；开启后会在首次输入时请求麦克风权限|Off. When enabled, microphone permission is requested when you start typing.
即我号不能以数字或符号开头|Arkme ID must start with a letter
即我号仅支持字母、数字、下划线或减号|Use letters, numbers, underscores, or hyphens only
即我号需要5-20个字符|Arkme ID must be 5–20 characters
即我号需要6-20个字符|Arkme ID must be 6–20 characters
✅ 当前即我号可设置|✅ This Arkme ID is available
❌ 即我号仅可设置一次|❌ Arkme ID can only be set once
❌ 即我号格式不正确|❌ Invalid Arkme ID format
❌ 该即我号已被占用|❌ This Arkme ID is taken
服务器繁忙，请稍后重试|Server busy. Please try later.
当前版本读取中…|Loading current version…
等待检查更新|Waiting to check for updates
正在读取更新状态…|Loading update status…
正在安装更新…|Installing update…
更新已下载，前往 APP 更新继续|Update downloaded. Open app updates to continue.
已是最新版本|Up to date
当前未登录|Not signed in
正在读取登录状态…|Checking sign-in status…
待完成登录|Finish signing in
完成手机号绑定后即可登录|Link a phone number to finish signing in
登录 Arkme 后可管理账户|Sign in to manage your account
暂未获取到即我号|Arkme ID unavailable
不可修改|Cannot be changed
修改|Edit
录音中|Recording
设备录音状态|Device recording status
正在同步设备录音状态…|Syncing device recording status…
设备录音状态暂未启用|Device recording status is not enabled yet
同步暂时失败，正在重试|Sync failed temporarily. Retrying
连接暂时不畅，正在重试…|Connection interrupted. Retrying…
暂无设备上报录音状态|No devices are reporting recording status
已暂停|Paused
已中断|Interrupted
录音异常|Recording error
状态待确认|Status unconfirmed
最后确认|Last confirmed
手动录音|Manual recording
长录音|Long recording
录音，本机正在录音，点击查看|Recordings. This device is recording. Click to view.
确认裁剪|Confirm crop
处理中…|Processing…
外部链接|External links
语音|Audio
当前没有匹配结果|No matching results
图片库|Images
请升级 Arkme 客户端|Please update the Arkme app
编辑资料|Edit profile
正在加载 Bot 设置…|Loading Bot settings…
连接信息|Connection information
安全设置|Security settings
已加入群聊|Joined groups
当前范围|Current scope
全局|All conversations
Arkme 账号|Arkme account
升级会员|Upgrade membership
查看权益|View benefits
显示输入时长|Show typing duration
隐藏输入时长|Hide typing duration
思考中…|Thinking…
调整消息详情宽度|Resize message details
关闭支付弹窗|Close payment dialog
返回 Bot 设置|Back to Bot settings
关闭通话详情|Close call details
通话结束后自动整理|Organized automatically after the call
点击气泡，播放并定位到这一段|Click a bubble to play and locate this segment
关闭通话方式选择|Close call type selection
关闭成员快记|Close member notes
关闭聊天搜索|Close chat search
加入 DSH 内测群|Join the DSH beta group
关闭群成员|Close group members
关闭 AI 润色设置|Close AI polish settings
关闭禁止加入名单|Close restricted members
扩展分类|Extension category
搜索扩展分类|Search categories
未找到相关分类|No matching categories
扩展排序|Sort extensions
排序接口暂未同步，当前保持最新创建。|Sorting is not available yet. Showing newest first.
返回快记详情|Back to note details
返回相关快记列表|Back to related notes
选择生成模型|Choose generation model
查看 {v0} 用户协议|View {v0} terms of service
查看 {v0} 隐私条款|View {v0} privacy policy
返回 Arkme 会话列表|Back to Arkme conversations
关闭 Arkme|Close Arkme
关闭快记详情|Close note details
关闭相关录音|Close related recordings
退出登录|Sign out
记录状态已变化或无法确认可恢复，请刷新最近删除列表。|The record changed or its recovery status could not be verified. Refresh Recently deleted.
部分记录状态无法确认，已隐藏，请刷新或在手机端查看。|Some records could not be verified and have been hidden. Refresh or check on mobile.
本次读取范围内暂无可恢复记录，更多记录请在手机端查看。|No recoverable records in this batch. Check on mobile for more records.
暂无最近删除的记录。|No recently deleted records.
浏览不会自动清除数据。|Browsing does not delete any data.
查看 Token 明细|View Token details
收起 Token 明细|Hide Token details
空间构成|Storage breakdown
收起空间构成|Hide storage breakdown
存储分类明细暂不可用，汇总用量仍有效，请稍后刷新。|The storage breakdown is unavailable. Total usage is still valid; please refresh later.
当前未使用云存储空间|No cloud storage used.
占比按已用空间计算。文字、快记短语音和缩略图不计入存储空间。|Percentages are of used space. Text, short note audio and thumbnails do not count toward storage.
背景音|Background audio
通话录音|Call recordings
其他|Other
月份|Month
选择用量月份|Choose usage month
该月已记录|Recorded this month
模型实际调用用量，不等同于月度额度扣减或充值消费。|Actual model-call usage, not monthly allowance deductions or prepaid spending.
明细可查询起点：{time}|Details available from: {time}
暂时无法读取用量明细。|Usage details could not be loaded.
明细加载失败，已有结果保留。|Could not load more details. Existing results are retained.
用量明细暂时无法确认，请重试|Usage details could not be verified. Please retry.
输入 {input} · 输出 {output}|Input {input} · Output {output}
部分用量字段不可用|Some usage fields are unavailable.
逐次调用明细|Individual model calls
暂无逐次调用记录|No individual calls recorded.
未知模型|Unknown model
缓存：{status} · 命中 {hit} · 未命中 {miss}|Cache: {status} · Hit {hit} · Miss {miss}
 · 缓存创建 {value}| · Cache creation {value}
加载更多调用|Load more calls
该月份暂无 Token 用量记录|No Token usage recorded for this month.
查看 {name} 的调用明细|View calls for {name}
{count} 次模型调用|{count} model calls
缓存：{status}|Cache: {status}
混合命中|Mixed
已命中|Hit
未命中|Miss
未知|Unknown
空间已用满|Storage full
空间不足 10%|Less than 10% space left
暂无可用额度|No allowance remaining
余量较少|Running low
已识别说话人|Recognized speakers
已标记 {marked} · 未标记 {unmarked}|Labeled {marked} · Unlabeled {unmarked}
统计待更新|Counts awaiting update
统计待更新，当前显示上次整理的目录。|Counts are awaiting an update. Showing the last prepared directory.
目录更新暂未完成，请刷新重试。|Directory update could not finish. Refresh to retry.
正在同步最新人物与统计…|Updating people and counts…
查看录音中已标记和未标记的说话人|See labeled and unlabeled speakers from your recordings
搜索说话人|Search speakers
搜索已加载的说话人|Search loaded speakers
已标记|Labeled
未标记|Unlabeled
录音中标记的人|Labeled in recordings
出现 {v0} 天 · 最近 {v1}|Present on {v0} days · Last {v1}
近 7 天出现 {v0} 天 · 最近 {v1}|Seen on {v0} of the last 7 days · Last {v1}
近 7 天出现 {v0} 天|Seen on {v0} of the last 7 days
已标记说话人详情|Labeled speaker details
查看已确认归属的原始识别身份|View verified recognized voice identities
仅展示近 7 天已转写片段中可核实的关联；完整历史待接口。|Only verified links in transcribed segments from the last 7 days are shown. Full history is pending.
正在查找关联说话人…|Finding linked recognized voices…
近 7 天有发声，但未找到稳定的原始识别身份。|Speech was found in the last 7 days, but no stable source voice identity was available.
近 7 天未找到关联，不代表完整历史中没有。|No link was found in the last 7 days; this does not mean none exists in full history.
近 7 天未见已转写发声 · 全历史待接口|No transcribed speech in the last 7 days · Full history pending
已标记项仅统计近 7 天已转写发声；全历史统计待接口。|Labeled speakers currently show transcribed speech from the last 7 days only. Full-history stats are pending.
出现统计整理中|Preparing presence stats
出现统计更新中|Updating presence stats
出现统计暂不可用|Presence stats unavailable
暂无可统计的录音片段|No countable recording segments
已标记说话人读取失败：|Could not load labeled speakers:
未标记说话人读取失败：|Could not load unlabeled speakers:
说话人列表暂时无法加载|Speaker list could not be loaded
正在加载说话人…|Loading speakers…
正在更新说话人…|Updating speakers…
暂无已识别说话人|No recognized speakers yet
没有匹配的说话人|No matching speakers
加载更多未标记说话人|Load more unlabeled speakers
搜索仅覆盖已加载的说话人，可继续加载更多。|Search covers loaded speakers only. Load more to continue searching.
未标记说话人正在整理，结果可能不完整。|Unlabeled speakers are being prepared. Results may be incomplete.
未标记说话人正在更新，结果可能不完整。|Unlabeled speakers are updating. Results may be incomplete.
未标记说话人整理失败，请稍后刷新。|Could not prepare unlabeled speakers. Refresh later.
暂无可显示的说话人|No speakers can be shown yet
‹ 返回列表|‹ Back to list
说话人已标记，列表正在刷新。|Speaker labeled. Refreshing the list…
{v0} 的 Bot 操作|Bot actions for {v0}
打开 {v0} 的 Bot 操作|Open Bot actions for {v0}
正在加载 Bot 操作…|Loading Bot actions…
查看 Bot 资料|View Bot profile
与 Bot 对话|Chat with Bot
该 Bot 暂不可用|This Bot is currently unavailable
@TA 的消息|Messages mentioning this Bot
TA 的消息|Messages from this Bot
@{v0}的消息|Messages mentioning {v0}
{v0}的消息|Messages from {v0}
仅当前已加载消息|Currently loaded messages only
调整 Bot 消息侧栏宽度|Resize Bot messages panel
关闭 Bot 消息|Close Bot messages
当前已加载消息中暂无匹配内容|No matching messages in the currently loaded range
Bot 已移出群聊|Bot removed from the group
{v0} 将从当前群聊移除，历史消息保留。|{v0} will be removed from this group. Message history will remain.
暂无简介|No description yet
{v0} 的 Bot 资料|Bot profile for {v0}
查看 {v0} 的 Bot 资料|View Bot profile for {v0}
通知型 Bot 暂不支持 @ 对话|Notification Bots do not support @ conversations yet
{v0}人 · {v1} Bot|{v0} people · {v1} Bots
{v0}人|{v0} people
正在读取群 Bot…|Loading group Bots…
Bot 列表加载失败，点击重试|Could not load Bots. Click to retry
新识别 {v0} 个|{v0} newly identified
识别我的声音|Identify my voice
你的声纹正在处理中|Your voiceprint is being processed
已录入声纹，暂未在录音中匹配到你|Voiceprint enrolled. No match found in your recordings yet.
还没有标记你的声音|Your voice has not been labeled yet
打开你的录音，点击说话人名称并选择自己；请先试听确认。|Open your recording, listen to confirm, then click the speaker name and select yourself.
从录音中标记我|Label myself in a recording
管理声纹|Manage voiceprint
处理完成后将通知你，并自动更新对应日期的总结和时间轴。|You will be notified when processing finishes. Summaries and timelines for the affected dates will then update automatically.
录音仍可导入；完成通知与自动整理暂不可用。|You can still import recordings. Completion notifications and automatic summaries are currently unavailable.
录音处理完成|Recording processing complete
录音处理未全部完成|Some recordings could not be processed
录音总结与时间轴已更新|Recording summaries and timelines updated
录音暂无可整理内容|No recording content available to summarize
录音整理未全部完成|Some recording summaries or timelines could not be updated
本次 {total} 个文件，已完成 {completed} 个。|{completed} of {total} files processed.
涉及 {count} 个录音日期。|Covers {count} recording dates.
已更新|Updated
部分完成|Partially complete
无可用内容|No content available
未完成|Incomplete
返回通知|Back to notifications
对应日期的总结和时间轴正在自动整理，完成后会再次通知。|Summaries and timelines for the affected dates are being updated. You will be notified when they are ready.
查看录音|View recordings
查看总结|View summary
查看时间轴|View timeline
图片暂不可读，请稍后重试|Images are temporarily unavailable. Please try again later.
暂时无法打开对应消息，请稍后重试|Unable to open this message. Please try again later.
表态通知暂时无法加载，请重试|Reaction notifications could not be loaded. Please try again.
通知操作失败，请重试|Notification action failed. Try again.
部分录音通知未能标记已读，请重试|Some recording notifications could not be marked as read. Try again.
录音通知暂时不可用|Recording notifications are currently unavailable
加载更多录音通知|Load more recording notifications
来源时间轴版本暂不可用，当前显示该日可用内容。|The original timeline version is unavailable. Showing available content for that day.
重试录音通知|Retry recording notifications
等待处理|Waiting for processing
调整实体列表宽度|Resize entity list
加载更多提及|Load more mentions
正在提交反馈…|Submitting feedback…
实体相关性|Entity relevance
当前显示全部实体，提及者汇总待补充。|Showing all entities. Speaker summaries are not available yet.
{name}的提及者|Speakers mentioning {name}
{name} {count} 次|{name}: {count} mentions
含 {count} 次播放|{count} from playback
另 {count} 位说话人|{count} more speakers
{count} 次说话人待确认|{count} mentions with unknown speaker
查看所有人的提及|Show everyone's mentions
与你相关|Relevant to you
暂未提供相关性信息，当前显示全部实体。|Relevance information is not available yet. Showing all entities.
暂未发现与你相关的实体，可展开其他内容。|No related entities yet. Expand other content to see more.
你提到|Mentioned by you
与你交流时提到|Mentioned in conversation with you
你关注的|Your interest
其他提及|Other mentions
背景内容|Background content
来源待确认|Source unconfirmed
声源待确认|Sound source unconfirmed
现场提及|In-person mention
待核实|Needs verification
其他内容 · {count}|Other content · {count}
收起其他内容 · {count}|Collapse other content · {count}
这次提及的反馈|Feedback on this mention
仅影响这次提及，保存后可撤销。|Applies only to this mention. You can undo after saving.
暂不支持保存反馈。|Saving feedback is not available yet.
与我有关|Relevant to me
播放内容|Playback content
识别有误|Incorrect recognition
反馈已保存，仅影响这次提及|Feedback saved for this mention only
已撤销这次反馈|Feedback undone
撤销反馈|Undo feedback
重试这次反馈|Retry this feedback
暂未确认操作结果，请重试这次反馈。|The result is not confirmed. Retry this same feedback.
这次操作未生效，请刷新后再操作。|This operation was not applied. Refresh and try again.
手动说话人|Manual speakers
手动说话人详情|Manual speaker details
暂无手动说话人，可在录音标记时创建|No manual speakers. Create one while labeling a recording.
说话人名单读取不完整，请重试|The speaker list is incomplete. Please try again.
{v0}的说话人头像|Speaker avatar for {v0}
录音出现记录|Recording appearances
正在读取录音出现记录…|Loading recording appearances…
录音出现记录读取失败|Failed to load recording appearances
录音出现记录待更新|Recording appearances need updating
录音出现记录仍在整理|Recording appearances are still being prepared
{v0} 个关联的识别说话人|{v0} linked recognized speakers
查看最近录音|View latest recording
暂无可核实的关联录音，已创建的说话人仍会保留在名单中。|No verified linked recordings yet. The created speaker remains in the list.
对应的识别说话人|Linked recognized speakers
查看说话人 {v0} 的最近录音|View the latest recording for speaker {v0}
查看延展|View replies
团队消息延展列表|Team message replies
正在加载延展…|Loading replies…
返回延展列表|Back to replies
AI 额度消费记录|AI allowance spending
统计|Statistics
明细|Details
按天|Day
按周|Week
按月|Month
录音总结|Recording summary
线下交流关联|Offline context links
截至|As of
合计|Total
刷新消费记录|Refresh spending
关闭消费记录|Close spending
消费记录视图|Spending view
统计粒度|Time grouping
上一段时间|Previous period
下一段时间|Next period
所选时段消费|Spending in selected period
近15天消费|Spending over the past 15 days
近8周消费|Spending over the past 8 weeks
近12个月消费|Spending over the past 12 months
按时间 · 积分|Over time · points
消费积分时间趋势|Spending over time
{v0}，消费 {v1} 积分|{v0}, {v1} points spent
按类型|By type
查看当前时段|View current period
查看全部时段|View all periods
全部时段|All periods
截至当前|So far
查看{v0}消费明细|View {v0} spending details
明细时间范围|Detail time range
清除类型筛选|Clear type filter
该时段暂无积分消费|No points spent in this period
仅统计已结算的 AI 积分消费|Settled AI point charges only
北京时间|China Standard Time
正在核对完整消费记录…|Checking the complete spending history…
暂时无法读取消费统计，请重试。|Unable to load spending statistics. Please retry.
账单正在更新，暂时无法确认完整统计，请重试。|Your statement is updating. Please retry for complete statistics.
账单已更新，请刷新统计后再查看明细。|Your statement changed. Refresh statistics before viewing details.
记录较多，当前无法完成统计。请按天查看或选择单个时段。|Too many records to finish this view. Try daily grouping or a single period.
个人档案识别|Profile recognition
安排识别|Plan recognition
目标识别|Goal recognition
录音时间轴|Recording timeline
快记分析|Note analysis
聊天分析|Chat analysis
登录后查看模型设置|Sign in to view model settings
管理模型，查看各功能可用的模型与费用|Manage models and review availability and pricing by feature
模型来源|Model source
即我官方|Arkme official
自提供模型|Custom models
自提供模型配置|Custom model configuration
配置保存在当前服务，同一服务的客户端共用；不会自动同步至其他服务。|Configuration is shared by clients connected to this service. It does not sync automatically to other services.
桌面录音|Desktop recording
iOS 录音|iOS recording
上传音频|Uploaded audio
上传地点|Upload location
完成上传|Upload completed at
未获得定位权限|Location permission not granted
系统定位未开启|Location services disabled
当前环境不支持定位|Location unavailable in this environment
定位超时|Location timed out
定位失败|Location failed
定位已中断|Location interrupted
读取录音详情失败|Failed to load recording details
尚未确认上传完成|Upload completion not confirmed
桌面|Desktop
录音开始时间|Recording start
录音结束时间|Recording end
时长|Duration
上传完成|Upload complete
全天候录音|All-day recording
已采集|Captured
正在读取…|Loading…
时区：{timeZone}|Time zone: {timeZone}
本机电脑引擎（DSH）|Local computer engine (DSH)
引擎状态|Engine status
 · 已隔离扩展：{v0}| · Quarantined extensions: {v0}
已安全隔离异常扩展：{v0}|Safely quarantined faulty extensions: {v0}
运行中 · 本机文件、终端与创造模式已就绪|Running · Local files, terminal, and Create mode are ready
正在后台启动…（不影响云端 Arko 与聊天）|Starting in the background… (Cloud Arko and chats remain available)
启动异常 · 已与主程序隔离，日常使用不受影响|Startup error · Isolated from the main app; daily chats are unaffected
即将自动后台预热（启动优先保障主界面秒开）|Scheduled for background warm-up (main app opens first)
按需待机 · 当前零内存占用，进入「本机电脑」时自动启动|On-demand standby · Zero memory used until you open Local Computer
启动时自动后台预热本机引擎|Auto-warm local engine after startup
开启后在桌面端首屏渲染完成约 2 秒后静默预热；关闭后仅在进入「本机电脑」或创造模式时按需启动，进一步降低内存占用|When enabled, quietly warms up ~2s after first paint; when off, starts only when entering Local Computer or Create mode to save memory
当前桌面端版本暂不支持修改本机引擎预热设置，请更新客户端后重试|This desktop version does not support changing local engine warm-up settings. Please update the desktop app and retry.
已开启首屏后静默预热|Background warm-up after first paint enabled
已切换为纯按需启动模式|Switched to on-demand startup mode
立即启动本机电脑引擎|Start local computer engine now
手动启动 DSH 以使用本机文件、终端与 Cordis 创造模式|Start DSH manually for local files, terminal, and Cordis Create mode
正在启动本机电脑引擎…|Starting local computer engine…
重启本机电脑引擎|Restart local computer engine
仅重启后台 DSH 进程，不影响当前 Arko 对话与聊天窗口|Restarts only the background DSH process without disrupting Arko or chat windows
正在重启本机电脑引擎…|Restarting local computer engine…
安全模式启动（隔离故障插件）|Start in safe mode (quarantine faulty plugins)
自动隔离引发崩溃的第三方 Cordis 插件并重新启动 DSH|Automatically quarantine crashing third-party Cordis plugins and restart DSH
正在以安全模式恢复本机引擎…|Recovering local engine in safe mode…
即将后台预热本机电脑引擎（DSH）|Local computer engine (DSH) warm-up scheduled
即我主壳已优先秒开，本机引擎将在首屏稳定后自动预热；你也可以立刻手动启动。|The main Arkme shell opened first; the local engine will warm up once idle, or you can start it right now.
Arko 执行环境|Arko execution environment
云端|Cloud
本机|Local
全部云端对话|All cloud conversations
新建云端分支对话|New cloud thread
搜索对话…|Search conversations…
清空搜索|Clear search
没有匹配的云端对话|No matching cloud conversations
还没有其他云端分支对话|No other cloud threads yet
确认删除此对话？|Delete this conversation?
加载更多对话|Load more conversations
加载失败，点击重试|Failed to load, click to retry
展开左侧对话列表|Open sidebar conversation list
切换到第二栏侧边栏方式|Switch to left sidebar list
切换为顶部下拉方式|Switch to top dropdown switcher
返回会话列表|Back to conversations
Arko 对话|Arko conversations
对话切换方式|Conversation switcher style
Arko 对话切换方式|Arko conversation switcher style
顶部下拉|Top dropdown
第二栏侧边栏|Left sidebar
顶部下拉（默认）：点击对话顶部中间标题展开全部对话，与原 DSH 一致|Top dropdown (default): click the centered conversation title to browse all conversations, matching native DSH
第二栏侧边栏：与团队对话一致，在左侧第二栏展示 Arko 全部对话列表|Left sidebar: displays Arko conversations in the second column, matching Team conversations
服务端授权已立即失效，但未能自动清理本机配置文件中的 jotmo 条目，请重试清理或手动移除。|Server authorization was revoked immediately, but the local jotmo config entry could not be cleaned up automatically. Retry cleanup or remove it manually.
重试清理本地配置|Retry local config cleanup
已清理本机配置文件中的失效授权。|Cleaned up the revoked authorization from your local config file.
暂时无法重试本机配置清理，请检查文件权限后再试。|Could not retry local config cleanup right now. Check file permissions and try again.
未知应用|Unknown app
WorkBuddy 已连接|WorkBuddy connected
点击查看授权记录|Click to view authorization records
该密钥不属于当前即我客户端管理的专属连接，请在开发者控制台手动管理|This key is not managed by this Arkme client. Manage it in the Developer Console.
云端网页版不支持自动写入本机客户端配置，请改用手动配置方式|Cloud web mode cannot write local client configs automatically. Use the manual setup instructions instead.
在终端运行以下命令添加，再在 Claude Code 中输入 /mcp 选择 jotmo 走浏览器授权：|Run the command below in your terminal, then enter /mcp in Claude Code and select jotmo to authorize in your browser:
已归档|Archived
已归档分类|Archive category
已归档快记|Archived notes
已归档快记列表|Archived notes list
已归档快记操作|Archived note actions
暂无已归档快记|No archived notes
暂无已归档主题|No archived topics
归档|Archive
取消归档|Unarchive
取消归档中…|Unarchiving…
已取消归档，快记已回到主题|Unarchived. The note is back in its topic
归档于 {v0}|Archived on {v0}
记录于 {v0}|Recorded on {v0}
「{v0}」中已归档的快记|Archived notes in "{v0}"
{v0} 条快记|{v0} notes
隐私主题，暂不支持在此查看已归档快记|Private topic; archived notes cannot be viewed here
查看「{v0}」的已归档快记|View archived notes in "{v0}"
返回已归档快记主题列表|Back to archived note topics
刷新已归档快记|Refresh archived notes
关闭已归档快记|Close archived notes
调整已归档快记面板宽度|Resize archived notes panel
这条快记暂不能归档|This note cannot be archived right now
这条快记暂不能取消归档|This note cannot be unarchived right now
操作未确认，请刷新当前状态后重试|Action not confirmed. Refresh and try again
网络不可用，请稍后重试|Network unavailable. Please try again later
归档失败，请重试|Failed to archive. Please try again
取消归档失败，请重试|Failed to unarchive. Please try again
在主题内右键快记选择「归档」后，快记会保存在这里，可随时恢复到原主题。|Right-click a note in a topic and select Archive to store it here. You can restore it anytime.
在主题内右键单条快记选择「归档」后，会按所属主题整理在这里。|Right-click a note in a topic and select Archive to organize it here by topic.
已归档长文详情|Archived long article
原文已修改 · 查看未定位标记|Original text changed · View unlocated highlights
原文已修改 · {v0} 处未定位标记|Original text changed · {v0} unlocated highlights
查看未定位标记|View unlocated highlights
{v0} 处未定位标记|{v0} unlocated highlights
展开未定位标记|Expand unlocated highlights
收起未定位标记|Collapse unlocated highlights
未定位标记|Unlocated highlights
当前展示未包含完整原文，标记暂未定位|Full text is not shown here; highlight position unavailable
原文已修改，标记未定位|Original text changed; highlight position unavailable
原文已修改，定位已失效|Original text changed; position outdated
当前主题已不可查看|This topic is no longer viewable
当前内容已不可查看|This content is no longer viewable
隐私锁主题不能在 Arkme 插件中查看|Private-locked topics cannot be viewed in the Arkme plugin
隐私锁保护的内容暂不支持此操作|This action is not supported on privacy-locked content
已归档主题内的快记暂不能单独归档|Notes inside an archived topic cannot be archived individually
仅支持个人主题已归档快记|Only archived notes inside personal topics are supported
仅支持个人主题内的快记归档|Only notes inside personal topics can be archived
开启 DeepSeek Harness 本机引擎|Enable DeepSeek Harness local engine
首次使用本机能力需按需下载 DeepSeek Harness 运行时，启动后即可在 Arko 中直接操作这台电脑。|Download the DeepSeek Harness runtime on demand for first-time local access, then work directly on this computer in Arko.
下载并启动 Harness 引擎以使用扩展市集|Download & start Harness engine for Marketplace
扩展市集、桌面小程序与 Cordis 创造模式运行在 DeepSeek Harness 本机引擎中；首次点击即可按需下载并启动。|Extensions Marketplace, desktop MiniApps, and Cordis Create mode run on the DeepSeek Harness local engine. Click below to download and start on demand.
下载并启动 Harness 引擎以打开小程序|Download & start Harness engine for MiniApps
桌面小程序依赖 DeepSeek Harness 本机引擎运行；下载并启动后即可立即使用。|Desktop MiniApps run on the DeepSeek Harness local engine. Download and start it to continue.
开启 DeepSeek Harness 本机工作台|Enable DeepSeek Harness local workspace
首次安装仅加载即我核心组件以实现秒开体验；点击下方按钮即可按需下载并启动本机引擎。|First install loads only Arkme core for instant launch. Click below to download and start the local engine on demand.
正在下载 DeepSeek Harness 运行时… {v0}%|Downloading DeepSeek Harness runtime… {v0}%
正在校验运行时文件完整性…|Verifying runtime package integrity…
正在安装 DeepSeek Harness 运行环境…|Installing DeepSeek Harness runtime…
先用云端 Arko|Use Cloud Arko for now
正在下载 DeepSeek Harness 引擎…|Downloading DeepSeek Harness engine…
正在安装并准备本机引擎…|Installing and preparing local engine…
本机电脑引擎（DSH）下载或安装失败|Failed to download or install local engine (DSH)
约 {v0}|~{v0}
首次按需安装完成后将自动启动本机引擎，并在就绪后自动切入工作台。|Once on-demand installation completes, the local engine will start automatically and enter the workspace.
DeepSeek Harness 运行时下载或完整性校验未完成，已保留即我主程序正常运行，请检查网络后重试。|The DeepSeek Harness runtime download or verification did not finish. The main Arkme app stays unaffected—check your network and retry.
本机文件与终端|Local files & terminal
读写本地项目目录，执行命令行与自动化脚本|Read/write local project folders and run shell commands or scripts
扩展市集与小程序|Marketplace & MiniApps
安装运行桌面小程序与 Cordis 创造模式扩展|Install and run desktop MiniApps and Cordis Create extensions
安装后自动预热|Auto-warm once installed
仅首次按需下载，装好后每次启动自动后台预热|Downloaded only once on demand; warms up automatically on future launches
即将完成|Almost done
1. 下载运行时|1. Download runtime
2. 完整性校验|2. Verify integrity
3. 安装并启动|3. Install & start
可随时切回云端 Arko 或聊天，下载与安装会在后台继续，完成后自动就绪。|You can switch back to Cloud Arko or chats anytime—download and setup continue in the background.
下载并启动 Harness 引擎|Download & start Harness engine
取消下载|Cancel download
重新下载并启动|Retry download & start
未安装 · 点击开启|Not installed · Click to enable
下载中 {v0}%|Downloading {v0}%
安装中|Installing
下载失败|Download failed
首次使用需按需下载并启动 DeepSeek Harness 引擎|First-time use downloads and starts the DeepSeek Harness engine on demand
本机 dsh 未安装 · 点击开启|Local DSH not installed · Click to enable
本机 dsh 下载中 {v0}%|Downloading local DSH {v0}%
本机 dsh 安装中…|Installing local DSH…
本机 dsh 下载失败 · 点击重试|Local DSH download failed · Click to retry
（约 {v0}）| (~{v0})
尚未安装 · 首次使用本机能力或扩展市集时按需下载{v0}，安装后自动后台预热|Not installed · Downloads on demand when using local tools or Marketplace{v0}; auto-warms once installed
正在下载 DeepSeek Harness 运行时… {v0}%（不影响云端 Arko 与聊天）|Downloading DeepSeek Harness runtime… {v0}% (Cloud Arko and chats remain available)
正在校验运行时完整性…|Verifying runtime integrity…
下载或安装失败 · 不影响云端 Arko 与聊天，可随时重试|Download or install failed · Cloud Arko and chats remain available; retry anytime
安装 DeepSeek Harness 后生效：开启后在桌面端首屏渲染完成约 2 秒后自动后台预热；关闭后仅按需启动|Takes effect once DeepSeek Harness is installed: auto-warms ~2s after first paint when enabled, or starts only on demand when off
重新下载并启动本机电脑引擎|Retry downloading & starting local engine
下载并启动本机电脑引擎|Download & start local computer engine
按需下载 DeepSeek Harness 运行时并启动，开启本机文件、终端与扩展市集能力|Download and start DeepSeek Harness on demand for local files, terminal, and Marketplace
正在准备下载本机电脑引擎…|Preparing local engine download…
中止当前 DeepSeek Harness 下载，后续随时可重新开启|Stop the current DeepSeek Harness download; you can enable it again anytime
打开桌面小程序需要使用即我桌面端|Opening desktop MiniApps requires the Arkme desktop app
打开本机小程序需要先下载并启动本机电脑引擎（DeepSeek Harness）|Opening local MiniApps requires downloading and starting the local engine (DeepSeek Harness)
下载并启动引擎|Download & start engine
查看详情|View details
正在下载本机电脑引擎（{v0}%），完成后即可打开小程序|Downloading local engine ({v0}%). You can open the MiniApp once ready.
正在安装本机电脑引擎，完成后即可打开小程序…|Installing local engine. You can open the MiniApp once ready…
本机电脑引擎尚未启动，启动后即可打开该小程序|Local engine is not running yet. Start it to open this MiniApp.
立即启动|Start now
本机电脑引擎正在启动，完成后即可打开小程序…|Local engine is starting. You can open the MiniApp once ready…
本机电脑引擎未就绪，请查看并修复后再打开小程序|Local engine is not ready. Inspect and repair it before opening MiniApps.
查看并修复|Inspect & repair
不影响日常使用：Arko 云端主对话、分支对话、所有群私聊、发给自己、录音与日程均可正常使用。|Daily workflows are unaffected: Cloud Arko, threads, group & direct chats, Note to Self, recordings, and calendar stay available.
桌面截图问 DSH 需要使用即我桌面端|Sending screenshots to DSH requires the Arkme desktop app
本机电脑引擎（DeepSeek Harness）启动超时，请切换到工作台查看状态后重试|Local engine (DeepSeek Harness) timed out while starting. Open the workspace to check status and retry
本机电脑引擎（DSH）界面尚未挂载完成，请稍后重试|Local engine (DSH) surface is still loading. Please try again shortly
已保留你的截图（{v0}），完成本机引擎准备后将自动填入 DSH 输入框。|Your screenshot ({v0}) is saved and will be attached to the DSH composer automatically once the local engine is ready.
取消保留|Discard
下载并启动本机引擎后，将自动打开项目目录选择器。|The project directory picker will open automatically once the local engine is downloaded and started.
即我豆|Jiwo Beans
豆|Beans
账单明细|Ledger
充值 AI 额度|Recharge AI Quota
充值即我豆|Top up Jiwo Beans
即我豆账单明细|Jiwo Beans Ledger
‹ 返回充值 AI 额度|‹ Back to AI Quota Recharge
即我豆余额|Jiwo Beans Balance
AI 额度充值档位|AI Quota Recharge Tiers
选择充值档位|Select Recharge Tier
正在加载充值档位…|Loading recharge tiers…
当前暂无可用的充值档位|No recharge tiers available right now
正在充值…|Recharging…
即我豆不足（差 {v0} 豆），去充值|Insufficient Beans ({v0} short), top up
使用 {v0} 即我豆充值 {v1}|Use {v0} Jiwo Beans for {v1}
即我豆充值档位|Jiwo Beans Top-up Tiers
微信扫码支付|WeChat QR Pay
支付宝网页支付|Alipay Web Pay
正在创建订单…|Creating order…
返回继续充值 AI 额度|Back to AI Quota Recharge
该笔充值订单已退款或撤销|This top-up order was refunded or revoked
二维码生成失败，请重新生成支付订单|Failed to render QR code, please regenerate
支付宝收银台已在浏览器中打开，支付完成后将自动到账|Alipay checkout opened in browser; balance updates automatically after payment
支付订单已过期或关闭|Payment order expired or closed
返回选择档位|Back to tiers
账单类型筛选|Ledger filter
暂无即我豆记录|No Jiwo Beans records yet
余额|Balance
即我豆余额：{v0}|Jiwo Beans Balance: {v0}
即我豆充值|Jiwo Beans Top-up
额度充值退回|AI Quota Refund
充值退款扣回|Refund Clawback
系统调整|System Adjustment
微信支付|WeChat Pay
支付宝|Alipay
消费|Spent
充值成功，已增加 {v0}（消耗 {v1} 即我豆）|Recharged: +{v0} ({v1} Jiwo Beans spent)
充值成功，{v0} 即我豆已到账|Top-up complete: {v0} Jiwo Beans credited
剩余支付时间：{v0}|Time remaining: {v0}
我已完成支付，刷新状态|I have paid — check status
重新检查状态|Check status again
继续其他操作|Continue
AI 额度仍在到账中，可点击下方按钮刷新状态。|AI quota delivery is still in progress. Click below to refresh status.
AI 额度到账中，请稍候…|Delivering AI quota, please wait…
充值未完成，已自动退回 {v0} 即我豆|Recharge incomplete; {v0} Jiwo Beans refunded automatically
确认充值 AI 额度|Confirm AI Quota Recharge
将使用 {v0} 即我豆为 AI 额度充值 {v1}，到账后永久有效且不可退回即我豆。|Use {v0} Jiwo Beans to recharge {v1} of AI quota. Credited points never expire and cannot be refunded back to Jiwo Beans.
确认充值|Confirm Recharge
Apple 支付|Apple Pay
服务暂时异常，请稍后重试|Service temporarily unavailable. Please try again later.
网络连接异常，请稍后重试|Network error. Please try again later.
即我豆余额不足，请先充值|Not enough Jiwo Beans. Please top up first.
当前档位暂不可用，请刷新后重选|This package is currently unavailable. Please refresh and choose again.
未找到对应订单，请刷新后重试|Order not found. Please refresh and try again.
订单已关闭或过期，请重新发起|This order has expired or closed. Please start again.
订单状态已变更，请重新发起|Order status changed. Please start again.
支付校验未通过，请稍后重试|Payment verification failed. Please try again later.
操作未能完成，请刷新后重试|Action could not be completed. Please refresh and try again.
支付结果确认中，请稍候|Confirming payment. Please wait.
订单正在处理中，请稍候重试|Order is being processed. Please wait and try again.
账号已切换，请重新读取即我豆余额|Account changed. Please reload your Jiwo Beans balance.
操作暂时失败，请稍后重试|Something went wrong. Please try again later.
关闭弹窗|Close dialog
请求过于频繁，请稍候再试|Too many requests. Please wait a moment and try again.
请先登录即我后再试|Please sign in to Arkme and try again.
当前账号暂不可用，请检查账号状态后重试|This account is currently unavailable. Please check your account status and try again.
AI 额度读取失败，请点击刷新重试|Failed to load AI quota. Click Refresh to retry.
充值入账|Top-up
操作足迹|Activity footprint
时间轴范围筛选|Timeline scope filter
我的主线|My mainline
全部动态|All activity
同步并行动作|Parallel actions
场景|Scene
角色|Participants
情绪|Mood
当天没有属于你的主线事件，可切换到“全部动态”查看旁观记录|No personal mainline events for this day; switch to "All activity" to view bystander records
全景|Overview
日回顾全景内容|Day review overview content
生成设置|Settings
已自定义|Custom
切换模型|Switch model
复制 Markdown|Copy Markdown
已复制|Copied
复制失败|Copy failed
问 Arko|Ask Arko
转安排|Add to schedule
昨日回顾|Yesterday's review
前一天|Previous day
后一天|Next day
前一天 (←)|Previous day (←)
后一天 (→)|Next day (→)
昨天|Yesterday
日期快捷切换|Quick date switch
已有全数据日回顾|Full-data day review ready
日回顾生成中|Generating day review
数字：个人记录数 · 圆点：录音、对话等活动 · ✦：已有日回顾|Numbers: personal records · Dots: recordings, chats & activity · ✦: day review ready
请结合我 {v0} 的全数据日回顾，帮我进一步梳理重点或安排后续跟进：|Based on my full-data day review for {v0}, please help me organize priorities or follow-ups:
请结合我 {v0} {v1} 的这条经历「{v2}」帮我继续拆解或跟进：|Based on my {v0} {v1} event "{v2}", please help me break down or follow up:
一键综合录音、通话、快记、对话与跨端操作足迹，生成当天的日总结和时间轴。|Generate a unified daily summary and timeline from recordings, calls, notes, chats, and cross-app activity in one click.
每条内容都可以打开原始出处，也可以直接追问 Arko 或转为安排。|Every item links back to its original source, and can be sent to Arko or turned into an arrangement.
充电盒 Wi-Fi 自动同步|Case Wi-Fi auto-sync
手机蓝牙同步|Phone Bluetooth sync
音频大小|Audio size
录音电量|Recording battery
录音结束剩余空间|Free space at end
录音结束状态|Recording end status
本次连续录音|Continuous recording
截至本段连续录音|Continuous recording (so far)
开始 {pct}%|Start {pct}%
结束 {pct}%|End {pct}%
低电量|Low battery
放回充电盒结束|Ended on dock
已暂停结束|Paused
低电量自动结束|Stopped (low battery)
存储已满自动结束|Stopped (storage full)
手机蓝牙同步片段|Bluetooth sync clip
该片段通过手机蓝牙同步，不含完整设备电量与剩余空间记录。|Synced via Bluetooth; full battery and storage snapshots are available via charging-case sync.
PC 端手动导入|PC manual import
PC 端麦克风直录|PC direct mic recording
手机端麦克风直录|Mobile direct mic recording
手机端手动导入|Mobile manual import
历史同步通道|Legacy sync channel
硬件身份已校验|Verified hardware
客户端上报来源|Client-reported source
历史记录推断|Inferred from legacy record
录音来源|Recording source
来源：{v0} · {v1}|Source: {v0} · {v1}
来源：{v0}|Source: {v0}
备注：{v0}|Note: {v0}
文件：{v0}|File: {v0}
包含文件：{v0}{v1}|Includes files: {v0}{v1}
 等共 {v0} 个| and {v0} total
当天录音段数：{v0} 段|{v0} segments today
硬件|Hardware
电脑|Computer
手机|Phone
PC导入|PC Import
手机导入|Mobile Import
手动上传|Manual Upload
PC 手动上传|PC Manual Upload
手机手动导入|Mobile Manual Import
历史|Legacy
吊坠 {v0}|Pendant {v0}
录音吊坠|Audio Pendant
吊坠 · {v0}|Pendant · {v0}
录音硬件|Recording Hardware
电脑麦克风|Computer Mic
手机麦克风|Phone Mic
客户端录音|Client Recording
当天录音来源：{v0}，点击查看音频文件|Recording source: {v0}. Click to view audio files
录音来源：{v0}|Recording source: {v0}
录音来源操作|Recording source actions
显示全部来源|Show all sources
仅看此来源|Only this source
隐藏此来源|Hide this source
查看音频文件|View audio files
录音设备来源图例与筛选|Recording source legend and filter
点击显示或隐藏此来源|Click to show or hide this source
取消仅看 {v0}|Show all instead of only {v0}
仅看 {v0}|Only {v0}
恢复显示全部来源|Restore all sources
仅看|Only
还有 {v0} 个录音来源|{v0} more recording sources
更多录音来源|More recording sources
已隐藏 {v0} 个来源|{v0} hidden
按设备来源筛选失败，请稍后重试|Failed to filter by source. Please try again.
按设备来源筛选失败：{v0}|Failed to filter by source: {v0}
所选设备来源暂无转写|No transcripts for the selected sources
另有 {v0} 条匹配在已隐藏的来源中|{v0} more matches in hidden sources
显示全部|Show all
切换至 {v0}|Switched to {v0}
已按设备来源筛选，隐藏了 {v0} 个文件|Filtered by source ({v0} files hidden)
当前内容基于当天全部录音生成|Generated from all recordings of this day
来源备注（可选）|Source note (optional)
已绑定来源备注：{v0}|Source note: {v0}
筛选中…|Filtering…
已自动恢复全部设备来源以定位原文|Restored all recording sources to locate transcript
如：Zoom 会议、飞书录音、外部录音笔（可留空）|e.g. Zoom meeting, Feishu audio, external recorder (optional)
最多 {v0} 个字符，不能包含控制字符|At most {v0} characters; control characters are not allowed
按设备来源筛选失败，请重试或恢复全部来源后再导出|Failed to filter by source. Retry or restore all sources before exporting.
正在筛选设备来源，请稍后重试|Filtering by source. Please try again in a moment.
（已隐藏）| (hidden)
（当前已隐藏）| (currently hidden)
刷新来源筛选结果失败：{v0}|Failed to refresh filtered results: {v0}
已加载部分中另有 {v0} 条匹配在已隐藏的来源中|{v0} more matches in hidden sources (loaded pages)
其他已隐藏来源中可能包含更多匹配|More matches may exist in hidden sources
清除来源备注|Clear source note
来源备注格式无效，请修改后再导入|Invalid source note format; please edit before importing
隐藏来源标识|Hide source indicators
显示来源标识|Show source indicators
隐藏来源|Hide sources
隐藏页面中的录音来源标识|Hide recording source indicators on this page
<1秒|<1s
{v0}小时|{v0}h
{v0}小时{v1}分|{v0}h {v1}m
在线|Online
今日活跃|Alerts on
可收通知|Alerts on
今日活跃 · 可收通知|Active today · Alerts on
标为已读|Mark as read
将{actor}的表态标为已读|Mark reaction from {actor} as read
已读当前 {count} 条|Mark {count} loaded as read
清空所有会话表态（共 {count} 条）|Clear all chat reactions ({count})
清空已加载的全部表态（{count} 条）|Clear all loaded reactions ({count})
确认清空 {sources} 个会话的 {count} 条表态？|Clear {count} reactions across {sources} chats?
确认清空|Clear all
已清空 {count} 条表态提醒|Cleared {count} reaction reminders
已将当前会话表态标为已读|Marked reactions in this chat as read
表态全部已读（{count}）|Mark all reactions as read ({count})
表态标为已读（当前 {count} 条）|Mark {count} loaded reactions as read
表态标记已读失败，请重试|Failed to mark reactions as read. Please try again.
已读 {done} 条，另有 {failed} 条标记失败，请重试|Marked {done} as read; {failed} failed. Please try again.
待识别|Pending
额度不足已暂停|Paused (quota exhausted)
同步中|Syncing
处理中 · {v0}%|Processing · {v0}%
处理进度 {v0}%|Processing {v0}%
转写持续更新中，正在同步最新内容…|Transcript is still updating, syncing latest…
转写持续更新中，请稍后刷新|Transcript is still updating. Refresh in a moment.
选择本地设备|Select local device
等待连接设备|Waiting for device
充电盒|Charging case
个在仓吊坠|docked pendants
在仓吊坠|Docked pendants
充电盒概览|Charging case overview
在仓吊坠列表|Docked pendants list
充电盒与吊坠详情|Charging case & pendants details
连接本地设备|Connect local device
通过 USB 连接充电盒或录音器|Connect a charging case or recorder via USB
通过 USB 连接充电盒（含在仓吊坠）或录音器，再点击右上方“查找设备”。|Connect a charging case (with docked pendants) or recorder via USB, then click "Find devices".
插入充电盒或录音器后，点击“查找设备”。|Plug in a charging case or recorder, then click "Find devices".
生产环境|Production
测试环境|Test
环境待核对|Environment pending
USB 已连接|USB connected
启动确认中|Confirming boot
当前版本|Current version
刷新状态|Refresh status
正在刷新…|Refreshing…
导出诊断|Export diagnostics
正在导出…|Exporting…
电量与供电|Power & battery
存储卡|SD card
网络与同步|Network & sync
USB 固件升级|USB firmware upgrade
一键升级至最新固件|Upgrade to latest firmware
一键升级在仓吊坠|Upgrade docked pendants
正在升级…|Upgrading…
升级进行中，请勿拔出 USB 数据线或断开电源|Upgrade in progress — do not unplug USB or disconnect power
固件升级进度|Firmware upgrade progress
已导出充电盒脱敏诊断文件|Exported sanitized case diagnostics
吊坠|Pendant
恢复模式|Recovery mode
已是最新|Up to date
可升级|Upgrade available
早期工程版本|Early engineering build
暂未升级|Not upgraded yet
待重新核对|Needs re-check
充电盒已是最新，部分在仓吊坠暂不可升级或待核对|Charging case is up to date; some docked pendants cannot be upgraded or need re-check
充电盒已是最新版本，但部分在仓吊坠暂未满足升级条件或处于恢复模式，请查看在仓吊坠列表。|The charging case is up to date, but some docked pendants are not yet eligible or are in recovery mode. Check the docked pendants list.
请通过即我手机 App 更新充电盒|Update charging case in the Arkme mobile app
当前充电盒启用了硬件安全保护，请打开即我手机 App 通过蓝牙完成固件更新。|Hardware security protection is enabled on this charging case. Please update its firmware over Bluetooth in the Arkme mobile app.
未检测到存储卡，请确认存储卡已插紧|No SD card detected. Make sure the SD card is firmly inserted.
存储卡当前处于只读保护状态，建议检查或更换|The SD card is read-only. Please inspect or replace it.
存储卡尚未格式化，请在手机端检查存储状态|The SD card is not formatted. Check storage status in the mobile app.
吊坠正忙，稍后刷新即可|Pendant is busy; refresh shortly
触点连接不稳定，请重新放好后刷新|Contact unstable; reseat the pendant and refresh
需先在手机端完成访问授权|Authorize access in the mobile app first
访问授权未通过，请在手机端核对归属|Access authorization failed; check ownership in the mobile app
存储卡异常，请先检查充电盒存储卡|SD card issue; check the charging case SD card first
待重新读取|Pending re-read
USB 供电正常|USB power connected
初始化中|Initializing
正在读取存储卡，稍后刷新即可|Reading SD card; refresh shortly
未检测到|Not detected
只读保护|Read-only
未格式化|Unformatted
充电盒已是最新正式版，无需更新。|The charging case is already on the latest official firmware.
重新连接|Reconnect
正在连接…|Connecting…
已保存网络|Wi-Fi saved
可用空间正常|Healthy free space
核验下载|Verify & download
写入充电盒|Flash case
重启确认|Reboot confirm
完成核验|Final check
充电盒已升级至最新官方正式版并核验通过。|The charging case has been upgraded to the latest official firmware and verified.
未放入吊坠|Empty slot
运行环境|Environment
电池电量|Battery
暂无在仓吊坠|No docked pendants
放入充电盒后点击刷新|Dock a pendant and refresh
暂未读取|Not read
暂未读取详情|Details withheld
暂未读取在仓吊坠|Docked pendants withheld
请先核对环境或账号后刷新|Verify environment or account, then refresh
正在扫描吊坠|Scanning pendants
正在扫描在仓吊坠|Scanning docked pendants
请稍后点击刷新|Refresh in a moment
上次扫描未完成|Previous scan incomplete
重新连接后点击刷新|Reconnect and refresh
扫描中|Scanning
待复核|Pending check
扫描未完成|Scan incomplete
等待扫描完成|Waiting for scan
待充电盒完成确认|Waiting for case boot confirm
校验通过后显示供电状态|Power status shown after verification
校验通过后显示存储卡状态|SD card status shown after verification
校验通过后显示网络与同步状态|Network & sync status shown after verification
当前运行环境不一致，已拦截操作|Environment mismatch — actions blocked
当前账号暂不可管理该充电盒|Account not authorized for this charging case
暂未完成设备核验|Device verification incomplete
当前充电盒与登录环境不一致，出于隔离保护未读取在仓吊坠。请切换至对应环境后点击「刷新状态」。|This charging case is on a different environment. Docked pendants are withheld for isolation; switch environments and click "Refresh status".
当前充电盒未通过账号归属校验，出于隐私保护未读取在仓吊坠。请核对登录账号或绑定状态后点击「刷新状态」。|Ownership verification failed for this account. Docked pendants are withheld for privacy; check your account or binding and click "Refresh status".
暂未完成设备核验，尚未读取在仓吊坠状态。请核对网络与连接后点击「刷新状态」。|Device verification did not complete, so docked pendants were not read. Check network and USB connection, then click "Refresh status".
充电盒已是最新，正在扫描在仓吊坠|Charging case is up to date; scanning docked pendants
充电盒已是最新，上次在仓扫描未完成|Charging case is up to date; previous pendant scan was incomplete
充电盒正在完成槽位扫描，请保持吊坠在仓并稍后点击「刷新状态」获取完整吊坠状态。|The charging case is still scanning its slots. Keep pendants docked and click "Refresh status" shortly.
上次连接时充电盒尚未完成在仓吊坠扫描，请重新连接 USB 后点击「刷新状态」。|The charging case had not finished scanning docked pendants during the last session. Reconnect USB and click "Refresh status".
充电盒正在扫描在仓吊坠，请保持吊坠放好并稍后点击「刷新状态」。|The charging case is scanning docked pendants. Keep them seated and click "Refresh status" shortly.
上次连接时在仓吊坠扫描尚未完成，请重新连接 USB 后点击「刷新状态」。|The previous docked-pendant scan was incomplete. Reconnect USB and click "Refresh status".
充电盒仍在扫描其余槽位，请稍后点击「刷新状态」查看完整在仓吊坠。|The charging case is still scanning the remaining slot. Click "Refresh status" shortly for the full list.
上次连接时其余槽位尚未完成扫描，请重新连接 USB 后点击「刷新状态」。|The remaining slot had not finished scanning during the last session. Reconnect USB and click "Refresh status".
当前固件未提供电量信息|Battery info not provided by this firmware
供电方式未上报|Power source not reported
可用空间|Free space
固件|Firmware
固件更新|Firmware update
设备状态|Device status
空槽位|Empty slot
在仓|Docked
扫描中…|Scanning…
槽位未供电|Slot unpowered
未检测|Not checked
充电盒当前未给槽位供电（如电量过低），暂时无法检测在仓吊坠，接通电源后点击「刷新状态」。|The charging case is not powering its slots (for example, low battery), so docked pendants cannot be detected. Connect power and click "Refresh status".
硬件安全保护下，电脑端仅可读取设备身份；存储卡、网络与在仓吊坠请在即我手机 App 中查看。|With hardware protection on, the desktop can only read device identity. Check storage, network and docked pendants in the Jotmo mobile app.
上次连接时的数据|From last connection
连接后显示网络与同步状态|Network and sync status appear after connecting
上次连接的网络|Network at last connection
充电盒未连接，重新连接 USB 后即可一键升级。|The charging case is disconnected. Reconnect USB to upgrade.
升级中，请勿拔线|Upgrading — keep USB connected
正在升级在仓吊坠|Upgrading docked pendants
正在升级至最新正式版|Upgrading to the latest release
正在自动完成固件升级与核验，完成前请保持 USB 连接与供电。|Upgrading and verifying firmware automatically. Keep USB and power connected until it finishes.
设备维护|Maintenance
设备诊断|Diagnostics
导出脱敏运行状态与日志，用于问题排查|Export sanitized status summary for support
可更新|Update
吊坠可更新|Pendant update
有新固件|Update available
跳转到固件更新|Jump to firmware update
充电盒已是最新，槽位未供电暂未核对吊坠|Charging case is up to date; slots are unpowered so pendants were not checked
充电盒已是最新正式版。当前槽位未供电，接通电源后点击「刷新状态」即可核对在仓吊坠。|The charging case is on the latest release. Connect power to restore slot power, then click "Refresh status" to check docked pendants.
执行|Run
思考|Think
自动|Auto
云电脑|Cloud PC
快速|Fast
深度思考|Deep
执行模式|Execution mode
思考快慢|Thinking speed
选择执行模式|Choose execution mode
选择思考速度|Choose thinking speed
完整对话 ↗|Full chat ↗
关闭对话弹窗|Close conversation dialog
关闭对话动态提示|Dismiss conversation status
播放原音|Play audio
跳至该段|Jump to segment
查看文件|View files
已完成 · 暂无可展示转写|Completed · No transcript available yet
新录音已转写完成|New recording transcribed
有新录音在当前来源筛选中隐藏|New recording hidden by origin filter
关闭提示|Dismiss notice
该录音片段暂不可播放|This recording clip is not playable
该录音片段已更新或暂不可播放|This recording clip was updated or is not playable
查看全部本机缓存|View all local cache
已存本机，联网后同步|Saved locally · will sync online
离线时无法加载主题列表|Unable to load topics while offline
Arko 随身快捷窗|Arko Quick Window
{v0} 随身快捷窗|{v0} Quick Window
支持图片|Supports images
仅文本|Text only
切换支持图片的模型|Switch to a vision model
关闭错误提示|Dismiss error
恢复 Arko 会话失败：{v0}|Failed to restore Arko session: {v0}
读取待发送消息失败：{v0}|Failed to load pending message: {v0}
放弃待发送消息失败：{v0}|Failed to discard pending message: {v0}
加载模型目录失败：{v0}|Failed to load model catalog: {v0}
发送消息失败：{v0}|Failed to send message: {v0}
新建 Arko 对话失败：{v0}|Failed to start a new Arko conversation: {v0}
创建分支对话失败：{v0}|Failed to create branch conversation: {v0}
向远程电脑派发任务失败：{v0}|Failed to dispatch task to remote computer: {v0}
向本机电脑派发任务失败：{v0}|Failed to dispatch task to this computer: {v0}
{v0}：{v1}（点击重试）|{v0}: {v1} (Click to retry)
当前请求较多，请稍后重试|Too many requests right now, please try again shortly
网络连接失败，请稍后重试|Network connection failed, please try again shortly
请求已取消，请重试|Request was cancelled, please try again
添加文件|Add file
添加 Arko 文件|Add Arko file
正在准备附件…|Preparing attachment…
文件准备失败，请重试|Failed to prepare file, please retry
文件暂不可用|File unavailable
文件附件|File attachment
消息附件|Message attachments
预览文件：{v0}|Preview file: {v0}
文件为空或超过 100 MiB 限制|File is empty or exceeds the 100 MiB limit
单条消息最多附加 1 个文件，已选择第一个文件|Only 1 file can be attached per message; selected the first file
单条消息支持「最多 9 张图片」或「1 个文件」，已优先添加图片，文件请另发一条|Each message supports up to 9 images or 1 file; images were added first—please send files separately
暂不支持该文件类型（支持 PDF/Word/Excel/PPT/TXT/MD/CSV/JSON/ZIP/音视频）|Unsupported file type (supports PDF, Word, Excel, PPT, TXT, MD, CSV, JSON, ZIP, audio, and video)
正在加载文件…|Loading file…
文件加载失败，点击重试|Failed to load file, click to retry
电脑直连模式暂不支持发送图片或文件，请切换回云端模式或移除附件|Direct desktop mode does not support images or files yet; switch back to cloud mode or remove attachments
图片为空或超过 20 MiB 限制|Image is empty or exceeds the 20 MiB limit
`.trim().split('\n').map(line => { const index = line.indexOf('|'); return [line.slice(0, index), line.slice(index + 1)] }))
