# ToolKnit Desktop 3.5.0

[3.5.0 正式版](https://github.com/ZihangDong/toolknit-desktop/releases/tag/v3.5.0) 适用于 Windows x64。官方桌面端永久免费，本次不更新 npm 包。

## V3.5 正式版记录

- 12 个分类、95 项工具。
- **PDF 转 Excel**。直接提取原生文字表格，或使用本地 OCR 识别扫描表格，逐格校对后导出工作簿。
- **屏幕录制**。可录制显示器、窗口或自选区域，选择系统声音、麦克风、摄像头和光标效果。支持暂停、批注、时间标记及异常中断恢复，录制中可收起悬浮栏；录后在独立工作台中裁剪、分段设置 1 至 3 倍平滑放大、导出或送入字幕工作台。系统声音与麦克风独立缓冲，改善混音音量和连续性。
- **图像转 PDF**。导入后可直接拖动缩略图或排序把手换位。将指针停在长列表的上下边缘可连续滚动，松手后按新顺序导出页面。
- **快捷键与运行诊断**。设置集中管理全局和应用内快捷键，可检查冲突并恢复默认。快速截图、录屏和运行诊断提供操作时间线与错误编号。开发者可在当前会话主动启用 F12。
- **文件、任务和字幕**。快捷启动器可将文件交给兼容工具。任务中心恢复中断的图片转换、图片压缩、音频转换及视频转换。文档内容搜索增量维护索引。字幕工作台支持按文本选段试听和剪辑，并可把字幕烧录到视频。工具串联新增两条 PDF 预设。
- **计息与日常工具**。计息支持小数期限、零利率、分页明细与完整 CSV 导出。加密工具补齐英文。大文件传输与错误提示、Markdown 公式和图表加载、启动和更新弹窗均有改进。
- **稳定性修复**。恢复会议录音与纪要的本地草稿、批量重命名的事务记录和中断恢复，以及磁盘扫描停止期间的安全移除提示。

## 安装与使用

> **Windows 11 智能应用控制（Smart App Control）** 可能阻止未签名的 3.5.0 安装包。如果看到“应用程序控制策略已阻止此文件”，请保留安全设置，使用[网页版](https://toolknit.com/zh/)或[独立 CLI](https://www.npmjs.com/package/@toolknit/cli)。两者仅覆盖部分桌面功能。需要截图 OCR 或剪贴板历史时，请等待[正式签名](../CODE_SIGNING_POLICY.md)的桌面版本。

覆盖安装时，支持自动退出的空闲实例会安全退出。旧版若仍在运行，请先保存工作并从托盘退出。安装完成页默认勾选启动，可取消，不会因此开启开机自启。

- [Windows x64 通用安装包](https://github.com/ZihangDong/toolknit-desktop/releases/download/v3.5.0/toolknit-desktop_3.5.0_x64-setup.exe) · [SHA-256 校验文件](https://github.com/ZihangDong/toolknit-desktop/releases/download/v3.5.0/toolknit-desktop_3.5.0_x64-setup.exe.sha256) · [官网下载](https://toolknit.com/exe.html)。安装包未进行 Authenticode 签名。带 `current-user` 的附件供应用内按当前用户范围更新使用。
- 从 3.5.0 开始，点击应用内更新即可下载、校验并自动安装，安装完成后确认重启。更新会保留原安装范围。为当前用户安装时无需管理员权限，为所有用户安装时按 Windows 提示确认管理员权限。更新弹窗仍提供打开官网的入口。使用 3.4.0 或更早版本的用户首次升级时，通过原有官网入口下载。
- 系统要求为 Windows 10 1803（内部版本 17134）或更新的 x64 版本，包括 Windows 11。屏幕采集需要 Windows 10 2004 或更新版本。
- 安装包可全程离线运行。若 ToolKnit 启动时提示缺少 Microsoft Edge WebView2 Runtime，请打开安装目录中的 `WebView2-Setup-Guide.txt`。在联网电脑下载与目标 Windows 架构匹配的 Evergreen 独立安装程序，复制到离线电脑运行，完成后重新打开 ToolKnit。[中英文 WebView2 安装指南](../toolknit-desktop/src-tauri/windows/WebView2-Setup-Guide.txt)
- **卸载与数据清理**。卸载默认保留用户数据。勾选清理后可先预览范围，结果中可查看清理明细，失败项可以重试。录屏、批量转换或本地转写仍在运行时，可等待完成、停止并保存已完成的结果，或取消卸载。
- 部分录制格式、媒体处理和其他可选功能使用按需安装的 FFmpeg、LibreOffice 或本地模型。
- CLI / MCP 源码扩展至 78 项能力。npm CLI / MCP 3.3.0 已于 2026-11-15 发布，可独立安装。[npm 包](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)
- 作者自有代码采用 MIT 许可。文件优先在本机处理，主动使用 AI 工具时会将所选内容发送到用户配置的服务。[完整更新日志](https://github.com/ZihangDong/toolknit-desktop/blob/main/changelog.md)

### 发布维护

1. 将通过安装验收的 `toolknit-desktop_VERSION_x64-setup.exe` 与 `toolknit-desktop_VERSION_x64-current-user-setup.exe` 附到上游 GitHub Release 草稿，并将同一份文件上传到七彩云的 `release/vVERSION/`。官网提供通用安装包，应用内更新按原安装范围选择安装包。可发布两份对应的 `.sha256` 文件。
2. 在 `toolknit-desktop` 下运行 `node scripts/verify-update-distribution.mjs <通用安装包路径> <当前用户安装包路径>`，回下载两个七彩云安装包并核对大小和 SHA-256。校验通过后公开上游 GitHub Release。
3. 以 `--published` 重跑命令，核对公开 GitHub Release 提供的两个安装包名称、大小和 SHA-256。GitHub 和 AtomGit 标签用于显示可用版本。应用内下载使用上游 GitHub 正式发布记录中的校验值和七彩云安装包。

---

## ToolKnit Desktop 3.4.0

发布日期为 2026-11-30。Windows x64 正式版，关闭 F12 / DevTools。

### V3.4 正式版记录

- 12 个分类、92 项工具。新增会议录音与纪要、PDF 转 PPT、文档工作台和 Windows 系统设置，改进 AI PPT 草稿与 OCR 改字。

- **AI PPT 草稿与密钥**。模型等待时限延长至 180 秒，12 页及以上使用精简大纲。用「产品发布」预设完成 20 页可编辑 PPTX 导出。AI 平台密钥输入与回显均使用掩码。

- **Word 转 PDF**。支持将 ZIP 内的 DOC / DOCX 逐项加入队列，最多 20 份。可选刷新文档内部目录、页码与引用，可添加水印、设置 PDF 密码和权限。任务历史支持重启后恢复未完成项，保留有效结果。
- **PDF 转 PPT**。支持缩略图选页或输入页码范围，可按 144、200 或 300 DPI 导出。每张幻灯片包含一张可移动、缩放和替换的整页图片。
- **图片 OCR 改字**。支持采样干净背景覆盖原字、边缘渐变、保护彩色印章和细表格线、从右向左排竖列，以及使用本地 TTF / OTF 字体。导出可搜索 PDF 时，竖排文字层跟随页面位置。
- **PDF 对象移除**。扩展了可精确匹配的图章外观和受支持的透明组。扫描页可以送入图像修复工具，手动取样后另存为 PDF。

- **会议录音与纪要**。支持麦克风录音、暂停续录、试听和本机保存。可用本地 Whisper 分段转写并编辑带时间戳的文稿，按需生成带原文引用的纪要草稿，支持 TXT 和 Markdown 导出。
- **文件与文档工作台**。新增全局快捷启动器、批量重命名、任务中心、本机文档内容搜索及逐行文字对比。重命名支持预览、冲突检查和撤销最近一次操作，搜索结果可直接定位原文件。
- **字幕与文件夹自动处理**。字幕工作台可导入或导出 SRT / VTT，支持本地转写、时间调整、预览和拆分。文件夹规则可自动转换或压缩图片，并将文件按扩展名复制归档。

- **系统设置**。在应用内调节音量和声道、鼠标速度和滚动、电源计划和睡眠。支持临时保持唤醒、调节受支持屏幕的亮度、预览分辨率和刷新率。显示模式预览超时会自动恢复。
- **任务栏和主题**。Windows 11 可修改任务栏背景颜色与不透明度，退出 ToolKnit 时恢复系统默认外观。深浅主题共享布局，提供八套配色及自定义颜色，壁纸开关独立于主题。
- **内存与后台进程**。关闭文件快速搜索时销毁相关悬浮窗口。截图查看器关闭时清理图像引用，关闭自定义壁纸时停止播放并释放媒体源。退出应用时回收任务栏辅助进程，结束磁盘扫描和工作台后台任务。
- **细节修复**。修复快速切换工具时，旧页面的入场动画可能取消新导航的问题。优化截图查看器的 Esc 关闭及设置页在低高度窗口中的滚动。

### 下载与使用

- Windows x64 轻量安装包附 SHA-256 校验文件。FFmpeg、LibreOffice、本地翻译引擎和离线模型按需安装。[下载安装包](https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/release/v3.4.0/toolknit-desktop_3.4.0_x64-light-20261130-r2-setup.exe) · [SHA-256](https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/release/v3.4.0/toolknit-desktop_3.4.0_x64-light-20261130-r2-setup.exe.sha256)
- 适用于 Windows 10 1803（内部版本 17134）及以上 x64 系统，包括 Windows 11。缺少 WebView2 时需联网安装。安装包未进行 Authenticode 签名。
- CLI / MCP 源码扩展至 78 项能力。npm CLI / MCP 3.3.0 已于 2026-11-15 发布，可独立安装。[npm 包](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)
- 文件处理优先在本机完成。主动使用 AI 工具时，所选内容会发送到用户配置的模型服务。

### 开源说明

作者自有代码采用 MIT 许可，使用、修改和分发时须保留版权及许可声明。第三方组件各自适用原许可，Windows 11 任务栏外观的许可随包提供。[TranslucentTB 2026.4 源码](https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/release/v3.4.0/TranslucentTB-2026.4-source.zip) · [完整更新日志](https://github.com/ZihangDong/toolknit-desktop/blob/main/changelog.md)

---

# ToolKnit Desktop 3.3.0

发布日期：2026-11-15。Windows x64 正式版，关闭 F12 / DevTools。

## V3.3 正式版记录

- 12 个分类、75 项工具。新增文件快速搜索、Word 转 PDF，增强本地 OCR 和扫描 PDF 转 Word。
- **文件快速搜索**：支持中文、拼音、后缀筛选、排序和资源管理器定位。主窗口与桌面胶囊互斥使用。图片支持本地缩略图和 SVG 静态预览；加载更多及刷新保留位置。完全退出后停止索引。
- **Word 转 PDF**：DOC / DOCX 支持单个和批量转换。可取消、重试，完成后可导入 PDF 编辑器。
- **本地 OCR 与翻译**：截图提字和扫描 PDF 共用 PP-OCRv5。首次下载后可离线识别；截图翻译使用本地 OCR 和本地翻译，无需 AI Key。
- **PDF 转 Word**：改善文字、字体、位置、表格和常见数学符号。复杂示意图保留图片，周围正文可编辑。多页支持选页，结果可继续编辑并导出 Word。
- **PDF 编辑与拆分**：改善大文件切页和缩略图响应。修复删页、合并、拆分 ZIP 导出失败；编辑器按勾选页面导出。
- **截图与记录模式**：减少唤起等待和重复绘制，修复 Esc 后遮罩残留及快速重开冲突。截图时保留主窗口。快捷键冲突不再阻止记录模式开启。
- **界面与稳定性**：修复文件定位、状态闪烁、双主题及窗口恢复问题。完善首次版本说明、网页入口和支持作者页。
- **依赖与许可**：运行库和离线模型由七彩云按需分发并校验。FFmpeg 更新为可追溯构建。当前作者自有代码统一采用 MIT，包含 PDF 转 Word 引擎和 CLI/MCP。

## 下载与使用

- 安装包：`toolknit-desktop_3.3.0_x64-setup.exe`，配套 `.sha256`。本次安装包未进行 Authenticode 签名。
- 系统：Windows 10 1803（内部版本 17134）及以上的 x64 系统，包括 Windows 11。缺少 WebView2 时需联网安装。
- **CLI / MCP 源码扩展至 78 项能力**，新增 Word 转 PDF。**npm CLI / MCP 3.3.0 已于 2026-11-15 发布**，可独立安装。[npm 包](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)。
- 原文件默认保留，结果另存。复杂公式、手写、竖排或模糊扫描仍需核对，部分内容保留图片。
- 文件处理优先在本机完成。主动使用 AI 工具时，所选内容发送到用户配置的模型服务。
- [网页端](https://toolknit.com/)适合快速打开和轻量处理；[桌面端](https://toolknit.com/exe.html)提供本地文件、系统集成及离线能力。

## 开源说明

当前作者自有代码采用 MIT，允许按许可修改、再分发和商业使用，须保留版权与许可声明。ToolKnit.com 来源致谢及 DoFollow 链接仅为推荐。第三方、历史授权、品牌和托管网页服务保留各自边界。

[源码仓库与许可](https://github.com/ZihangDong/toolknit-desktop) · [完整更新日志](https://github.com/ZihangDong/toolknit-desktop/blob/main/changelog.md)

---

# ToolKnit Desktop 3.2.0

发布日期：2026-10-23。Windows x64 无签名正式版，关闭 F12 / DevTools。

## V3.2 正式版记录

- 12 个分类、73 项工具；CLI / MCP 源码扩展至 77 项能力。
- 新增 PDF 转 Word：本地分析文字型 PDF，支持原页布局、A4 重排和可选 AI 辅助。转换后可编辑文字、替换或删除图片、重置结果，再导出 Word；扫描件暂不支持。
- 新增图像转 PDF：多图合并、排序、旋转与页边距设置，支持原彩、灰度和扫描件效果；常见多页 TIFF 可展开为独立页面。
- 记录悬浮窗接入完整剪贴板历史，增加分类、实时搜索、备注和常用语。文字与图像支持跨应用拖放，列表可拖动排序；超出悬浮窗 20 条展示范围的记录仍保留在完整历史中。
- 完善悬浮窗右键菜单、隐藏与主窗口恢复，修复首次菜单卡顿和桌面提示背景；加强剪贴板密钥备份与恢复保护。
- PDF 编辑器无需上传即可新建空白页；修复旋转、文字编辑、撤销及导出中的多项问题。PDF 拆分支持范围累加选择，进入工作台默认不选页。
- PDF 画布统一支持滚轮围绕鼠标缩放。统一输入框底线聚焦、工作台导航与结果弹框，改善双主题、PPT 下拉菜单和提取内容的可读性。
- 修复覆盖升级偶发误报卸载失败，改进托盘运行时退出、文件占用等待、旧安装目录识别与用户数据保护。
- 改进 FFmpeg、Office 与模型检测、下载和失败恢复；更新依赖并加强异常输入、任务取消和输出文件保护。
- 首页新增“V3.2新功能”分类；一键记录模式、帮助中心与工具入口继续完善。

## 下载与使用

- 安装包：本页 Assets 中的 `toolknit-desktop_3.2.0_x64-setup.exe`，附 `.sha256` 校验文件。
- 系统：Windows 10 1803（内部版本 17134）及以上的 x64 系统，包括 Windows 11。安装器携带 WebView2 引导程序；缺少运行时时需联网安装。
- 本次安装包未进行 Authenticode 签名。请从本仓库 Release 或 [ToolKnit 官网](https://toolknit.com/exe.html)下载。FFmpeg、Office 和本地模型按需安装。
- 干净源码：`toolknit-desktop_3.2.0_source.zip`，不含私有 Skill、密钥、用户数据、依赖缓存和测试输出。构建步骤见 [README](https://github.com/ZihangDong/toolknit-desktop/blob/v3.2.0/README.md#源码运行与构建)。
- **npm CLI / MCP 3.2.0 已于 2026-10-24 发布。** 通过 `npm install -g @toolknit/cli@3.2.0` 独立安装，包含 77 项能力，需要 Node.js 22.13.0 或更高版本。[npm 包与使用说明](https://www.npmjs.com/package/@toolknit/cli/v/3.2.0)。
- 普通工具优先本地处理；主动使用 AI 时，所选内容会发送到用户配置的服务。复杂 PDF 与不同 Office 预览器可能存在排版差异，重要文件请核对。

## 代码许可

- 项目作者新授权代码适用 PolyForm Noncommercial 1.0.0；既有 Apache-2.0 授权及第三方权利保留。
- **PDF 转 Word 自研引擎适用单独的源码阅览条款。** 可阅读及保留必要的私人阅览副本；集成、修改、再分发等商业或非商业使用，须事先取得书面授权。官方应用正常运行属于条款规定的例外。
- 完整条款见 [引擎专属许可](https://github.com/ZihangDong/toolknit-desktop/blob/v3.2.0/LICENSES/ToolKnit-PDF-Word-Source-View-1.0.md)及 [NOTICE](https://github.com/ZihangDong/toolknit-desktop/blob/v3.2.0/NOTICE)。授权联系：info@toolknit.com。
- 完整更新内容见 [V3.2 更新日志](https://github.com/ZihangDong/toolknit-desktop/blob/v3.2.0/changelog.md)。

---

# ToolKnit Desktop 3.1.0

发布日期：2026-10-15。Windows x64 无签名正式版，关闭 F12 / DevTools。

## V3.1 正式版记录

- 12 个分类、71 项工具；CLI / MCP 保持 46 项已发布能力，本次不发布 npm 包。
- 新增一键记录模式：一次开启自启动、剪贴板实时监控和悬浮截图历史，关闭时恢复此前设置。
- 新增快速截图，默认快捷键 `Alt+Q`；支持窗口捕捉、区域选择、形状、画笔、马赛克、文字、撤销/重做及按住查看原图。历史图片可打开独立置顶查看器。
- 提供 Windows OCR、AI 图像文字提取与本地中英文翻译。翻译模型在设置中按需安装，不内置于主安装包；配置 AI 后可先校正识别再本地翻译。
- 新增重复文件清理与 PDF 转扫描件；完善 PDF 编辑、裁剪、表格转 Markdown 及 Markdown 导出。
- 改善预装 FFmpeg / LibreOffice 检测、模型下载换源、续传与完整性校验，减少重复安装。
- 修复部分电脑 ONNX Runtime 加载失败，补齐 x64 运行库；抠图自动模式支持显卡初始化或推理失败后转 CPU，也可手动使用 CPU 兼容模式。
- 统一导航、双主题与设置弹框，优化托盘恢复、窗口操作、剪贴板记录和历史缩略图性能。
- 更新检查同时读取 GitHub 与 AtomGit 标签，下载统一进入 [ToolKnit 官网](https://toolknit.com/exe.html)；检查失败不阻止使用。
- 新授权的作者代码及修改采用 PolyForm Noncommercial 1.0.0，非商业使用须遵守许可；既有 Apache-2.0 授权与第三方权利继续保留。

## V3.1 下载与安装

- 官网：[toolknit.com/exe.html](https://toolknit.com/exe.html)。本页 Assets 提供 `toolknit-desktop_3.1.0_x64-setup.exe` 及 SHA-256 校验文件。
- 系统要求：Windows 10 1803（内部版本 17134）及以上的 x64 系统，包括 Windows 11。缺少 WebView2 时需要联网安装，安装器携带引导程序。
- 安装包未进行 Authenticode 签名。请从官网或本仓库 Release 下载，并核对 `.sha256`；本地模型、FFmpeg 和 Office 渲染运行时按需安装。
- 干净源码见 `toolknit-desktop_3.1.0_source.zip`；不含私有 Skill、个人配置、依赖缓存、临时输出或安装包。运行和构建步骤见 [README](https://github.com/ZihangDong/toolknit-desktop/blob/v3.1.0/README.md#源码运行与构建)。
- 普通工具优先本地处理；主动使用 AI 时会将所选内容发送至用户配置的服务。OCR 和翻译结果请核对原文。
- 完整更新内容见 [V3.1 更新日志](../changelog.md)。CLI / MCP 源码包含在仓库中，npm 发布独立进行。

---

## V3.0 历史发布说明

## 新增与改进

- V3.0 桌面目录为 12 个分类、68 项工具；CLI / MCP 保持 46 项已发布能力。
- 新增本地 PDF 文本转 Markdown、AI 视觉 PDF 转 Markdown、Windows 剪贴板历史，复用编辑器和工具页主题。
- 全面适配白天与深色主题，首次进入 3.0 默认白天模式；主题切换和启动加载使用遮罩过渡，减少字体与布局闪动。
- 改进 PPT 大纲、PPTX 草稿和图片素材工作流；完善 PDF/PPT 的预览、导出、取消和失败恢复。
- AI 大文件清理开放受保护的系统盘扫描，跳过系统黑名单与危险路径；清理结果仍需用户逐项判断。
- 升级色彩空间对比、视频预览与 GIF 工作区；首页、帮助、设置和依赖弹层保持双主题一致。
- 界面英文使用 Montserrat，保留 PDF 专用字体；清理旧字体、旧首页截图和不再使用的静态资源。
- 正式版关闭 F12/DevTools 与远程调试入口，默认不携带按需下载的 FFmpeg 或 AI 模型。

## 下载与安装

- Windows 安装包：本页 Assets 中的 `toolknit-desktop_3.0.0_x64-setup.exe`，适用于 Windows 10 1803（内部版本 17134）及以上的 x64 系统，包括 Windows 11。
- 安装器携带 WebView2 引导程序；缺少运行时时需要联网安装。FFmpeg、Office 渲染运行时和 AI 模型按具体功能需要检测与下载。
- V3.0.0 安装包暂未进行正式 Authenticode 代码签名。SignPath 测试签名不等于正式受信任签名，本次不使用测试签名包。请从本仓库 Release 下载，并核对随包提供的 `.sha256` 文件。
- 正式版关闭 F12 / DevTools。反馈问题时请附版本号、Windows 版本、操作步骤、错误提示与脱敏截图。

## CLI / MCP

需要 Node.js 20.12 或更高版本：

```sh
npm install -g @toolknit/cli@3.0.0
toolknit --version
toolknit mcp serve
```

CLI / MCP 保持 46 项已发布能力，不代表桌面端全部 68 项工具均开放命令行调用。详细参数与 MCP 配置见 [CLI 使用指南](https://github.com/ZihangDong/toolknit-desktop/blob/v3.0.0/toolknit-desktop/cli/README.md)。

## 隐私与使用边界

- 普通文件工具优先在本机处理；使用 AI 功能时，所选内容会发送至用户自行配置的模型服务。
- 剪贴板监控由用户主动开启，记录开启后的复制内容并保存在本机；请注意其中可能包含个人信息。
- 系统盘扫描会跳过受保护路径，但扫描结果不等于可直接删除的安全清单，请核实后再清理。

---

以下保留 V2.3.1 的历史发布说明，安装与签名信息仅针对该历史版本。

# ToolKnit Desktop 2.3.1

> V2.3.1 是 V2.3 正式发布后的安全与稳定性热修。工具目录和工作流保持不变，建议所有 V2.3.0 用户更新。

## 背景移除修复

- 本地模型目录只保留有完整官方来源和 SHA-256 校验信息的 MODNet，不再展示或请求不完整的 ISNet、U2Net 来源。
- 合并重复下载请求，避免连续点击时出现 `matting:download-busy` 或未捕获的 Promise 错误。
- 模型下载超过签名目录中的预期大小时立即中止，并继续执行最终大小与 SHA-256 校验。

## 桌面端安全加固

- 正式构建关闭 WebView2 DevTools 和 F12 调试入口，并从 Tauri 编译特性中移除 DevTools 支持。
- Markdown 实时预览不再自动请求远程图片或本机服务；外部 HTTP/HTTPS 链接经过校验后交给系统浏览器，不会导航 ToolKnit 主窗口。
- 原生外链命令拒绝超长地址、控制字符、非 HTTP(S) 协议和带用户名或密码的 URL。
- “打开文件夹”只接受真实存在的绝对文件或目录路径，文件路径会解析到父目录后再交给资源管理器。
- CSP 明确禁止对象、子页面、基址和表单外发；Tauri 前端仍不具备通用 Shell、文件系统、进程、HTTP 或 Opener 权限。
- 系统盘环境变量只接受盘符加冒号；自定义背景、硬件检测和 AI 解析日志不再记录用户路径、硬件载荷、文件名或模型返回正文。
- 发布版停止写入屏幕取色和硬件检测临时调试日志，运行时创建的取色窗口也显式关闭 DevTools。
- AI API Key 从 WebView 明文存储无损迁移到 Windows 当前用户 DPAPI 加密文件；加密落盘失败时保留旧数据并提示用户，不会造成密钥丢失。
- 自定义背景的 localhost 媒体服务增加每次进程随机的 128 位访问令牌，其他本机请求无法只凭端口和文件名读取背景内容。
- 原生导航守卫只允许 ToolKnit 内部页面进入 WebView；外链打开失败时不再回退到未受控的新窗口。

## CLI、MCP 与供应链

- Whisper 模型下载在响应体超过签名目录大小时立即中止，桌面端与 CLI 保持相同边界。
- MCP stdio 增加 8 MB 原始消息上限、4 项活动调用上限，并拒绝重复请求 ID 与非法 ID 类型。
- GitHub Actions 第三方步骤全部固定到完整提交 SHA，CI 和正式发布继续执行 JavaScript、Rust 与依赖漏洞审计。
- 发布门禁新增自动安全检查，覆盖 DevTools、CSP、Tauri 权限、资源作用域、CI 供应链、敏感文件、日志隐私、API Key 加密存储、下载边界、Markdown 预览和 MCP 限流。

## 发布说明

- V2.3 桌面目录保持 12 个分类、65 项工具；CLI / MCP 保持 46 项已发布能力。
- 安装器继续携带 WebView2 引导程序，缺少运行时时会引导联网安装。
- 桌面端最低支持 Windows 10 1803（内部版本 17134）；Windows 7/8/8.1 及更早的 Windows 10 构建在安装器启动阶段明确拦截。WebView2 引导程序执行路径已加引号，并在失败弹框中保留退出码，便于区分系统版本、网络和策略问题。
- V2.3.1 暂未进行 Authenticode 代码签名。请只从本仓库 GitHub Release 下载，并核对随安装包发布的 SHA-256 文件。
