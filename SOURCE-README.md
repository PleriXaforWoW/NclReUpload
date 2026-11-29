# NCL V1.0.7 源代码

这是 NCL（Nexus Craft Launcher）V1.0.7 的完整源代码，与 GitHub Release 中的
`NCL-V1.0.7-win64.zip` 编译包对应。

## 开源许可

源码遵循 **MIT 许可证**（见根目录 `LICENSE`）。
分发版相关的约束声明见 `DISTRIBUTION-NOTICE.md` —— 该声明不收回 MIT 授予的任何权利：
您可以自由使用、修改、闭源、商用、改名、再分发源码，不强制开源衍生版、不强制保留原项目名。
唯一要求：不提取/滥用内置第三方凭证、不冒充官方、不用于恶意破坏。

## 目录结构

- `main/` —— Electron 主进程（启动、下载、模组、存档、AI 诊断、下载选择等）
- `renderer/` —— 界面（index.html / renderer.js / styles.css，含「关于—法律条款」全文）
- `assets/` —— 图标与皮肤资源
- `ai/ort/` —— AI 报错分析运行时（ort wasm）
- `build/` `tools/` —— 构建脚本（electron 打包、密钥注入等）
- `test/` —— 测试脚本
- `dotnet/` —— .NET 版实现（独立分支，非本 Electron 版依赖）

## 构建

```bash
npm install
npm run setup:electron      # 下载 Electron 运行时
npm run build:ai-runtime    # 构建 AI 运行时（需 esbuild）
node tools/build-electron.js
```

构建产物为可直接运行的 Electron 应用。详细见 `tools/README.md`。

## 版本

版本 1.0.7。主进程版本号在 `main/main.js` 的 `LAUNCHER_VERSION`，
元数据在 `package.json`，界面版本徽章在 `renderer/index.html`。
