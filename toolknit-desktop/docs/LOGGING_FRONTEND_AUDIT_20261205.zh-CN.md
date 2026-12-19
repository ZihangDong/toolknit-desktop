# 前端日志覆盖与排查（2026-12-05）

前端故障与原生命令故障共用 `record_tool_failure` 和 `incidents.jsonl`。
每次故障使用独立 `tk-UUID`；分类使用稳定的 `TK-FRONTEND-*` 标识。

| 标识 | 故障类别 | action 示例 | 首先排查 |
| --- | --- | --- | --- |
| TK-FRONTEND-001 | 未捕获运行时异常 | runtime | 对照时间、版本和窗口复现最后一次界面操作 |
| TK-FRONTEND-002 | 未处理 Promise 拒绝 | promise | 异步操作的错误处理及取消路径 |
| TK-FRONTEND-003 | 脚本、样式、工具模板或模块加载失败 | script-resource、style-resource、module:pdf-editor、template:pdf-editor | 资源是否随安装包完整发布、加载路径与模块导出是否正确 |
| TK-FRONTEND-004 | 工具初始化或图标准备失败 | initialize:pdf-editor、icons:pdf-editor | 初始化上下文、模板节点、图标依赖 |
| TK-FRONTEND-005 | 工具打开或打开前检查失败 | open:pdf-editor | 工具 open 方法及 beforeOpen 依赖检查 |
| TK-FRONTEND-006 | 工具关闭或释放资源失败 | close:pdf-editor | close/dispose、事件解绑、计时器及文件句柄释放 |
| TK-FRONTEND-007 | 启动资源或布局准备失败 | fonts、background、images、layout、timeout-handler | 对应资源和回退处理；先确认界面仍能正常显示 |
| TK-FRONTEND-008 | 启动等待超时 | resource-deadline、bootstrap-watchdog | 字体、背景、原生请求或主模块加载是否一直未结束 |
| TK-FRONTEND-009 | 功能操作或设置流程已捕获的异常 | save:pdf-editor、preferences:ai-settings、frame-repair:window | 按工具及阶段复现，优先检查同一记录中的具体业务 code；分类本身不足以证明根因 |

## 覆盖范围

- `index.html`：主窗口及使用主入口的截图选择器。
- `screenshot.html`：截图编辑、历史与查看器窗口。
- `file-search.html`：文件搜索相关窗口。
- `recording-toolbar.html`：录屏浮动工具栏。
- 懒加载工具统一覆盖模板、模块、初始化、图标、打开、关闭、销毁阶段；共享 pending 加载失败只通知一次，失败后仍可重新加载。
- 主界面启动覆盖字体、背景、图片解码和布局准备；原有启动遮罩回退照常执行。超时回调自身出错也会记录，且不会阻止启动遮罩释放。
- 主模块未执行时，15 秒独立 watchdog 会记录 `bootstrap-watchdog` 并继续释放遮罩。
- `application-runtime` 与 `src/app` 原有错误输出已统一到安全日志边界，包含窗口拖动/缩放、输出目录、模型和依赖状态/进度监听、背景、主题、字体、导航、更新及设置存储。常规 JSON 修复和可选窗口 API 回退仅保留固定 info 信息，不制造故障事件。
- `reportFeatureFailure(tool, stage, error)` 为各功能提供共用入口。优先保留精确的业务 code、稳定 TK 标识或结构化大写 code；AI 提供方的小写 code 使用固定白名单映射为 `ai-provider:*`，HTTP 仅附加 100～599 的整数状态。

Vite 在 HTML head 中生成自包含经典脚本。安装器先于应用模块执行，业务模块图下载失败不会阻止日志安装器运行。源码保持单一实现，HTML 注入通过安装器函数生成，无额外业务依赖。

## 字段与隔离

只记录 `operation`、`action`、`outcome`、`codes`、`incidentId`、`durationMs`；版本、平台、架构、窗口与时间由原生层补充。`action` 仅允许受限 ASCII 标识，组合长度不超过原生 100 字符限制。不会记录异常原文、堆栈、资源 URL、用户路径、文档或凭据。

全局 JS 异常从固定 Error.name 白名单映射类型，并仅接受 1～10,000,000 的整数行号和 1～1,000,000 的整数列号，生成如 `js-runtime:type-error:line_425:column_17`。Promise 拒绝保留如 `js-promise:range-error` 的静态类型。未知异常名不写入；普通故障分类 TK 标识仍保留。

同一分类、action 和具体 code 在 5 秒内去重，内存缓存最多 100 项。浏览器预览不写原生日志，输出固定安全文本，含 error_id、stage、tool（适用时）和 code（可用时）；独立功能预览也有该回退。主动取消的 `AbortError`、`CANCELLED` 不作为未处理故障记录；功能入口还忽略固定 cancelled/aborted 取消标识。日志桥接同步异常或异步拒绝被消费，不会递归触发新的全局故障。

不修改 CSP：当前 `script-src 'self'` 由 Tauri 资产处理追加内联脚本的 SHA-256 hash；`dangerousDisableAssetCspModification` 只禁用了 style-src 修改，不影响脚本 hash。生产浏览器验收使用相同的 self + SHA-256 策略，未启用 unsafe-inline。

## 验证与限制

已运行：

- `node scripts/test-frontend-diagnostics.mjs`
- `node scripts/test-frontend-diagnostics-browser.mjs`（需本机 Playwright/浏览器）
- `npm run test:architecture`
- `npm run test:startup`
- `npm run test:theme`
- `node scripts/test-window-runtime.mjs`
- `node scripts/test-recording-mode.mjs`
- `node scripts/test-help-center.mjs`
- `node scripts/test-desktop-diagnostics-browser.mjs`（15 个场景：中英双语和明暗主题、详细分类与排查建议、原生日志文件/行号/阶段/事件编号、复制一致、空或无法读取日志、长字段换行、诊断与复制失败）

浏览器验收在独立的 `tmp/test-runs/frontend-diagnostics-browser-*` 下生成生产构建与报告：四入口主模块被网络层阻断后，独立 bootstrap 仍记录 `TK-FRONTEND-003`；运行时与 Promise 故障分为 001/002；记录器拒绝不会递归。

本轮证据：`tmp/test-runs/frontend-diagnostics-browser-4oO91A/report.json`、`tmp/test-runs/desktop-diagnostics-browser-qpGAa0/report.json`。诊断页使用真实模板、完整应用样式链和模拟 IPC 数据验收，未启动或替换用户设备上的安装应用。

覆盖边界：安装器自身执行前的故障、WebView/原生进程崩溃、未转发的 Worker 错误、未经过已接入边界而被业务自行吞掉的异常，仍需原生崩溃日志或对应功能日志定位。全局运行时异常可提供类别、窗口、静态异常类型及有效行列号，但省略脚本地址与调用堆栈，需结合相同版本的构建复现定位；Promise 拒绝通常无行列号。生产浏览器用模拟原生 invoke 验证协议；最终原生持久化由原生诊断测试负责。
