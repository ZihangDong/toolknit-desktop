# 贡献指南

感谢你对 ToolKnit Desktop 的兴趣!我们欢迎所有形式的贡献,包括但不限于:

- 提交 Bug 反馈
- 提出新功能建议
- 改进文档
- 提交代码修复或新功能
- 翻译和国际化改进

## 如何贡献

作者自有代码自 V3.3 起采用 MIT 许可，包括 PDF 转 Word 引擎。贡献当前代码时适用下文的[贡献许可](#贡献许可)。

### 1. 提交 Issue

在提交 Issue 前,请先搜索是否已有类似问题。如果没有,请使用我们提供的 Issue 模板:

- [Bug 反馈](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=bug_report.yml)
- [功能建议](https://github.com/ZihangDong/toolknit-desktop/issues/new?template=feature_request.yml)

### 2. 提交 Pull Request

1. Fork 本仓库
2. 创建你的功能分支:`git checkout -b feature/amazing-feature`
3. 提交改动:`git commit -m 'Add amazing feature'`
4. 推送到分支:`git push origin feature/amazing-feature`
5. 提交 [Pull Request](https://github.com/ZihangDong/toolknit-desktop/pulls)

### 3. 开发规范

- 保持代码风格一致
- 提交前确保 `npm run tauri build` 能成功构建
- 不要提交敏感信息(API Key、密码、个人凭据等)
- 不要提交大模型文件、ffmpeg.exe、构建产物

### 4. 提交信息规范

提交信息使用中文或英文均可,建议格式:

```
<类型>: <简短描述>

<详细说明(可选)>
```

类型可以是:

- `feat`: 新功能
- `fix`: Bug 修复
- `docs`: 文档更新
- `style`: 代码格式调整
- `refactor`: 重构
- `perf`: 性能优化
- `chore`: 构建/工具相关

## 贡献许可

提交的新贡献应具备合法授权，并在未另行约定时采用 MIT。贡献者保留版权。第三方材料和既有 Apache-2.0 贡献保留原许可。欢迎在介绍中注明 ToolKnit.com，回链仅为推荐。[MIT 许可](LICENSE) · [第三方声明](NOTICE)

V3.2 历史许可允许查阅当时分发的 PDF 转 Word 引擎源码，也允许按应用条款使用官方发布包或官方测试包中的未修改引擎。如需从该历史源码运行、编译、测试或制作衍生代码，请联系 info@toolknit.com 确认书面授权与贡献条款。[历史引擎条款](LICENSES/ToolKnit-PDF-Word-Source-View-1.0.md)

## 行为准则

- 尊重每一位贡献者
- 保持友善和建设性的沟通
- 专注问题本身,不做人身攻击

## 联系方式

- GitHub Issues: [https://github.com/ZihangDong/toolknit-desktop/issues](https://github.com/ZihangDong/toolknit-desktop/issues)
- 网页端: [https://toolknit.com](https://toolknit.com)

再次感谢你的贡献!
