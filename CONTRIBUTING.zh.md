# 参与贡献 URJARVIS（贾维斯）

[English](CONTRIBUTING.md) | 中文

感谢你为 **URJARVIS（贾维斯）** 作出贡献！我们欢迎社区提交问题反馈、Pull Request、Cordis 插件、工作站桥接工具与多语言文档翻译。

## 贡献方式

- **反馈问题与建议新功能**：在 [GitHub Issues](https://github.com/wukonai/urjarvis/issues) 提交复现步骤、操作系统环境与预期行为。
- **提交代码 Pull Request**：修复缺陷、增强跨电脑派活体验、扩展模型与工具集成，或打磨桌面端、Web 端与 CLI 交互体验。
- **构建与分享生态插件**：基于 Cordis 扩展点构建自定义插件，并在 GitHub 上添加 `urjarvis-plugin` 或 `dsh-plugin` 话题标签。
- **完善多语言文档**：持续改进根目录 12 国语言 `README` 与中英双语技术文档的准确性与可读性。

## 本地开发流程

安装依赖、构建产物并在提交 PR 前运行相关检查：

```sh
pnpm install
pnpm run build
pnpm run lint
pnpm exec vitest run packages/jarvis apps/desktop/tests/jarvis-brand.spec.ts
```

如果修改了 `jarvis/winbridge/`，请同步运行 Go 测试套件：

```sh
cd jarvis/winbridge && GOOS=windows GOARCH=amd64 go vet ./...
```

## Pull Request 规范

- 每个 PR 聚焦于单一逻辑变更，并为改动行为补充对应的单元测试。
- 严禁提交任何 API 密钥、私有内网 IP、账号凭据或本地会话记录。
- 修改中英双语成对的 `.md` / `.zh.md` 文档时，保持结构对齐并通过 `pnpm run verify-translation-pairing` 校验。
- 提交贡献即表示你同意所提交的代码遵循本仓库的 [MIT 许可证](LICENSE)（`jarvis/bot/` 目录下的改动遵循其 Apache-2.0 许可证）。
