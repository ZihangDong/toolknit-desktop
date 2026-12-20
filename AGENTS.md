# 临时测试产物

- 将临时测试输入、日志、截图、验收安装包和测试配置放在当前检出的 `toolknit-desktop/tmp/` 下。脚本运行时创建的测试目录使用 `toolknit-desktop/tmp/test-runs/`，并用独立子目录隔离各次运行。
- 需要独立检出时，把临时克隆或 Git worktree 放在仓库根目录的 `tmp/` 下。验收结束后，先保留需要的报告或改动，再用 `git worktree remove` 清理临时 worktree。
- 连接已启动的桌面应用做原生验收时，在同一个测试终端中将 `TEMP` 和 `TMP`（Unix 使用 `TMPDIR`）指向项目的 `toolknit-desktop/tmp/test-runs/`，再启动测试应用和验收脚本。应用继承这个目录，用它校验写入位置。
- 这两个 `tmp/` 目录均由 Git 忽略。它们随所属项目目录一起清理。要复现的固定测试样例仍放在 `toolknit-desktop/scripts/fixtures/`。
