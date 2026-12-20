# ToolKnit Desktop 构建指南

本文档面向希望从源码运行或构建 ToolKnit 桌面端的开发者。

桌面端自有代码（含 PDF 转 Word 引擎）采用 MIT 许可，按该许可编译、测试、修改与分发时请保留版权与许可声明。第三方组件与历史授权适用各自条款。 [LICENSE](LICENSE) · [NOTICE](NOTICE)

## 环境要求

- Windows 10/11
- [Node.js](https://nodejs.org/) `22.13.0` 或更高版本，建议使用 Node.js 24（与 CI 一致；满足桌面端和 CLI/MCP 的版本要求）
- [Rust](https://www.rust-lang.org/tools/install) stable `1.90` 或更高版本，与当前锁定的 Windows 依赖要求一致
- Visual Studio C++ Build Tools，安装“使用 C++ 的桌面开发”及 Windows SDK
- Microsoft Edge WebView2 Runtime，用于运行桌面窗口
- 稳定网络连接，用于下载 npm、Rust 依赖，以及按需下载 FFmpeg/离线识别模型

## 项目位置

仓库根目录用于 README、素材、协议和发布文档；桌面端源码位于内层目录：

```text
toolknit-desktop/
└── toolknit-desktop/
    ├── src/
    ├── src-tauri/
    ├── cli/
    ├── docs/
    └── package.json
```

## 开发模式

```powershell
git clone https://github.com/ZihangDong/toolknit-desktop.git
Set-Location toolknit-desktop\toolknit-desktop
npm ci
npm run tauri dev
```

开发服务器启动后会自动打开应用窗口。前端代码修改后会热更新；Rust/Tauri 后端代码修改后通常需要重新编译。

## CLI 本地测试

```powershell
Set-Location toolknit-desktop\toolknit-desktop
npm ci
npm run cli -- doctor
npm run cli -- help
npm run cli -- help pdf split
```

- [CLI / MCP 使用说明](toolknit-desktop/cli/README.md)
- [中文 Agent 手册](toolknit-desktop/cli/guides/agent-guide.zh-CN.md)
- [English Agent Guide](toolknit-desktop/cli/guides/agent-guide.en.md)

## 生产构建

```powershell
Set-Location toolknit-desktop\toolknit-desktop
npm ci
npm run build
npm run build:release-package -- --bundles nsis
npm run test:native-loader
```

Windows 构建后检查实际 EXE 的普通与延迟导入，防止文件搜索的 C++ 核心额外依赖 `MSVCP140.dll` 等运行库，导致干净系统无法启动。搜索桥接使用静态 CRT；内存的分配和释放留在同一 FFI 侧。

构建产物位于：

- 可执行文件：`toolknit-desktop/src-tauri/target/release/toolknit-desktop.exe`
- 通用 NSIS 安装包：`toolknit-desktop/src-tauri/target/release/bundle/nsis/toolknit-desktop_VERSION_x64-setup.exe`，支持选择当前用户或所有用户安装。

准备正式发布时，从内层 `toolknit-desktop/` 运行 `./scripts/bundle-current-user-installer.ps1`，用同次构建的可执行文件生成 `toolknit-desktop_VERSION_x64-current-user-setup.exe`。两个包都输出至 `src-tauri/target/release/bundle/nsis/`。发布门禁分别验收两个包并写入各自的 SHA-256 文件。 [正式安装包验收](toolknit-desktop/docs/RELEASE_INSTALLER_GATE.zh-CN.md) · [发布维护](docs/desktop-update.md#发布维护)

## FFmpeg 与离线模型

ToolKnit 不要求把 FFmpeg、OCR 或 Whisper 模型提交进仓库。桌面端在相关功能中提示按需下载，运行时与模型统一使用七彩云固定分发地址，并校验大小与摘要。

如果你正在开发音视频相关能力，可先在桌面端设置页下载依赖；也可以使用 CLI 的依赖检查能力确认状态：

```powershell
npm run cli -- doctor
```

不要提交以下内容：

- `ffmpeg.exe`
- Whisper 模型文件
- 构建产物
- 用户输出文件
- API Key、Token、密码或个人凭据

## 常见问题

### 构建时提示依赖缺失

先执行：

```powershell
npm ci
npm run cli -- doctor
```

如果是音视频工具缺少 FFmpeg，请进入桌面端设置页下载，或按 CLI 提示补齐依赖。

### Rust 编译很慢

首次编译需要下载和构建较多依赖，时间会比较久。后续增量编译会明显变快。

### 提示 exe 正在运行无法覆盖

关闭 ToolKnit 窗口后它可能仍在系统托盘后台运行。请从 Windows 右下角托盘菜单显式退出，或在开发机上执行：

```powershell
taskkill /F /IM toolknit-desktop.exe
```

### 网络问题导致依赖下载失败

应用依赖下载失败时，请在设置中检查状态并重试，同时核对本机代理和网络。源码构建使用的 Rust crates 与应用模型分发不同，可按开发环境需要配置 Cargo 镜像。

## 需要帮助

- [README.md](README.md)
- [GitHub Issues](https://github.com/ZihangDong/toolknit-desktop/issues)
- [toolknit.com](https://toolknit.com)
