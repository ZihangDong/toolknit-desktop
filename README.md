<div align="center">

<img src="assets/readme/v3.1/01-hero.webp" alt="ToolKnit Desktop：小男孩和头顶的蜘蛛，把桌面上的事变简单" width="100%" />

# ToolKnit Desktop 3.6

> V3.6 开发中，尚未发布。当前源码和本地验收包版本为 3.6.0。[更新日志](changelog.md#v36未发布) · [安装包与实机验收](docs/DESKTOP_TOOL_INSTALLER_ACCEPTANCE.zh-CN.md#v360-覆盖安装目录复验)

> [V3.5.0 正式版下载](https://github.com/ZihangDong/toolknit-desktop/releases/tag/v3.5.0) · Windows x64。官方桌面端永久免费，自有代码采用 MIT 许可。CLI / MCP 通过 npm 独立分发。[版本说明](docs/desktop-update.md)

> **Windows 11 安装提示**　V3.5.0 安装包尚未进行 Authenticode 签名。开启智能应用控制（Smart App Control）时，系统可能直接阻止安装。请保留安全设置，改用[网页版](https://toolknit.com/zh/)或[独立 CLI](https://www.npmjs.com/package/@toolknit/cli)。[查看签名进度](CODE_SIGNING_POLICY.md)

**把零散的桌面小事，收进一个工具箱。**

124 项桌面工具 · 12 个分类 · 78 项 CLI / MCP 能力 · 本地优先

[MIT 开源许可与来源致谢](#源码许可)

<p align="center">
<a href="https://toolknit.com/exe.html"><img src="assets/readme/v3.1/link-download-zh.svg" alt="下载 Windows 版" width="168" height="40" /></a>
<a href="https://toolknit.com"><img src="assets/readme/v3.1/link-web-zh.svg" alt="打开网页端" width="144" height="40" /></a>
<a href="README_EN.md"><img src="assets/readme/v3.1/link-english.svg" alt="English" width="104" height="40" /></a>
</p>

</div>

## 关于项目和我

你好，我是董子航，一个把日常麻烦做成小工具的独立开发者。
ToolKnit 像一只不停织网的蜘蛛。每个需求牵出一根线，织成一个工具。大家发现它、使用它，也帮它变得更好。
小男孩是我，头顶的蜘蛛是这个工具箱的小伙伴。

### 先用网页端

打开 **[ToolKnit.com](https://toolknit.com)**，无需安装。电脑和手机的现代浏览器均可访问。
网页版覆盖 PDF、图片、音视频、文本、计算、时间、创意、AI 与自测。
多数工具无需注册。支持的文件任务在浏览器本地处理；联网要求见各工具说明。

### 再用桌面端

V3.6 源码包含 **124 项桌面工具、12 个分类**。3.5.0 正式版包含 **95 项桌面工具、12 个分类**。下方提供 V3.3 历史目录链接。

V3.4 新增 **PDF 转 PPT**，可选页并按 144、200 或 300 DPI 导出图片型 PPTX，保留页面外观。每页是一个可移动和替换的图片对象。支持取消和本地保存。

另新增 **会议录音与纪要**：麦克风录音、暂停续录、试听保存。桌面可在录音时启用本机 Whisper 分段转写，文稿带录音时间戳。点击生成才向配置的 AI 发送当前文字稿和会议名称，录音留在本机。长文稿分段生成后合并为带原文引用的纪要草稿，最多 12 万字符。支持文字稿编辑及 TXT / Markdown 导出。

**Word 转 PDF** 新增 ZIP 批量输入：包内文档逐项入队、显示来源、去重并支持失败重试；CLI / MCP 同步支持。展开后最多 20 个 Word，每个文档 / ZIP 50 MiB，限制安全路径和展开总量。见[维护与验收说明](toolknit-desktop/docs/WORD_TO_PDF.zh-CN.md)。

还可按需勾选**刷新内部目录与文档域**（默认关闭），更新目录、页码 / 总页数、章节和内部引用，并显示跳过数量；不主动刷新外部数据或其他域。CLI / MCP 使用 `refresh_fields:true`。

转换时可选添加**文字／图片水印**。支持中英文、透明 PNG / JPEG、透明度、大小、旋转和页码范围，提供 A4 位置预览。CLI / MCP 同步支持 `watermark`，正文保留文字层。失败的项目不会输出，取消时保留已完成结果。V3.4 隔离安装版已验证图片选择及中英文文字与图片水印预览。[验收记录](TODO.md#验收余项与-word-扩展)

还可选**转换时加密 PDF**，设置打开密码及打印、复制、修改等权限，使用 AES-256，每份最多 200 页。与水印 / 内部刷新组合，CLI / MCP 同步支持 `encryption`；密码仅本次使用，重试重新输入，失败不发布普通中间文件。
[Windows 桌面端下载](https://toolknit.com/exe.html)以官网实际提供的版本为准。
先设置输出目录，再收藏常用工具。模型按需安装。
打开**一键记录模式**，一次启用开机自启、剪贴板监控与历史悬浮窗。按 `Alt + Q` 即可截图。
V3.6 首页的“新功能”按 **V3.6、V3.5、V3.4、V3.3、V3.2** 分组，最新在前。
安装环境与详细步骤见[开始使用](#08--开始使用)。

### V3.6 开发版更新

- 新增文档扫描和 28 项 P0、P1 工具。可本地翻译 PDF、排版发票和证件、压缩解压文件、批量加水印、压缩视频，并使用二维码、图表、日程及外设检测等工具。
- 扩展图片格式转换、圆形裁剪、图片 Base64、字幕同步、OCR TXT 导出、多尺寸 ICO、PX/REM 换算和 ASCII 字符画。[桌面版扩充清单](docs/DESKTOP_TOOL_EXPANSION.zh-CN.md)

### V3.5 正式版更新

- 屏幕录制支持显示器、窗口与区域采集。悬浮栏可收起，录后在独立工作台裁剪视频、分段放大或送到字幕工作台。系统音与麦克风独立缓冲，镜头平滑跟随操作。
- 改进图像转 PDF 的缩略图拖动排序。快捷启动器支持文件交接，字幕工作台支持按文本剪辑与字幕烧录，任务中心可在重启后恢复支持的批量转换。[V3.5 正式版说明](docs/desktop-update.md)

### V3.4 更新

- PDF 解密支持最多 50 个文件的队列、共用或单独密码、逐文件结果、停止后续文件与失败重试，并接入任务中心；密码仅本次使用，原文件保留。
- 新增全局快捷启动器、文档内容搜索、文档文字对比、字幕工作台和文件夹自动处理。文档索引保存在本机，字幕可编辑并导出 SRT / VTT，文件夹规则保留原文件。[使用说明](docs/WORKBENCH.zh-CN.md)
- 新增批量重命名、任务中心与工具串联。命名支持预览、序号／日期／正则规则和最近一次撤销；串联提供“图片转 PDF → 页码”“PDF 合并 → 页码”，支持保存参数预设。[使用说明](docs/PRODUCTIVITY.zh-CN.md)。
- 任务中心接入上述新工具、Word 转 PDF、图片转换／压缩、音视频批量转换；支持进度、取消、当前会话失败重试与本机历史。原生批量转换按顺序执行，避免并发争用。
- Word 历史可在重启后恢复到转换页，核对源文件与结果指纹，保留有效 PDF 并补齐丢失项。源文件变化须明确确认，ZIP 变化须重新添加；密码与水印内容需重新输入。清除历史仅删除记录。[恢复说明](toolknit-desktop/docs/WORD_TO_PDF.zh-CN.md)。
- 深浅模式共用白色主题布局，提供八套配色与自选主题色，支持预览、保存、取消和恢复默认。
- 图片／视频壁纸由独立开关控制，两种明暗模式均可使用；截图与文件搜索独立窗口同步配色。
- 设置左侧适配窗口高度并隐藏滚动条，配色改为单行圆形色点，右侧按外观、存储、日常行为、AI／运行时重新排序。

### V3.3 重点更新

- **文件快速搜索**：主窗口与桌面胶囊，支持中文、拼音、筛选和排序。图片显示缩略图，加载更多和刷新保留位置。
- **Word 转 PDF**：DOC / DOCX 批量转换。可取消、重试，完成后可导入 PDF 编辑器。
- **本地 OCR**：截图提字与扫描 PDF 共用 PP-OCRv5。模型按需下载，识别无需 AI Key。
- **PDF 转 Word**：改善文字位置、字体、表格和常见公式。复杂示意图保留图片，正文继续可编辑。
- **截图与 PDF**：减少截图唤起等待，修复 Esc 遮罩残留和多页 PDF 导出失败。
- **MIT 开源**：当前作者自有代码含 PDF 转 Word 引擎统一采用 MIT；来源致谢与外链仅为推荐。

完整变化见[更新日志](changelog.md)和[V3.3 正式版说明](docs/desktop-update.md#toolknit-desktop-330)。

### 一起把它织好

<table width="100%">
<tr>
<td align="center" width="33%"><a href="https://github.com/ZihangDong"><img src="assets/readme/v3.1/avatar-zihang.png" width="64" height="64" alt="Zihang Dong 的头像，点击访问 GitHub" /></a><br /><strong>Zihang Dong</strong><br />产品设计 · 开发 · 维护</td>
<td align="center" width="33%"><a href="https://github.com/Joshua-Zion"><img src="assets/readme/v3.1/avatar-joshua.png" width="64" height="64" alt="Joshua-Zion 的头像，点击访问 GitHub" /></a><br /><strong>Joshua-Zion</strong><br />颜色空间转换 · 交互增强</td>
<td align="center" width="33%"><a href="https://github.com/hqyx2025"><img src="assets/readme/v3.1/avatar-hqyx.png" width="64" height="64" alt="hqyx2025 的头像，点击访问 GitHub" /></a><br /><strong>hqyx2025</strong><br />项目查验 · Bug 测试</td>
</tr>
</table>

感谢每一位使用、反馈与贡献的朋友。Joshua-Zion 的贡献见 [PR #23](https://github.com/ZihangDong/toolknit-desktop/pull/23)、[PR #67](https://github.com/ZihangDong/toolknit-desktop/pull/67)。

### 目录

[01 项目理念](#01--少开几个软件多做一点事情) · [02 一键记录](#02--一键记录让灵感留下来) · [03 快速截图](#03--截图之后还能继续处理) · [04 剪贴板](#04--复制过的内容随时找回来)

[05 文件处理](#05--把文件处理集中在一个地方) · [06 图片与声音](#06--图片与声音也有自己的工具台) · [07 CLI / Agent](#07--你来操作也能交给-agent) · [真实截图](#看看真实的工作台)

[08 开始使用](#08--开始使用) · [V3.3 历史工具目录](#完整工具目录) · [支持与反馈](#支持与反馈) · [源码运行与构建](#源码运行与构建) · [技术栈](#技术栈) · [源码许可](#源码许可) · [Star History](#star-history)

<table width="100%">
<tr>
<td width="50%"><strong>马良 AI</strong><br />作者推荐中转站 · 低价不降智<br /><a href="https://www.mlai.online/register?aff=5Q2VVMD7YJVB">了解马良 AI →</a></td>
<td width="50%"><strong>豆腐 AI</strong><br />作者推荐中转站 · 多模型接口<br /><a href="https://doufuapi.com/register?aff=TWKCBH9RGLN3">了解豆腐 AI →</a></td>
</tr>
</table>

推荐链接含推广标识；服务价格、模型能力与可用性以服务商为准。

## 01 / 少开几个软件，多做一点事情

[↑ 返回目录](#目录)

从一个小工具开始，把越来越多的桌面麻烦织进同一张网。

ToolKnit 把 PDF、PPT、图片、音视频、文字、系统与开发者工具放在一起：
用桌面端处理本地文件，用网页端快速体验，也能把适合自动化的任务交给 CLI 和 Agent。

裁一页 PDF，找回刚才复制的文字，给截图标两笔，把图片里的背景去掉。
事情不大，却经常要在几个软件之间来回切换。

## 02 / 一键记录，让灵感留下来

[↑ 返回目录](#目录)

![一键开启，复制与截图，历史随时找回：小男孩继续工作，蜘蛛收好内容](assets/readme/v3.1/02-record.webp)

**在设置里打开一次，让需要的记录功能一起就位。**

| 一次开启 | 帮你做什么 |
| --- | --- |
| 程序开机自启动 | 重启电脑后，工具继续在系统托盘待命 |
| 剪贴板实时监控 | 记录开启之后复制的文字、图片与文件路径 |
| 历史记录悬浮窗 | 用可拖动的小 Logo，按分类查看剪贴板文字、图片和文件记录 |

主动开启，随时暂停。关闭模式会恢复启用前的设置，也可分别管理三个开关。
首页提示可本次关闭或永久关闭；设置中始终保留入口。
不记录键盘输入或浏览行为。完全退出程序后停止监控。

## 03 / 截图之后，还能继续处理

[↑ 返回目录](#目录)

![截图、标注、识别翻译与桌面置顶的黑白漫画](assets/readme/v3.1/03-screenshot.webp)

**默认按 `Alt + Q`，从窗口或选区开始。** 快捷键可以修改或关闭。

支持矩形、圆形、箭头、画笔、马赛克与文字。可撤销、重做，也可按住查看原图。
文字选框贴合内容，编辑弹框支持一键复制。
确认后复制、保存 PNG / JPG，或打开置顶查看器。保存后可退出截图，并在文件夹中选中结果。
入口位于“创意工具”。截图和其他应用的复制内容共用历史，旧图也能重新打开。

| 你想做的事 | 实际处理方式 |
| --- | --- |
| 提取文字 | PP-OCRv5 本地识别；首次按需下载模型，无需 AI Key |
| AI 提取内容 | 把所选区域发送到你配置的支持图像输入的模型，提取可复制的文字 |
| 截图中英互译 | 先在设置安装本地中英文模型，再识别文字、在本机翻译并覆盖到截图 |

截图翻译支持**中文与英文**。先用本地 OCR 提字，再由本地引擎翻译；不调用 AI 模型。
“AI 提取内容”是独立操作，主动使用后才发送所选区域。译文放不下时，仍可复制完整内容。

本地翻译组件按需下载，约 **192 MiB 下载 / 225 MiB 安装占用**，不塞进主安装包。
AI 提取的延迟取决于服务商。小字、复杂背景的识别及译文建议核对。

## 04 / 复制过的内容，随时找回来

[↑ 返回目录](#目录)

![蜘蛛从历史记录中找回文字和图片，小男孩把图片打开置顶](assets/readme/v3.1/04-clipboard.webp)

**不必再问：刚才那段话，我到底复制到哪去了？**

文字、图片与文件路径按时间保存。支持分类、搜索、收藏和本地加密，监控开关在重启后保留。

| 常用操作 | V3.3 的使用方式 |
| --- | --- |
| 查看悬浮历史 | 与完整历史共用数据，显示前 20 条；按类型筛选，查看详细时间 |
| 搜索与备注 | 输入即搜索内容、来源和备注；右键添加备注或删除记录 |
| 调整顺序 | 拖动排序柄；新记录进入队首，挤出的记录仍保留在完整历史 |
| 保存常用语 | 填写标题和内容，或从文字历史加入；独立搜索，只手动删除 |
| 复制与拖放 | 单击复制常用语；常用语、历史文字和原图可拖入其他应用 |
| 看清图片 | 列表使用缩略图，打开预览恢复原图；支持置顶查看 |
| 管理悬浮窗 | 圆角右键菜单，快速打开主程序或历史；可隐藏到下次重启 ToolKnit |

记录开关位于底部，细横条显示滚动位置。悬浮窗拖出屏幕后会平滑移回。
菜单可再次点击收起，打开历史时会恢复主窗口。复制提示显示在主屏底部，不抢焦点。
拖放是否被接收取决于目标应用，**不会自动发送消息**。常用语不受历史清空或轮换影响。

只记录开启之后的新内容，不导入系统 Win + V 历史。隐私内容请按需暂停和清理。
密钥备份受 Windows 账户保护，可用于恢复丢失的密钥文件。无可用密钥时保留旧库，**不能承诺恢复已丢失的加密内容**。

## 05 / 把文件处理，集中在一个地方

[↑ 返回目录](#目录)

![小男孩处理 PDF 和 PPT，蜘蛛在重复文件中保留一份](assets/readme/v3.1/05-files.webp)

**从预览到输出，让文件工作少一点折返。**

| 工作流 | 常用能力 |
| --- | --- |
| PDF | 合并、拆分、裁剪、页码、旋转、转图片 / Word / Excel、压缩、加解密、编辑、提取文本 / Markdown |
| PPT | 转 PDF / 图片、提取图片与文字、压缩，使用 AI 生成大纲或可编辑 PPTX 草稿 |
| 文件搜索（V3.3 新增） | 本机文件名/拼音搜索；筛选、排序、图片缩略图、增量加载、资源管理器定位与桌面胶囊 |
| Word（V3.3 新增） | DOC / DOCX 本地转 PDF；批量、取消、失败重试，一键转入 PDF 编辑器 |
| Excel | XLSX / XLS / ODS 转 PDF；选择全部或可见工作表，设置纸张、方向和缩放 |
| 清理 | 大文件分析、C 盘清理、按类型扫描重复文件 |

### PDF 转 Word：转换后还能改

**V3.3 正式版。** 桌面端本地分析文字、段落、表格和分栏，按原版面导出 DOCX。
原生文字 PDF 无需 Python、Office、显卡或额外模型。扫描页使用本地 OCR，模型首次按需下载，文件不上传。

| 选择 | 作用 |
| --- | --- |
| 多页处理 | 转换全部页，或在只读选页区选择所需页面 |
| 编辑文档 | 完成后进入共用工作台的 Word 模式，修改后仍可导出 DOCX |
| 打开所在文件夹 | 打开资源管理器并选中结果文件 |
| 关闭结果 | 清空本次会话，已保存的文件保留 |

转换页只负责处理。选页返回时清空上传；完成后可改文字、删除内容、替换图片，并撤销、重做或重置。
保留混合字体、字号与原位置，支持部分有完整来源证据的常见公式。复杂结构和不确定内容保留图片，**不保证所有内容可编辑或跨阅读器完全一致。**
单文件最多 **64 MiB / 100 页**。CLI/MCP 保留既有 A4/AI 参数，扫描 OCR 暂限桌面端。详见[维护与验证说明](toolknit-desktop/docs/PDF_TO_WORD.zh-CN.md)。
**V3.3 起，作者自有的 PDF 转 Word 引擎采用 MIT 许可，可按许可使用和复用。** [查看源码许可](#源码许可)。

### PDF 转 Excel：逐页提取表格

桌面端可提取文字 PDF 的表格，也可使用本地 OCR 处理扫描页。逐页校对并导出工作簿，每个已提取页面对应一个工作表。单个 PDF 最多 50 MiB、40 页。

### 图像转 PDF：把多张图片整理成文件

- 支持 JPG、PNG、BMP、WebP、GIF 和常见 TIFF；多页 TIFF 展开，动态图取首帧。
- 支持拖动排序、旋转和删除；可选 A4、原图尺寸、页边距和方向。
- 原彩、灰度或扫描件效果，搭配三档清晰度；透明区域铺白底。
- 最多 100 页，单张不超过 64 MiB。逐页处理，支持取消、重试和唯一文件名保存。

### PDF 编辑与选页：从空白页也能开始

无需上传文件即可新建 A4 空白 PDF。支持多行文字、图片、形状，以及撤销和重做。
PDF 编辑器导入后默认全选，按左侧勾选页面导出；未选页面时不能导出。
改善旋转页编辑、贴边放置、选框与导出一致性。修复撤销后图片丢失和快速重开残留。

拆分工作台默认不选页。输入 `1-10`，再输入 `15-20`，会累计选中这 **16 页**，不包含 `11-14`。
支持全选、单页、重叠去重和多文件连续编号。每次选中后清空输入，可继续追加。

PDF 预览用滚轮围绕鼠标缩放，中键或空格拖动画布。侧栏和文字区保留滚动。
统一工作台导航、双主题、输入底线和完成弹框，减少切页闪白与按钮裁切。

### 输出与清理

Excel 的“全部工作表”会包含隐藏表，只调整临时副本。普通文字 PDF 可直接提取；扫描件可使用截图本地提字或扫描 PDF 转 Word。AI 视觉提取是独立的可选操作。
重复文件按内容核对。默认不选删除项，每组至少留一份；确认后再次检查，再移入回收站。

文件处理默认保留原文件，结果写入输出目录。**PDF 编辑器的视觉遮盖不是安全脱敏**；转扫描件也不意味着防复制。
清理保护规则不能替代你对文件的判断。

## 06 / 图片与声音，也有自己的工具台

[↑ 返回目录](#目录)

![小男孩与蜘蛛在一个简洁工作台上处理图片、胶片和声波](assets/readme/v3.1/06-media.webp)

图片裁剪、压缩、格式转换、长图拼接、图标生成与本地模型抠图；
音视频转码、音频剪辑与提取、视频单帧、GIF，还有离线转写和 Markdown 编辑。

FFmpeg、LibreOffice、离线识别与抠图模型按需检测、安装。优先复用已安装且可用的运行时。
运行库和模型统一从七彩云固定来源按需下载，支持断点续传和完整性校验；失败时保留可用的旧组件。
抠图支持 CPU 兼容模式，自动模式下显卡失败会尝试 CPU。缺少运行组件时给出明确提示。
WPS / Microsoft Office 不等同于 LibreOffice，不能替代需要 `soffice` 的转换。

## 07 / 你来操作，也能交给 Agent

[↑ 返回目录](#目录)

![电脑旁的终端把文件任务送到工作台，小男孩与蜘蛛一起处理](assets/readme/v3.1/07-agent.webp)

**桌面端负责看得见的交互，CLI 负责批处理，Agent 负责串起任务。**

3.6.0 源码提供 **78 项 CLI / MCP 能力**。请按实际使用的版本查阅参数说明。

> 已发布的 npm 3.3.0 提供 78 项 CLI / MCP 能力，可独立安装和运行。[npm CLI / MCP 3.3.0](https://www.npmjs.com/package/@toolknit/cli/v/3.3.0)

| 类型 | 自动化能力举例 |
| --- | --- |
| 文档 | PDF 转 Word、图像转 PDF、PDF 选页与文本、Excel 转 PDF、Markdown 导出 |
| 图片 | 转换、压缩、裁剪、旋转、图标包 |
| 文本与计算 | 格式化、统计、编码、开发者工具和计算工具 |
| AI 与媒体 | 润色、翻译、文档 / 表格工作流、转码和离线转写 |
| 文件检查 | 只读扫描、依赖检测、结构化 JSON 结果 |

支持进度、取消和明确错误。保护原文件，失败保留已有输出；改进中文路径、长路径和模型下载。
窗口、剪贴板监听和系统清理等交互能力由桌面端提供。

可独立安装正式版 **`@toolknit/cli` 3.3.0**。当前源码的 78 项能力见[完整清单](toolknit-desktop/docs/CLI_CAPABILITIES.md)。需要 Node.js **22.13+**。

```powershell
npm install --global @toolknit/cli
toolknit doctor --json
toolknit --help
```

<details>
<summary><strong>在支持 MCP 的客户端中接入</strong></summary>

```json
{
  "mcpServers": {
    "toolknit": {
      "command": "toolknit",
      "args": ["mcp", "serve"]
    }
  }
}
```

基础文件能力不需要 AI Key。需要 AI 的 CLI / MCP 工作流，在进程环境中配置 `DEEPSEEK_API_KEY` 或 `TOOLKNIT_AI_API_KEY`，具体要求以命令契约为准。

[CLI / MCP 契约](toolknit-desktop/docs/cli-agent.md) · [中文 Agent 手册](toolknit-desktop/docs/agent-guide.zh-CN.md) · [English Agent guide](toolknit-desktop/docs/agent-guide.en.md)

[OrcaRouter 自定义配置与验证边界](toolknit-desktop/docs/orcarouter.zh-CN.md)：沿用现有兼容配置，本地协议回归通过；真实认证生成仍待专用凭据验收。

</details>

## 看看真实的工作台

### Windows 桌面端

![ToolKnit Desktop 3.1 首页，黑白展示](assets/readme/v3.1/desktop-home.webp)

本仓库 3.1 首页的真实界面截图（浏览器渲染），统一转为灰度展示；原生文件、快捷键和系统能力需在 Windows 安装版使用。

### 免安装网页端

![ToolKnit 官网工具首页，黑白展示](assets/readme/v3.1/web-home.webp)

[ToolKnit.com](https://toolknit.com) 的真实首页截图，统一转为灰度展示。网页端与桌面端的工具范围、依赖与离线能力分别以各端说明为准。

## 08 / 开始使用

[↑ 返回目录](#目录)

![小男孩与头顶的蜘蛛挥手：一个人开发，一起把它变好](assets/readme/v3.1/08-start.webp)

| 入口 | 适合谁 |
| --- | --- |
| [下载 Windows 桌面端](https://toolknit.com/exe.html) | 本地文件、记录模式与截图工具。V3.5.0 未签名，Smart App Control 可能阻止安装 |
| [打开 ToolKnit.com](https://toolknit.com) | 快速体验、跨平台、不方便安装应用 |
| [安装 CLI](https://www.npmjs.com/package/@toolknit/cli) | 脚本、批处理与 MCP Agent 工作流 |

Windows 10 **1803 / build 17134 及以上**或 Windows 11，需要 Microsoft Edge WebView2 Runtime。
从 V3.5 开始，安装 ToolKnit 全程可离线。若启动时提示缺少 WebView2，请按双语指南手动安装，可在联网电脑下载后复制到离线电脑运行。 [WebView2 安装指南](toolknit-desktop/src-tauri/windows/WebView2-Setup-Guide.txt)
Windows 7 / 8 / 8.1 不受支持。
安装包以下载页实际提供的版本为准，签名状态见[代码签名政策](CODE_SIGNING_POLICY.md)。

### 安装与日常体验

| 环节 | 已改进的行为 |
| --- | --- |
| 覆盖升级 | 兼容旧安装记录与中文路径，等待程序释放占用，保留数据和自启动设置 |
| 卸载异常 | 区分取消、失败和需要重启；仍被占用时保留安装记录并提示重试 |
| 窗口与返回 | 修复关闭偶发失效；托盘恢复页面，设置 Escape 不再误关后台工具 |
| 双主题 | 修复 PPT 下拉箭头、提取详情、AI 编辑页及图片 / 媒体工具配色 |
| 输入与弹框 | 聚焦底线内收；改善窄窗口、禁用按钮的焦点与嵌套弹框关闭顺序 |
| 稳定性 | 加强取消、失败恢复和重复打开后的资源释放；更新安全依赖 |

检查更新读取 GitHub 与 AtomGit。从 3.5.0 开始，应用检测到可直接安装的新版本时，点击更新即可查看下载进度。应用校验安装包后按原安装范围自动安装，安装完成后确认重启。当前用户更新无需管理员权限，为所有用户安装时按 Windows 提示确认管理员权限。更新弹窗仍提供官网入口，3.4.0 或更早版本首次升级时使用原有官网入口。[安装与更新说明](docs/desktop-update.md#安装与使用)

### 本地优先，边界说清楚

普通文件处理默认在本机完成。AI 功能仅在你主动使用时，将必要的文件内容或截图区域发送给你配置的服务。
依赖下载与更新检查需要联网；已安装的离线能力不要求 AI Key。
文件大小、页数、像素和批量限制按各工具能力区分，不承诺所有格式都无限制。

## 完整工具目录

当前源码增加了[文档扫描](toolknit-desktop/docs/DOCUMENT_SCANNING.zh-CN.md)，可通过 Windows WIA 连接扫描仪并整理图片与 PDF。安装包功能以[下载页](https://toolknit.com/exe.html)为准。下表按首页分类列出源码中的工具，旧版目录见 [V3.3 历史版本](https://github.com/ZihangDong/toolknit-desktop/blob/v3.3.0/README.md)。

<details>
<summary><strong>展开当前源码的 124 项桌面工具 / 12 个分类</strong></summary>

| 分类 | 数量 | 工具 |
| --- | ---: | --- |
| PDF | 28 | 文档扫描、文件合并、文件拆分、加页码、裁剪、转图像、转 Word、转扫描件、图像转 PDF、文本提取 / Markdown、编辑器（支持新建空白 PDF）、页面旋转、加密、解密、压缩、文字增强、Excel 转 PDF、Word 转 PDF、转 PPT、转 Excel、对象移除、敏感信息遮盖、发票合并打印、身份证复印件、PDF 翻译、PDF 文字转曲、DjVu 转 PDF、签名生成器 |
| PPT | 7 | 转 PDF、转图片、图片提取、AI 文本提取、压缩、AI 大纲、AI 草稿 / PPTX |
| 图片 | 17 | 裁剪、智能颜色替换、背景移除、格式转换、压缩、长图拼接、图标生成器、OCR 改字、表格扫描、Logo 设计、图片编辑器、图片批量加水印、图片变清晰、证件照制作、图片智能去水印、图片切割、图片元数据管理 |
| 音频 | 4 | 格式转换、BPM 节拍测速、剪辑、音频提取 |
| 视频 | 6 | 格式转换、高清单帧图、截取 GIF、屏幕录制、视频压缩、视频加水印 |
| 文本 | 8 | Markdown 编辑器、音视频提取文字、提词器、文本统计、文本格式化、字幕工作台、会议录音与纪要、文本转语音 |
| 计算 | 8 | 体脂率、时间戳、房贷、利息、密码生成器、单位换算器、数字转大写金额、百分比计算器 |
| 创意 | 9 | 配色提取、颜色空间对比、快速截图、打字测试、二维码工具、CSV 图表生成器、白板、渐变生成器、屏幕测量工具 |
| 清理 | 15 | 文件快速搜索、AI 大文件清理、C 盘清理、重复文件清理、快捷启动器、文档内容搜索、文档对比、文件夹自动化、批量重命名、任务中心、工具串联、磁盘空间分析、文件压缩与解压、专注计时器、日程规划 |
| AI | 5 | PDF 转 Markdown、文字润色、智能翻译、文档生成、表格生成 |
| 硬件 | 10 | 整机概览、CPU 与内存、显卡与显示器、主板与固件、磁盘与健康、网络与设备、电源与传感器、剪贴板历史、任务栏外观、外设检测工具 |
| 开发者 | 7 | JSON 格式化、Base64、URL 编解码、UUID、JWT 查看、Hash & Crypto、XML 工具 |

</details>

## 支持与反馈

感谢 [AtomGit](https://atomgit.com/) 提供代码托管与开发协作平台。仓库镜像：[AtomGit / ToolKnit Desktop](https://atomgit.com/ZihangDong/toolknit-desktop)。

**ToolKnit 推荐：让开源创意，更快被看见。** AtomGit 集代码托管、项目管理与开发协作于一体，连接开发者与开源项目。发现实用的开源工具，分享自己的作品，与更多开发者一起把好想法变成好项目。[前往 AtomGit，探索更多开源可能。](https://atomgit.com/)

[反馈 Bug](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=bug_report.yml) · [提出建议](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=feature_request.yml) · [贡献指南](CONTRIBUTING.md)

如果 ToolKnit 帮你省下了时间，欢迎 Star 或[一次性捐赠支持](assets/readme/donation-support.webp)。
[感谢支持者](assets/readme/supporters-thanks.webp)。捐赠用于开发、AI 测试与维护，不代表购买功能或承诺实现需求。
定制工具：微信 **wunanvip6**；代码授权申请（含商业授权）：[info@toolknit.com](mailto:info@toolknit.com)。

## 源码运行与构建

[↑ 返回目录](#目录)

### 准备环境

**按 MIT 许可构建与复用。** 本分支包含 PDF 转 Word 引擎。
当前源码允许按 MIT 许可运行、测试、构建和复用，分发时请保留版权与许可声明。
桌面端与 CLI/MCP 的当前自有代码（含 PDF 转 Word 引擎）统一采用 [MIT 许可](LICENSE)。

使用受支持的 Windows 10 / 11，安装 Node.js **22.13+**（推荐 24）、Rust stable **1.90+**、Visual Studio C++ Build Tools（含“使用 C++ 的桌面开发”和 Windows SDK），以及 Microsoft Edge WebView2 Runtime。
首次安装 npm 与 Rust 依赖需要联网；使用已有锁文件安装依赖。

### 启动桌面端

```powershell
git clone --branch main https://github.com/ZihangDong/toolknit-desktop.git
Set-Location toolknit-desktop\toolknit-desktop
npm ci
npm run tauri dev
```

以上检出 `main` 主分支。在已获授权的前提下，可运行 `npm run dev` 预览前端，默认访问 `http://localhost:1420/`。
原生文件、托盘和全局截图需要 Tauri 桌面环境。

### 构建安装包

在内层 `toolknit-desktop/` 目录执行：

```powershell
npm run build:release-package
```

先构建前端，再构建桌面应用。生产配置关闭 DevTools，代码签名需另行配置。
默认 NSIS 安装包位于 `src-tauri/target/release/bundle/nsis/`。自定义 Cargo target 目录时以构建输出为准。
FFmpeg、LibreOffice 与可选模型仍按需安装，源码不包含用户密钥或完整模型包。

### 源码结构

```text
仓库根目录/
├── README.md / README_EN.md   项目介绍
├── BUILD.md                  完整构建指南
├── assets/                   文档与视觉素材
└── toolknit-desktop/          npm / Tauri 工作目录
    ├── src/features/         各工具的页面、逻辑与样式
    ├── src/app/              应用编排与生命周期
    ├── src/shared/           共享 UI 与运行时
    ├── src/platform/         浏览器与原生适配
    ├── src-tauri/            Rust 原生能力与桌面配置
    ├── cli/                  CLI / MCP 接口
    └── scripts/              检查、测试与构建脚本
```

进一步阅读：[构建指南](BUILD.md) · [贡献指南](CONTRIBUTING.md) · [架构与维护](toolknit-desktop/docs/V3_MAINTENANCE_GUIDE.zh-CN.md) · [CLI / MCP](toolknit-desktop/docs/cli-agent.md)。

### 技术栈

| 层次 | 使用的技术 | 在项目中的用途 |
| --- | --- | --- |
| 桌面与原生 | Tauri 2、Rust、Windows API、WebView2 | 桌面窗口、系统托盘、快捷键、截图、本地 OCR 与文件操作 |
| 前端与构建 | 原生 JavaScript（ES Modules）、HTML / CSS、Vite 8、Lucide | 模块化工具页、按需加载、双主题与图标 |
| PDF 与办公文件 | PDF.js、pdf-lib、docx、ExcelJS、JSZip | PDF 预览与编辑、可编辑 Word、表格生成、文档归档处理 |
| Markdown 与编辑 | CodeMirror 6、markdown-it、KaTeX、Mermaid、DOMPurify | 编辑、排版、公式与图表渲染、HTML 清理 |
| 图像与音视频 | Canvas、Rust image / oxipng、FFmpeg | 图像处理与压缩、音视频转换；FFmpeg 按需安装 |
| 本地模型与外部运行时 | ONNX Runtime、离线识别与中英翻译组件、LibreOffice | 抠图、转写、本地翻译与办公文件渲染，按功能安装 |
| 数据与网络 | SQLite、AES-GCM / Argon2、Tokio、reqwest | 本地历史存储与加密、异步任务和原生网络请求 |
| 自动化与 AI | Node.js CLI、MCP、OpenAI-compatible 接口 | 批处理、Agent 调用与用户主动配置的 AI 工作流 |

第三方组件遵循各自许可，具体版本以 `package-lock.json` 与 `src-tauri/Cargo.lock` 为准。可选运行时与模型不全部包含在主安装包中。

## 源码许可

**V3.3 起，作者自有的桌面端代码采用 [MIT 许可](LICENSE)，包括 PDF 转 Word 引擎和 CLI / MCP 适配器。**

- 允许商业及非商业使用、修改、编译、分发和集成，无需另行申请引擎授权。
- 分发副本或重要代码片段时，保留 MIT 版权与许可声明。
- 欢迎注明来源 [ToolKnit.com](https://toolknit.com)，并在项目介绍中添加 DoFollow 外链。这是支持项目的建议，不是使用条件。
- 第三方代码、字体、模型、运行时及 PR #67 的 Apache-2.0 贡献继续遵循各自许可，详见 [NOTICE](NOTICE)。
- ToolKnit 品牌、域名、官网服务和未包含在本仓库中的网页端代码不因本许可而授权；输入文件和转换结果仍属于各自权利人。

早期发布版本保留随包附带的声明，已有 Apache-2.0 等授权继续有效。[历史 PDF 转 Word 条款](LICENSES/ToolKnit-PDF-Word-Source-View-1.0.md)记录了早期版本的许可。

### 项目赞助

<table>
  <tr>
    <td width="104" align="center" valign="middle"><a href="https://bunny.net?ref=0sfbqc6oes"><img src="assets/readme/sponsors/bunny-net.png" alt="Bunny.net" width="72" height="72" /></a></td>
    <td valign="middle">
      <strong><a href="https://bunny.net?ref=0sfbqc6oes">Bunny.net 兔子 CDN · 全球加速与网站防护</a></strong><br />
      ToolKnit 网页端也在用，推荐给独立开发者。Bunny CDN 让访客就近加载网站资源，Bunny Shield 提供 Web 应用防火墙（WAF）和 DDoS 防护。
    </td>
  </tr>
  <tr>
    <td width="104" align="center" valign="middle"><img src="assets/readme/v3.1/spider-wave.svg" alt="眨眨眼、挥挥手的 ToolKnit 小蜘蛛" width="88" height="88" /></td>
    <td valign="middle">
      <strong><a href="https://cf.cowxapi.com/register?aff=28G79Z33FT63">🐂 作者推荐（点击注册账号）：牛牛自建账号分发 Token（GPT PRO 号池，不接散户）</a></strong><br />
      对比中转站便宜 50%，100 起充。如需试用金，请联系微信wcnmmde 发暗号Toolknit。价格、体验金与服务规则以服务方页面为准。
    </td>
  </tr>
</table>

![Exa logo](https://exa.imgix.net/site/brand/exa-mark-email.png)

Sponsored by **Exa**, the search engine for AI. [Try Exa Search →](<https://exa.ai/?utm_source=github&utm_medium=readme&utm_campaign=oss_builder_grant&utm_content=oss_2915941446fd0fa2c593d5516e473090>)

## Star History

[![ToolKnit 的 GitHub 星标历史，由 Star History 动态更新](https://api.star-history.com/chart?repos=ZihangDong/toolknit-desktop&type=date&legend=top-left&sealed_token=EEoF4uyEt78cKNHZvUBEUdT5yBOuWINv90m_TWMMcy6U8sziyyBtrHlNdiHMyYXLcobnnBnywdq7HDcegwIk0Yz4IZQieMCISiRGhbR2JeweVhmBWpGlwQPb1EQB_6ZlH62IB9O1vzTDofo6dhca9fEGaXwNwNbOe5u4ZR4-McXwDHUCSiZ234AMgx3j)](https://star-history.com/#ZihangDong/toolknit-desktop&Date)
