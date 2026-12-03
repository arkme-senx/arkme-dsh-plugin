# 桌面通用设置与录音上传目录 v1

> 最新编辑时间：2026-12-03 10:26 (UTC-08:00)

## 产品决定与已退役行为
- 语言、显示时区属于本机偏好，选择成功后立即持久保存，重启、更新、localhost 端口变化不能重置；不增加保存按钮。
- “跟随系统”保存为 system，不能固化成当时的系统时区；显示时区不改变录音实际时间戳。
- 录音上传记住最近一次成功选中文件所在的目录，下一次以及重启后继续使用；取消选择不能覆盖。
- 目录按桌面账号容器隔离；语言、时区为应用级本机偏好。不上传目录到服务端。
- 不重新引入“录音结束时间不能晚于当前时间”，见插件 recording-import-time.md。

## 契约与源码
- 配套仓：arkme-dsh-client 与 arkme-dsh-plugin，必须一起发布才能完整支持旧宿主升级。
- 宿主 desktop-presentation-preferences.ts 是 desktop-preferences.json 的唯一运行时写入者，合并保留 dshLazyStartup；原子写入、文件同步成功后才回应。
- preload 同步读取并预置原有 localStorage 键，再运行插件；桥 arkmeDesktop.presentationPreferences version=1，current 为启动快照，read() 同步读取本机最新值，set({locale?,displayTimeZone?}) 返回 {ok,value?}。
- 仅授权主窗口主 frame 可写，辅助窗口同源主 frame 可读；禁止任意 origin / 子 frame 调用。桥不接受目录、任意文件路径或 DSH 配置。
- 插件保持原语言/时区 owner；本机保存失败不改变选中值，并在通用设置显示错误。旧宿主与纯 Web 继续使用浏览器原有存储，不能宣称旧宿主也修好跨端口重启。
- 宿主 recording-picker-location.ts 保存账号目录下 recording-picker-location.json；仅 native 处理绝对路径，不向 renderer 暴露目录。
- 原生录音 chooser 的 defaultPath 来自上述目录，保留多选、文件类型、MAS 文件 bookmark 与账号有效性校验。Web 使用稳定 picker id=arkme-recording-import。
- 已删除或卸载的目录回退到最近可用父目录；无有效记录走系统默认。保存失败给出明确错误，不假称已记住。
- 损坏或超大偏好文件不阻塞冷启动，同时拒绝覆盖原文件；不默默清空用户设置。

## 实测与评审注意
- localStorage 按端口分区，不能用同一页面 reload 代替完整重启；必须验证不同 localhost origin。
- 首屏需在 renderer 执行前还原，避免语言/时区闪回。其他打开窗口通过 storage 事件跟进。
- 实机只能选择本地合成音频到待导入队列，未获授权不能向正式账号云端导入。
- MAS 目录仅是 chooser hint，不是授权；文件读取仍走所选文件的 security-scoped bookmark。
- macOS 签名/公证与 Windows 签名、Runtime 激活和实际安装验收分别记录，不能用上传完成替代发布完成。

## 本次本地验证
- 2026-12-03：真实账号 Web 3164 实际点击通用设置，选择中文/上海时区、退出重开均保持；隔离持久化故障显示错误并保留旧值。
- 完整 Electron 主进程退出后新进程端口 50989 → 51066，preload 在首屏前还原中文与上海时区。
- 目录重开、取消、账号隔离与父目录回退回归通过；系统选择框的可视定位暂因桌面控制服务超时和辅助访问不可用未验证。

## 跨端验收
- [ ] 选中文/英文、上海/洛杉矶/跟随系统，完整退出后重开（不同端口）保持选择。
- [ ] 立即退出及语言/时区/DSH 偏好交替修改均不互相覆盖；保存失败界面报错且保持旧值。
- [ ] 选音频后再选、重启后再选仍在原目录；取消不覆盖；目录删除回退父目录。
- [ ] 切换账号不继承另一账号的上传目录；窗口关闭/账号切换期间的选择不进入新账号。
- [ ] Web 浏览器兼容降级；原生 chooser 生命周期、重复打开、MAS bookmark、录音跨日计算无回归。

