# 正式 NSIS 安装包上传前验收

## GitHub Actions 安装验收

通过生产浏览器、原生内存和其他发布检查后，CI 构建通用 NSIS 安装包，再用 `scripts/bundle-current-user-installer.ps1` 为当前用户更新生成专用包。验收只接受本次构建、版本一致且 SHA-256 已核实的安装器和原生可执行文件。两包通过后，CI 各写一份 `.sha256`，默认上传至 GitHub Release 草稿。 [Release 工作流](../../.github/workflows/release.yml)

旧客户端按正式标签提示升级，不能等打标签后才准备官网下载。需要先验收时，从 main 手动运行 Release，填写预期版本标签并勾选 `candidate`。浏览器和安装验收固定在同一 main 提交，只上传 `desktop-candidate-<SHA>` 工作流产物，不创建标签或 Release。核对安装包、校验文件和第三方源码，确认下载入口可用后再发布同一提交与同一批文件，不用第二次构建产物覆盖已分发文件。

| 安装包 | 安装范围 | Windows 权限清单 |
| --- | --- | --- |
| `toolknit-desktop_VERSION_x64-setup.exe` | 通用，支持当前用户和所有用户安装 | `highestAvailable` |
| `toolknit-desktop_VERSION_x64-current-user-setup.exe` | 当前用户，供应用内更新使用 | `asInvoker` |

Tauri CLI 2.11.2 打包时会将原生 exe 中唯一的 `__TAURI_BUNDLE_TYPE_VAR_UNK` 改为 `__TAURI_BUNDLE_TYPE_VAR_NSS`，打包后恢复构建目录的原 exe，所以两者 SHA256 正常情况下不同。`verify-release-installer-payload.mjs` 用 7-Zip 只解出指定应用 exe，在内存中对同次构建原 exe 做这一次完整标记替换，要求其余每个字节完全一致。标记缺失、重复或任意其他差异均失败；报告同时保留原始构建与实际安装 payload 散列。`scripts/prepare-release-installer-acceptance.ps1` 检查两个安装器的权限清单和应用负载。两个安装包中应用 EXE 的 SHA-256 必须相同，安装后的可执行文件以此 SHA-256 校验。

仓库管理员须在 Actions repository variables 配置：

- `TOOLKNIT_UPGRADE_BASELINE_URL`：可信 HTTPS 来源的正式 Windows x64 NSIS 安装器。
- `TOOLKNIT_UPGRADE_BASELINE_SHA256`：该固定文件的 64 位十六进制 SHA256，独立核实后填写。
- `TOOLKNIT_UPGRADE_BASELINE_VERSION`：旧版 `x.y.z`，必须严格小于当前候选版本。

CI 在安装依赖和正式构建前检查三个固定基线值。更换升级基线时同时更新地址、散列和版本。旧包下载后须通过 SHA-256 校验，才能用于升级验收。

CI 分别对两个安装包运行 `scripts/qa-release-installer.ps1`。当前用户更新包使用 `-CurrentUserUpdateAsset`，按实际更新场景传入原安装目录。两轮均在当前用户安装范围内验证以下步骤。

1. 将候选包静默安装到包含空格和中文的目录，核验 HKCU 版本、安装路径、可执行文件 SHA-256 和随包的 WebView2 指南。
2. 在真实交互桌面启动应用，通过原生窗口句柄、对应 WebView2 子进程和 UI Automation 的文档/首页元素验证页面已渲染，并截图。
3. 卸载后安装真实旧版本，在实际 KnownFolder 的核心配置和应用/WebView 数据目录写入合成数据。
4. 用同一候选包升级，核验旧安装位置、版本、可执行文件及所有合成数据散列；再次启动首页。
5. 默认卸载后核验可执行文件和注册项移除，用户数据仍保留。

正式构建不启用 `qa-devtools` 或调试端口。该门禁验证安装生命周期与首页，不能替代每项工具的功能测试，也不覆盖所有历史版本、每台硬件或所有 Windows 策略。

GitHub 托管 runner 必须提供真实交互桌面，Session 0 会导致验收失败。截图是补充证据，屏幕捕获不可用时记录原因，窗口、WebView2 和 UI Automation 首页检查仍为硬断言。验收结果以对应候选包的 `release-installer-acceptance` 工作流证据为准。

## 发布分发校验

将通过验收的两个安装包上传到七彩云 `release/vVERSION/` 后，从内层 `toolknit-desktop/` 运行以下命令，重新下载两包并核对大小及 SHA-256。

```powershell
node scripts/verify-update-distribution.mjs '<通用安装包路径>' '<当前用户安装包路径>'
```

通过后公开上游 GitHub Release，并在同一命令末尾加 `--published`，核对正式 Release 的文件名、大小及 SHA-256。该命令由发布维护者另行执行。 [发布维护步骤](../../docs/desktop-update.md#发布维护)

## 本机虚拟机验收（通用包）

`scripts/qa-release-installer-vm.ps1` 在隔离来宾中验收通用包，旧版升级使用通用包的 `/CurrentUser /UPDATE` 路径。它要求项目临时目录内、关机且无联网交换机的 QA 父 VM，以新差分盘创建独立来宾。脚本通过 PowerShell Direct 复制指定安装包，核对来宾 UUID 和默认网关状态，再用已登录桌面的 InteractiveToken 执行。结束后移除临时 VM 注册，保留差分盘和证据，并检查父盘 SHA-256 及关机状态。

从内层 `toolknit-desktop/` 执行，并将示例参数替换为当次实际产物、版本和已核实的散列。

```powershell
node scripts/verify-release-installer-payload.mjs `
  --installer '<本轮通用安装包绝对路径>' `
  --build-binary '<同次构建原始exe绝对路径>' `
  --output 'tmp/test-runs/本轮独立目录'
# 从以上 payload.json 读取 candidateBinarySha256，再执行：
./scripts/qa-release-installer-vm.ps1 `
  -CandidateInstaller '<本轮通用安装包绝对路径>' `
  -CandidateSha256 '<当次安装包SHA256>' `
  -CandidateBinarySha256 '<payload.json的candidateBinarySha256>' `
  -CandidateBuildBinary '<同次构建原始exe绝对路径>' `
  -CandidateVersion '<候选版本 x.y.z>' `
  -BaselineInstaller '<正式旧版包绝对路径>' `
  -BaselineSha256 '<已核实旧版安装包SHA256>' `
  -BaselineVersion '<旧版版本 x.y.z>' `
  -CredentialPath '<QA来宾凭据clixml路径>'
```

测试的 TEMP/TMP、日志、截图、安装路径和配置均放在该次测试目录下；正式应用自身使用来宾实际 KnownFolder，隔离边界是可丢弃虚拟机。报告保存在 `tmp/test-runs/release-installer-vm-<id>/`。本地历史包只可调试验收工具，不得作为当前版本的验收证据。

浏览器日常 CI 只上传 JSON 报告、日志和图片，明确排除 dist、FFmpeg fixture 和 Vite cache；失败时仍上传这些证据。
