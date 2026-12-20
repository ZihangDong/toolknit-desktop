# 图像转 PDF 维护说明

图像转 PDF 自 V3.2 提供。桌面入口位于 PDF 工具，工具编号 `image-to-pdf`，懒加载根 `imagePdfOverlay`，初始化器 `initImagePdfTool`。自动化可调用 CLI `toolknit image to-pdf` 或 MCP `toolknit_image_to_pdf`，按传入的文件顺序生成 PDF。参数见[能力清单](CLI_CAPABILITIES.md)。

V3.5 中可拖动缩略图或排序把手换位。拖动时将指针停在长列表的上下边缘可连续滚动，也可聚焦把手后用上下方向键排序。导出遵循列表顺序。

## 责任与契约

- `features/image-to-pdf/core.js`：输入与页面预算、A4/原图纸幅、自然排序、旋转、质量规划和安全名称。
- `input.js`：浏览器读取及原生解码 adapter；`worker.js`：白底、摆放、扫描像素、编码、逐页 PDF 写出；`export.js`：结果导出和临时写入清理。
- `controller.js`：当前会话、导入事务、页列表、按需缩略图、预览 revision、取消、错误和结果交互。
- `core/image-dimensions.js` 从既有 PPT 图像核心提取无依赖的栅格尺寸读取，PPT 保留原接口；图像 PDF 不加载 JSZip。
- `core/pdf-scan.js`、`shared/scanned-pdf-writer.js` 被 PDF 转扫描件及图像 PDF 复用；旧 feature 核心/writer 仍转发，兼容已有调用。
- 新增原生命令 `inspect_image_pdf_input`、`read_image_pdf_page`、`open_image_pdf_result`，仅允许主窗口。检查返回 SHA-256、帧尺寸/分辨率与容量；读取核对摘要并返回二进制 PNG。全局信号量限制原生同时解码，阻塞任务持有许可直至结束。
- 保存复用 `begin/append/finalize/discard_pdf_enhance_write`，目录 `Image_PDF`，校验页数后原子发布唯一名称。

## 行为与限制

最多 100 页，单文件 64 MiB，输入合计 256 MiB，输出 100 MiB。原图最长边 32768、最多 4000 万像素；渲染最长边 8192、最多 1600 万像素。逐页转码，PNG 嵌入后及时释放解码通道，不累计全部完整 RGBA。

A4 按原像素比例等比居中，支持方向与 0/8/15 mm 页边距；原图模式读取 PNG、JPEG、WebP、BMP、TIFF 的有效物理分辨率，缺失时按 96 DPI。解析同时约束头部条目与数据范围，照片方向旋转后分辨率轴同步交换。原图尺寸超过 PDF 范围会提示使用 A4。小图不伪造细节，A4 画布仍保留足够像素表示实际边距。透明底为白色；GIF/WebP 首帧，TIFF 每帧一页。

常规 TIFF RGB/RGBA、灰度、16 位、CMYK、BigTIFF、多页及传真编码由受限解码器处理；特殊颜色编码（如 CMYK 加透明通道）会在导入时拒绝并给出转换建议。浏览器没有 TIFF 解码器，使用桌面端。扫描效果是图像外观处理，不执行 OCR、透视纠正或自动裁边。

浏览器与原生解码路径分别验证。桥接测试使用真实 Rust 解码结果、正式构建的 Worker 和隔离 Tauri IPC 夹具。真实 Rust 写入、qpdf 和 Windows 原子发布另行验证。完整安装版 WebView2 的导入、拖动和保存仍待实机确认。

## 验证入口

- `npm run test:image-to-pdf`：几何、顺序、预算、双语与入口契约、实际 PNG/JPEG PDF。
- `npm run test:image-to-pdf-browser`：正式构建双主题、双语、图像导入、两页换位、长列表拖动与边缘滚动、旋转、透明度、灰度/扫描、重置、重开和真实 PDF 重读渲染。
- `cargo test --manifest-path src-tauri/Cargo.toml image_pdf_tests --lib`：原生 TIFF、方向、透明度、摘要、范围与路径。
- `scripts/prepare-image-pdf-matrix.mjs` 创建合成矩阵；设置 `TOOLKNIT_IMAGE_PDF_MATRIX_ROOT` 指向该目录，显式运行 ignored 的 `image_pdf_format_matrix`。
- `scripts/test-image-pdf-native-bridge.mjs` 消费原生解码矩阵并验证分块 IPC、保存失败/取消、结果按钮；随后显式运行 ignored 的 `image_pdf_native_publication_matrix` 检查真实保存。
- `scripts/test-image-pdf-resolution-browser.mjs` 使用同一矩阵比较实际浏览器 PDF 与原生物理尺寸，包括照片旋转、横纵 DPI 不同、PNG/JPEG/WebP/BMP；`test-image-pdf-print-quality.mjs` 使用 300 DPI 中文小字样本和 Poppler 检查高清嵌入像素与三档输出。

浏览器排序测试为每次运行在 `tmp/test-runs/` 下创建独立目录。旧格式矩阵、桥接与打印质量脚本使用 `tmp/v32-pdf-creation/`。历史门禁结果和未覆盖环境见各轮方案记录。
