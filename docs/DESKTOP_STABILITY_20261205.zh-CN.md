# 桌面稳定性推进记录（2026-12-05）

本轮聚焦录屏、截图与桌面稳定性，完成录后预览和导出的异步状态隔离，以及裁剪来源绑定。

## 行为变化

- 关闭录后预览或切换记录后，旧的 FFmpeg 检查和默认目录查询不再弹出保存框。
- 旧依赖安装提示中的继续操作只对原预览有效，避免操作用户随后打开的另一份录屏。同一预览保持打开时，安装后仍可继续导出。
- 保存框打开期间切换记录，返回选择结果后不再启动旧导出。
- 旧播放器失败不再覆盖新预览的状态提示。页面销毁会释放媒体引用，并拒绝迟到的预览结果。
- 裁剪请求携带正在预览的文件路径。原生端核对历史编号和来源；没有历史编号且最近录制已变化时，使用明确的预览来源。来源消失时失败，不回退处理另一份录屏。兼容未携带路径的旧请求。
- 切换预览时重置裁剪时间范围，避免加载期间显示上一份视频的范围。

## 修改入口

| 文件 | 用途 |
| --- | --- |
| `toolknit-desktop/src/features/screen-recording/review.js` | 预览生命周期、导出保存框、依赖重试和状态提示 |
| `toolknit-desktop/src-tauri/src/native_runtime/screen_recording.rs` | 裁剪请求来源绑定与两个原生回归测试 |
| `toolknit-desktop/scripts/test-screen-recording-review-browser.mjs` | 中英文异步时序回归与主题截图 |
| `toolknit-desktop/package.json` | `test:screen-recording-review-browser` 入口 |
| `toolknit-desktop/scripts/report-v3-architecture.mjs` | 同步当前工具及原生命令数量基线 |

架构数量经当前源码清单核对为 93 项工具、191 个 Tauri 命令实现、190 个唯一命令名。重复 HTML ID 检查仍启用，实际为 0；CLI/MCP 仍为 78 项。此次没有增加工具或原生命令，数量变化来自此前已加入的录屏、快捷键和开发者诊断等能力，旧基线尚未同步。

## 验证结果

以下命令在 `toolknit-desktop/` 下执行：

| 命令 | 结果 |
| --- | --- |
| `npm run test:screen-recording-review-browser` | Edge 无头浏览器，中英文各 11 项，共 22 项通过，无页面异常 |
| `cargo test --manifest-path src-tauri/Cargo.toml screen_recording --lib -- --test-threads=1` | 11 项通过，6 项显式忽略；包含新增两个来源绑定测试 |
| `npm run test:quick-screenshot` | 截图几何、像素、历史、集成和启动状态回归通过 |
| `npm run test:recording-mode` | 偏好恢复、回滚、并发、诊断与监听清理通过 |
| `npm run test:architecture` | 生命周期、懒加载、运行时契约、DevTools、滚动、页面切换和数量基线通过 |
| `npm run build` | 生产构建通过；保留既有大分块、无效动态导入及浏览器 crypto 外部化提示 |

修复前用受控 IPC 时序复现了 6 个失败场景，正常预估与导出对照通过；修复后全部通过。测试控制媒体元数据和原生响应，验证页面行为与请求内容，不能替代真实视频解码、FFmpeg 转码或实录验收。

浏览器测试使用现有 Playwright 环境，可用 `TOOLKNIT_TEST_BROWSER` 指定 Edge 等 Chromium 可执行文件；Playwright 位于环境提供的模块目录时，需要设置相应 `NODE_PATH`。

本机证据均保存在 `toolknit-desktop/tmp/test-runs/`：

- `recording-review-1796454571033/results.json`：修复前 6 项失败及正常流程对照。
- `recording-review-1796455044890/results.json`：最终 22 项结果。
- `recording-review-1796455044890/zh-light-1024.png`、`en-dark-700.png`：采用实际主题引擎生成的中英文深浅主题截图，已检查布局和横向溢出。
- `desktop-stability-20261205/`：架构清单、架构检查及浏览器回归日志。

## 保留事项

6 项忽略测试涉及交互桌面、真实麦克风、FFmpeg 或 WebView2，包括浮动工具栏录入、热键实录、目标体积转码及分卷实录。本轮未重跑这些验收，也未构建或发布安装包。双屏混合缩放截图仍按原待办保留。

## 续轮：录屏设置页与历史删除

本轮继续修复关闭 / 重开页面与异步响应之间的竞态，修改 `src/features/screen-recording/tool.js`、`history.js`，新增 `scripts/test-screen-recording-setup-browser.mjs` 和对应 npm 入口。

- 来源、设备、模板和恢复列表绑定发起时的页面；旧列表与失败不会覆盖重新打开的页面。模板和恢复列表同时校验请求顺序。
- 保存路径选择在加载对话框、取得默认路径、返回选择和读取磁盘空间时检查页面归属，避免迟到弹窗、旧路径和旧低空间提示。
- 来源预览、模板保存和原生操作的迟到结果 / 错误不会影响新页面，也不会清空新输入。旧 FFmpeg 安装提示中的重试不能启动另一轮页面中的录制，同一页面的重试仍可用。
- 音量采样校验音频设置版本，切换系统声音、麦克风或设备后丢弃旧读数与错误；当前设置下的失败提示和后续读数恢复仍有效。
- 历史删除确认绑定原页面，在对话框加载前后均检查归属。关闭后重新打开也不能继续执行旧确认。已提交的删除或移除完成后重新读取当前历史，不带入旧焦点与提示。
- 关闭页面释放各轮询和加载标记，重开时可立即请求新状态。原生录制继续运行；先前已提交的原生操作返回后，再从原生端刷新现有状态。销毁后的工具不能重开。

### 复现与验证

修复前，中英文各复现 13 个失败场景，正常流程对照通过；证据为 `tmp/test-runs/recording-setup-1796455559250/results.json`。收尾时另复现已提交删除完成后历史未刷新的问题，中英文各 1 项失败，见 `recording-setup-1796455883917/results.json`。

| 命令 / 检查 | 结果 |
| --- | --- |
| `npm run test:screen-recording-setup-browser` | 中英文各 22 项，共 44 项通过，无页面异常 |
| `npm run test:screen-recording-review-browser` | 上轮 22 项预览 / 导出回归通过 |
| `npm run test:quick-screenshot` | 几何、像素、历史、集成、启动与资源释放回归通过 |
| `npm run test:recording-mode` | 偏好、回滚、并发、诊断与监听清理通过 |
| `npm run test:architecture` | 生命周期、运行时契约、页面切换及架构基线通过 |
| `npm run build` | 最终源码生产构建通过；既有构建提示保留 |
| JS 语法、改动空白、界面检测 | 通过；界面检测无发现 |

浏览器脚本使用完整录屏模板、真实页面模块、入口的全部样式表和公共导航准备逻辑，以受控 IPC / 依赖检查 / 原生对话框返回驱动时序。最终结果为 `tmp/test-runs/recording-setup-1796455930776/results.json`；同目录保存中文浅色 1024px、英文深色 700px 截图，已检查呈现与横向溢出。最终构建日志位于 `desktop-stability-followup-1796455955723/build.log`，上轮预览复验结果位于 `recording-review-1796455692254/results.json`，均在项目 `tmp/test-runs/` 下。

这轮未修改 Rust，未重跑上一轮原生单元测试。浏览器测试中的持续录制、删除和对话框均为受控原生响应，不能代替真实设备实录、文件删除或系统对话框验收；交互实机余项与安装包发布范围保持上述记录。
