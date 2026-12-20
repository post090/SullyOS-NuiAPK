# 在自己的设备上构建和部署 SullyOS

只用 Android 可以继续安装 APK。只用电脑也能独立安装 Windows 客户端。两端各自在本机保存资料。**安装和打开应用无需 Worker**。模型调用、搜索等联网能力需要各自的配置，后台定时任务需要自己的主动消息 Worker。

| 你想做什么 | 从这里开始 |
| --- | --- |
| 只装 Android | 下面的「在 GitHub 构建」，保留 Android 选择 |
| 只装 Windows | 运行 Build Windows，不需要 Android 签名 |
| 两端从同一份代码出包 | 在 Build Android APK 中勾选 Windows |
| 电脑用自己的后台 | [自建主代理](#自建主代理)和[让电脑收信](#让电脑收信) |
| 迁移已有资料 | [备份、更新和恢复](#备份更新和恢复) |

## 在 GitHub 构建

在自己的仓库启用 Actions，选择要构建的分支。首次测试可以先跑 Windows。工作流只接受手动启动，推送代码本身不会发包。

1. **只要 Windows**，进入 Actions → Build Windows → Run workflow。完成后从这次运行的 Artifacts 下载 `windows-提交号`，解压到空目录。安装包是 `SullyOS-日期版本-windows-x64.exe`。工作流不需要部署令牌。
2. **要 APK**，先在 Settings → Secrets and variables → Actions 配置仓库 Secret `ANDROID_DEBUG_KEYSTORE_B64`。值为你自己一直使用的标准 Android 调试签名文件的 Base64，工作流使用 Gradle 默认调试签名。不要使用其他人的签名。更换签名无法覆盖原来的安装，切换前先导出完整备份。载入自己已有的调试签名可在仓库根目录用 PowerShell 7 运行下方命令，使用 GitHub CLI 登录自己的账号，先确认 `gh repo view` 显示正确的目标。
3. 选择 Actions → Build Android APK → Run workflow。要一起出包就勾选 Windows。运行成功后到 Releases 打开对应提交的草稿，下载 `app-debug.apk` 和勾选时附加的 Windows 安装包。草稿只有有权限的人可见，不要点 Publish。若其中一端失败，检查各任务的结论，只有 Windows 附加任务完成才算双端交付。

```powershell
gh repo view --json nameWithOwner
$store = Join-Path $HOME '.android/debug.keystore'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($store)) | gh secret set ANDROID_DEBUG_KEYSTORE_B64
```

下载 Windows 归档后在解压目录运行以下检查。`client-revision` 要与运行页的完整提交号一致，摘要要匹配。安装包没有商业代码签名，只安装自己核对过的文件。双端草稿里的文件也可用 GitHub 显示的摘要核对。

```powershell
Get-Content ./client-revision
$hash, $name = (Get-Content ./SHA256SUMS -Raw).Trim() -split '\s+', 2
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $name).Hash -ne $hash) { throw '安装包校验失败' }
```

### 在 Windows 本机构建

使用 x64 Windows、PowerShell 7、Git、Node.js 24.15、pnpm 11、稳定版 Rust MSVC、Visual Studio 2022 Build Tools 的「使用 C++ 的桌面开发」和 Windows SDK。运行时使用 WebView2。安装器在缺少运行时时要联网获取它。参阅 [Tauri 环境要求](https://v2.tauri.app/start/prerequisites/)和 [Windows 安装器](https://v2.tauri.app/distribute/windows-installer/)。

在完整 Git 工作目录运行，不要从源码 ZIP 构建。脚本会安装锁定的前端依赖，检查类型，运行测试，构建网页、Worker、桌宠和本机状态辅助程序，再打包安装器。内存有限时优先用上面的 GitHub 构建。

```powershell
rustup default stable-x86_64-pc-windows-msvc
pwsh -NoProfile -File ./native/windows/build.ps1 -UseLockedCrates
```

成品位于 `windows-output/版本号/`。调试独立分支时保留同一应用标识和 HTTPS 来源，避免 WebView2 切换本地资料目录。不要把个人地址、密钥、备份、Android 工程或真实会话提交到仓库。

## 自建主代理

主代理和主动消息服务用途不同，两个地址不能互填。只用本地功能可跳过本节。主代理能接触你经由它发送的请求，请使用自己控制的实例，确认账户和开销后再部署。

1. 进入仓库根目录，选择自己账号下未被占用的 Worker 名称。以下命令以 `my-sully-proxy` 为例。部署到同名实例会替换代码。
2. 部署后，在设置底部展开「自定义网络代理」，填写返回的 HTTPS 根地址，保存。用搜索或网页读取验证代理。
3. 代理的可用路由见 [README](../README.md)。不要向别人分发自己的代理地址。准备启用 Cloudflare 一键安装时，先确认 `/cf-api` 来自你信任的代码，部署请求会经过这个代理。也可以跳过一键安装，按下一节手工部署。

```powershell
pnpm dlx wrangler login
pnpm dlx wrangler whoami
pnpm dlx wrangler deploy worker/index.js --name my-sully-proxy --compatibility-date 2024-01-01
```

## 让电脑收信

**先选一个接收端。** 当前主动消息后台每个用户只登记一个接收地址。已经给手机用了就让它继续收信。电脑可以单独部署一台，避免两端给同一角色重复安排相同任务。换设备时先备份、停掉旧任务，核对后台和接收设备再启用。只连接地址不会自动导入手机的角色、记忆、私聊或媒体。

### 已有后台

1. 在「设置 → 主动消息 2.0 → 后台管理」找到后台连接，填自己的主动消息 Worker 根地址和共享密钥，连接并验证。不要在地址后添加 `/config-check`。已有 D1 数据时保留原来的主密钥、用户标识、绑定和任务。
2. 在「通知与设备」选「电脑收信」，点「开启电脑收信」。检测不到接收设备信息、或已经登记给其他设备时，先检查地址和版本。电脑不会代替其他接收端取信或清掉它的订阅。
3. 打开一个测试角色，排一条临近的主动消息。检查后台任务、角色聊天和收信时间，重复打开不应再出现第二条。模型请求可能计费。电脑前台或恢复时补收，完全退出或只留桌宠时由后台按已配置的任务执行，重新打开完整界面后补收仍在保留期的记录。

### 第一次部署

先看[主动消息部署手册](amsg2-setup-walkthrough.md)。用当前代码在应用内一键部署，或者按手册建库、绑定和填写密钥。手工部署时使用本仓库的 [worker.bundle.js](../worker/amsg/worker.bundle.js) 和 [wrangler.toml](../worker/amsg/wrangler.toml)，不要把 TypeScript 源文件直接粘进 Cloudflare。核对以下设置。

| 项目 | 检查内容 |
| --- | --- |
| 数据 | 自己的 D1 绑定名为 `DB`，每分钟触发 `* * * * *`，即时对话需 `INSTANT_TICK` |
| 密钥 | `AMSG_MASTER_KEY`、`AMSG_SERVER_TOKEN`、`VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY` 由你保管。使用应用里同一对 VAPID，另配 `VAPID_EMAIL` |
| 自动更新 | `AMSG_BUNDLE_URL` 指向自己信任的同一分支的 `worker/amsg/worker.bundle.js` 原始文件，示例见 [README](../README.md)。自动部署权限按手册单独开启，手工更新时不需要给后台存部署令牌 |
| 检查 | 从设置页检测连接。只读检查也可在自己的地址后访问 `/config-check`，检查 `data.workerVersion`、`data.missing`、`data.instantTick` 和 `data.backgroundJobs`，然后验证实际收信 |

只给自己的后台配置要用的模型凭据，查看[请求与存储边界](data-flows.md)。不需要云端生成就不要打开对应选项。Cloudflare 资源和模型费用由各自账号承担。

## 使用窗口和桌宠

拖动上沿的 SullyOS 字样或底部短条移动窗口，双击还原大小并移回主屏幕。拖动四条边或四个角可按手机原比例缩放。拖角时对角固定，拖边时对边中点固定。碰到任务栏或屏幕边缘时，先把窗口往中间挪，或使用左侧加减键。

「窗口设置 → 窗口比例」显示实际大小。左侧加减键和设置里的加减键每次调 5 个百分点，到达上下限后对应按键变灰。点百分比可还原到 100%，屏幕放不下时取能放下的最大尺寸。100% 对应 418 × 846 个逻辑像素。上限取 160% 和当前显示器工作区允许值中的较小值。通常最小为 65%，小屏或高缩放率下会调低下限，留出约两成缩小空间。

顶栏的图钉在 SullyOS 字样左侧，点一下置顶，空心图钉会变实心，再点取消。手机边框常驻，升级时旧的隐藏选项失效。手机的实际比例、位置和置顶偏好留在这台电脑上，重启后根据可用屏幕调整。关闭窗口会收进托盘。托盘可移回主屏幕、恢复鼠标或完全退出。Esc 收起输入焦点或返回，Alt + 左方向键返回。

在单聊输入框粘贴或向窗口拖入多张图片、多份音频和求职文档。预览中可以调整顺序和移除，普通附件按当前图片质量和音频设置处理。音频超过 30 MB 仍可发原件，识别接口会跳过它。已发送的附件会移出清单，未成功的单独重试。切换角色或锁屏会停止后续发送。

PDF、DOCX、TXT 和 Markdown 可以单独交给上岸计划。先给当前角色开启本轮委托和连续收件。转入后核对脱敏正文和缺页，再选择发送或整理。混合拖入时，核对文档期间其余附件保留在原单聊预览中。

先在随行桌宠中安排自己或角色出勤。回到手机桌面，点爪印切到独立桌宠。桌宠使用独立尺寸和临时置顶，底部可移动、开启鼠标穿透或回到手机。双击桌宠或在托盘里选「回到手机」可恢复手机的尺寸、位置和置顶偏好。开启穿透后用托盘「显示并恢复鼠标」。不要在通话或资料迁移中途切换。

Android 的「手机桌宠」由安装包中的原生插件提供。首次跨应用显示需要在手机上授权悬浮窗，截图目录另行选择，只在本机生效。Windows 使用独立窗口，不沿用手机的权限。自行构建 Android 时，按工作流在写入 MainActivity 和系统闹钟后运行 `node scripts/sync-native-desktop-pet.mjs .`，随后重新编译。

### 可选的 Codex 状态

用它在手机外壳或桌宠上看本机 Codex 的任务和授权提醒。默认关闭。SullyOS 只负责监听，安装器和开关都不会改写 Codex 配置、信任 Hooks 或批准任务。

1. 解锁手机，在顶栏打开「窗口设置」。展开「如何连接 Codex」，核对 `sully-status.exe` 的绝对路径。开启「Codex 状态」后，看到「监听中，尚未收到事件」表示本机监听已启动，还未验证项目接入。
2. 点「复制连接设置」。在你信任的项目根目录下，手动把需要的事件合入 `.codex/hooks.json`。新文件可用整份配置，已有文件只追加所需项，保留原设置，避免重复注册。开始、请求授权、停止和中断分别对应 `UserPromptSubmit`、`PermissionRequest`、`Stop` 和 `Interrupt`。
3. 在该项目新开支持这些事件的本地 Codex 命令行会话，用 `/hooks` 检查来源、命令和路径，逐项审阅后自行决定是否信任。更改命令或安装路径后重新检查。详见 [Codex Hooks 的加载与审核](https://learn.chatgpt.com/docs/hooks)。
4. 保持 SullyOS 运行，发一条无敏感内容的测试请求。面板约每 3 秒刷新一次，短请求可能直接显示「一轮回复已停下」。一直没有事件时，检查会话所在项目、Hooks 审核状态和程序路径。出现「监听失败」时，关闭再开启监听。停用时关闭开关，并在项目里移除自己添加的条目。

辅助程序在本机接收事件输入，只向本地命名管道发送固定事件、时间和本次监听的会话与轮次摘要。通知只说有权限请求或一轮回复已停下。它不能替你审批，停止事件也不判断任务是否成功。静音或锁定期间不弹提示，恢复后不补播。并行轮次分开显示。15 分钟没收到新事件、电脑休眠或管道掉线时，进行中的轮次会显示「待确认」。只有能匹配的停止或中断事件会结束对应轮次。

### Windows 窗口回归

前端定向回归用 `pnpm exec vitest run native/windows/phone utils/windowsDelivery.test.ts --minWorkers=1 --maxWorkers=1`。构建脚本在打包前运行 Rust 测试，覆盖物理像素取整、工作区、八个方向的锚点、比例回读和桌宠尺寸。装包后再检查以下行为。

- 在 125% 和 200% 缩放的显示器之间移动，检查任务栏、负坐标副屏和「移回主屏幕」。到达上限后点一次缩小应立即变化。
- 逐边逐角拖动，快速划过手机内容区、移出窗口再松手，拖动中切换到其他应用。松手后手机应能立即接收点击。完全退出后重开，核对实际尺寸和位置。
- 用另一个普通窗口遮挡验证置顶与取消。进入桌宠，开启穿透，再从托盘回到手机，检查窗口比例和置顶状态。锁屏时不能查看 Hooks 配置。

## 备份、更新和恢复

- 更新前导出整合备份，保管好原安装包和备份。Windows 从托盘退出后再安装。Android 只在包名、签名和版本允许时覆盖。不要通过卸载来排查签名冲突。
- 迁移时先用一个独立用户空间导入，核对角色、聊天、记忆、图片和语音。没有带密钥时，在新设备填写自己的配置。电脑窗口偏好和接收编号不会随备份迁移。
- 看到空白资料时，先确认应用标识、当前用户空间和数据目录。不要删除 WebView2 数据，不要清空 D1。旧安装包未必能读新版数据库，回退前先保留可导入的备份。
