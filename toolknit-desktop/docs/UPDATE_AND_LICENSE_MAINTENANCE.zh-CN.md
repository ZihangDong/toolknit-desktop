# 版本检查与代码许可维护

## V3.5 候选版更新流程

- `src/update-service.js` 并发读取上游 GitHub 与 AtomGit 的标签，用于发现较新的正式版本。自动检查仍在主窗口首次公告确认后进行。
- `src-tauri/src/native_runtime/app_update/metadata.rs` 从上游 GitHub 已发布的正式 Release 读取对应安装包的文件名、大小和 SHA-256。Windows 原生更新器按现有安装范围从七彩云 `release/vVERSION/` 下载。当前用户安装使用 `toolknit-desktop_VERSION_x64-current-user-setup.exe`，所有用户安装使用 `toolknit-desktop_VERSION_x64-setup.exe`。
- 点击应用内更新会显示下载进度。安装包通过大小和 SHA-256 校验后，在更新弹窗保持打开且工作区允许退出时自动安装。安装保留原路径和安装范围。当前用户安装沿用原账户权限，所有用户安装由 Windows 提示确认管理员权限。安装完成后可立即重启或稍后打开。
- 更新弹窗保留官网入口。使用 3.4.0 或更早版本的用户首次升级到 3.5.0 时，通过原有官网入口下载安装包。
- 两个安装包分别通过发布门禁后，将两份已验收的安装包分别上传至 GitHub Release 草稿和七彩云。先验证七彩云文件，再公开 Release 并核对已发布元数据。 [安装包验收](RELEASE_INSTALLER_GATE.zh-CN.md) · [发布维护步骤](../../docs/desktop-update.md#发布维护)

## 许可与首次公告（V3.3 起）

- 当前作者自有桌面、PDF 转 Word、CLI/MCP 代码统一 MIT；根/桌面/CLI 的 LICENSE、NOTICE、包元数据与引擎头同步。第三方与 PR #67 Apache-2.0 不改授权，早期发行条款保留为历史。
- ToolKnit.com 来源致谢与 DoFollow 外链仅为推荐；不能把回链、捐赠或联系作者作为 MIT 使用门槛。品牌和托管网页服务不属于本次源码授权。
- `scripts/sync-pdf-word-license.mjs --check` 检查 MIT 源文件头和复制文本；`test:license` 验证历史权利、第三方例外、换行兼容、许可一致性与篡改拒绝。
- `src/app/release-announcement-runtime.js` 负责主窗口首次公告。页面可见时间累计满 10 秒后，点击确认才会按完整版本写入 `toolknit_release_notice_acknowledged_version`。页面隐藏时暂停计时，窗口失焦时仍按可见性计时。自动更新检查在公告确认后启动。
- 更新版本时同步中英文 `home.releaseNotice` 内容和版本契约，测试首开/已读/新版本、隐藏后暂停计时、Esc/Tab、窄窗口和释放。公告与核心启动遮罩、截图辅助窗分开。

## V3.1 与 V3.2 历史记录

以下版本检查、许可和验收条目记录当时的实现。

初版实现日期：2026-10-14；以下版本检查记录为 V3.1 历史。2026-10-20 补充 V3.2 引擎单独授权；V3.2 桌面正式版发布于 2026-10-23，npm CLI / MCP 3.2.0 发布于 2026-10-24。

### 版本来源与发布顺序

- GitHub：`https://api.github.com/repos/ZihangDong/toolknit-desktop/tags`。
- AtomGit：`https://api.atomgit.com/api/v5/repos/ZihangDong/toolknit-desktop/tags`。
- 两处并发读取，任一来源成功即可；按语义版本选择较高的正式标签，忽略预发布和无关标签。不读取 Release 正文或远程 Markdown。
- 单源最多 3 页，每页 100 条，响应上限 512 KiB，8 秒超时覆盖请求头、正文及分页。缓存 6 小时，手动检查强制刷新；镜像暂时落后不会覆盖已确认的较高版本。
- 下载地址始终为 `https://toolknit.com/exe.html`，不会使用 API 或缓存里的任意跳转地址。检查只请求公开标签，不上传用户文件或凭据。
- 主应用可见后检查，无需停留首页；托盘隐藏启动等待窗口恢复，网络恢复可重试失败检查。浏览器预览与取色辅助窗口不自动检查。
- 新版弹框无关闭、稍后或更新说明入口；Escape、背景点击、打开官网均不会解锁。浏览器启动失败提供重试。下载安装后重新启动应用，不做静默安装。
- **先确保官网已提供可用安装包，再发布正式版本标签。** 两处有任一较高标签即可触发强制更新，不要求镜像完全同步。镜像自动同步属于托管平台配置，本轮未设置。
- 两处都不可用时不阻止应用使用；旧版客户端不会因仓库变化自动获得新检查实现，需要安装新版。

### 责任边界与公开契约

- `src/update-service.js`：标签来源、版本校验、分页/正文/时间边界与 `toolknit.update-check.v2` 缓存；不继续使用 v1 的延后记录。
- `src/app/update-runtime.js`：版本状态与主窗口自动检查；生命周期管理定时器、可见性及联网监听，页面退出拒绝迟到结果。
- `src/update-dialog.js`、CSS 与静态模板：原生顶层 dialog、焦点锁、语言与主题、下载失败重试及幂等销毁。CSS 显式设置 `margin: auto`，避免全局 reset 破坏居中。
- 新模板 ID：`updateDialog`、`updateDialogTitle`、`updateDialogCopy`；按钮数据属性：`data-update-download`；状态类：`update-dialog-open`。没有新增 Tauri command、CLI/MCP 工具或文件上传接口。
- 2026-10-14 预览反馈调整：去除下载按钮自动聚焦时的绿色轮廓，保留焦点锁与键盘透明度反馈；火箭白天黑色、深色白色，仅弹框打开时循环小幅位移/转动，减少动态效果时停用动画。
- 已删除旧 `update-preview.js`、CSS、HTML 与旧浏览器测试 helper；设置及首页引用改为新弹框。

### 许可范围

- V3.2的`src/features/pdf-to-word/**`及`src-tauri/src/native_runtime/pdf/docx_write.rs`中的自有代码使用`LicenseRef-ToolKnit-PDF-Word-Source-View-1.0`，从首次公开提交即与完整专属条款一起进入分支。允许阅读及必要私人阅览副本；其他商业/非商业用途需事先联系info@toolknit.com取得书面授权。官方应用运行有明确例外，第三方与历史授权不撤回。
- 完整专属许可的主文件在根`LICENSES/ToolKnit-PDF-Word-Source-View-1.0.md`。`scripts/sync-pdf-word-license.mjs`同步桌面端副本、feature内LICENSE、前端许可资产和59个自有源码文件头，`--check`只读验证；新增引擎源码必须同步。标准PolyForm正文不改写，根/桌面NOTICE明确排除引擎范围。
- 桌面、CLI package 及锁文件使用 `SEE LICENSE IN NOTICE`，Cargo 使用 `license-file` 指向 NOTICE 以表明混合许可。V3.2 CLI 源码及待发布包已包含 PDF 转 Word 引擎，适用相同的专属许可。Tauri 资源显式包含专属许可，静态前端同时携带 `assets/licenses/pdf-word-engine.txt`。
- CLI 资源暂存同步项目 NOTICE、完整专属许可及引擎源码中的许可头；官方 CLI 的运行例外不授予引擎再利用权。`test:license` 检查完整文本一致性，`test:cli-package` 检查实际 npm 清单。
- 根目录、桌面端与 CLI 的 LICENSE 使用未经改写的官方 PolyForm Noncommercial 1.0.0 正文；NOTICE 指明作者、商业授权联系与保留权利。
- 新授权的作者代码及修改适用新许可。旧 Apache-2.0 授权不撤销；原文本保存在各层 `LICENSES/Apache-2.0.txt`。未改动旧代码、既有第三方贡献与依赖保留原许可。贡献者保留自身版权。
- Joshua-Zion PR #67 的颜色空间比较改编保留 Apache-2.0 声明，不借更换顶层 LICENSE 改写第三方权利。
- PolyForm Noncommercial 是源码可见许可，不是 OSI 开源许可；不将非商业许可描述为“禁止复制”或撤销历史授权。
- package、锁文件根包、Cargo、README、贡献说明和程序声明同步；CLI 包及桌面安装资源携带 LICENSE、NOTICE 与旧 Apache 正文。

### 验证与边界

- 2026-10-20 V3.2单独许可：完整`test:release`104个脚本通过，其中安全检查1499项；资源审计为19个public文件、560个构建文件、39个原生资源。许可专项验证标准PolyForm正文未改写、自有源码文件头、四处完整专属文本、应用使用例外及旧授权保留；工具集成数量和中英文完整性通过。待提交源码检查未发现凭据、个人路径、Skill、安装器或测试文件。本轮沿用此前功能浏览器和完整Rust验证，未新增安装包或正式发布；首次全量门禁中的干净检出仍验证当时HEAD V3.1，提交后另验证V3.2的干净CLI检出。
- 首次V3.2源码提交`4d70da4`基于主分支`49a11fd`，引擎与专属授权同批加入。提交后的`test:cli-clean-worktree`通过：从该提交全新检出、打包并安装本地CLI，实际版本3.2.0、46项MCP工具；没有发布npm。源文档中的第三方许可生成器仅规范化行尾空白，完整正文校验和最终构建/资源审计通过。原始日志位于本机忽略目录`tmp/v3.2-source-publish/`。
- `test:update-service`：双源、单源失败、双源失败、正式版本筛选、乱序分页、大小/时间边界、并发、缓存及可见性/联网/退出恢复。
- `test:license`：官方正文摘要、三处一致性、历史授权、第三方例外、metadata 及打包资源。
- `scripts/test-update-dialog-browser.mjs`：双主题、中英文、4 种窗口尺寸、实际设置入口、居中、滚动、焦点锁、Escape/背景点击、重复检查、下载失败/重试、语言切换和销毁。
- 架构、构建、安全、完整发布门禁与 Rust 验证通过；发布门禁 103 项脚本，Rust 215 passed、9 ignored。较大 JS chunk 和既有 crypto externalization 仍为已知构建提示。
- 真实公开接口检查返回正式版本 `3.0.0` 和官网地址。较高版本弹框使用隔离的 API 响应验证，没有发布测试标签。
- 更新弹框专项已使用本机 Chrome 通过。初次综合 `test:theme-browser` 超时实际发生在帮助页的 Escape 关闭检查，返回按钮已正常扩展至 64px；调整窗口及截图后测试未将焦点放回帮助页。最终检查补上显式焦点，并把法律页导航按钮断言同步为当前 8 项（含帮助、反馈），完整综合主题回归通过，控制台错误为 0。
- 2026-10-14 已按用户授权完成无签名生产安装包、资源审计及 Windows 隔离安装器 15 项回归；缺失 WebView2 的分支使用桩模拟，未做全新虚拟机或真实重启验收。未提交、推送、创建版本标签或发布 Release。安装包及校验信息见 [最终打包验证记录](RELEASE_3_1_FINAL_CHECK.zh-CN.md)。
