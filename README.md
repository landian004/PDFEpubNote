# PDFEpubNote

PDFEpubNote 是一款面向 Windows 的本地 PDF / EPUB 阅读与笔记软件，版本 **1.0.1**。

它将“阅读、批注、记笔记”放在同一个窗口里：左侧阅读文档，右侧分屏显示批注与 Markdown 笔记；批注和笔记以侧车文件保存在原文档旁，**绝不修改原始 PDF / EPUB 文件**。界面支持中文 / English 随时切换。

## 功能特性

### PDF 阅读与批注

- 基于 PDFium 原生渲染（内置 `pdfium.dll`，无需单独安装），支持缩放、适应宽度、翻页、高分屏（HiDPI）高清渲染。
- 文本选择模式下拖选文字，右键或工具栏可高亮、添加批注、复制所选文本。
- 支持矩形、画笔（自由绘制）等区域批注，可调整批注颜色。
- 浏览模式下可手型拖拽页面，不触发文字选择。
- 批注列表可编辑说明文字，标题栏右键可删除批注；页面上的批注也可右键删除。

### 页面裁切（不改原文件）

- 可手动输入上 / 右 / 下 / 左裁切边距（pt）。
- 支持在页面上拖拽绘制裁切矩形，绘制时支持滚轮滚动及靠近页面上下边缘自动滚动。
- 支持“自动裁切（按文字）”：按文字范围裁去空白，左右约保留 1 个字符宽度的边距。
- 支持“所有页 / 仅当前页”范围，以及重置当前页 / 全部重置。

### Markdown 笔记

- 编辑区实时渲染 Markdown 预览。
- 可调整笔记字号（12–26）。
- 支持交换编辑区与预览区的位置、拖拽分隔条调整两者比例、显示 / 隐藏预览窗格。
- 可一键把当前批注以 Markdown 列表插入笔记光标处。
- PDF / EPUB 侧栏笔记保存为文档旁的 `.notes.md`；新建的独立 Markdown 笔记自动保存到用户文档目录下的 `pdf-note\notes\`。

### EPUB 电子书

- 支持解析 EPUB 电子书，使用目录（EPUB3 `nav` / EPUB2 NCX）导航。
- 支持字体选择（默认衬线 / 宋体 / 黑体 / 微软雅黑 / 楷体 / 仿宋 / 等线）、字号（14–32）、1–2 倍行间距、页边距（24 / 48 / 72 / 96px）。
- EPUB 阅读区占满窗格，支持隐藏 / 显示 EPUB 页面工具栏。
- 提供与 PDF 相同的批注和笔记面板：可高亮 / 批注 EPUB 文字，批注锚点按章节字符偏移保存，调整排版后仍能恢复高亮位置。

### 分屏与多文档

- 支持左右分屏与上下分屏，可交换文档与批注 / 笔记面板的位置，支持拖拽调整面板宽高。
- 多文档标签：可同时打开多个 PDF、EPUB 和 Markdown 笔记；右键标签可关闭，`+` 按钮可打开新文件或新建 Markdown 笔记。
- 空白页提供最近打开历史记录（最多 20 条），右键可移除条目。
- 底部状态栏：居中页码导航、目录按钮（PDF 书签 / EPUB 目录）、隐藏 / 显示顶部工具栏、隐藏 / 显示 EPUB 页面工具栏。

### 搜索、语言与关于

- 工具栏“搜索”按钮可搜索当前文档的：
  - PDF / EPUB 文字
  - 批注（原文摘录与批注说明）
  - 笔记
  - 独立 Markdown 笔记内容
- 搜索结果按“PDF 文字 / EPUB 文字 / 批注 / 笔记”分组，点击结果可跳转到对应页、章节或选中匹配文字。
- 工具栏语言按钮可原地展开列表，在 **中文 / English** 之间切换，并自动记忆选择。
- 关于页面显示版本、自动保存说明、新建 Markdown 笔记存储路径与作者邮箱。

## 系统要求

- Windows 10 / Windows 11 **64 位**
- 需要安装 **Microsoft Edge WebView2 Runtime**（Windows 11 通常自带；Windows 10 多数已随 Edge 安装）
- 当前发布版为 x64，不支持 32 位 Windows

## 下载与运行

发行包可从以下仓库获取：

- Gitee：<https://gitee.com/wei-zhang/pdfepub-note>
- GitHub：<https://github.com/landian004/PDFEpubNote>

发行包（`PDFEpubNote-v1.0.1-win-x64`）包含：

| 文件 | 说明 |
| --- | --- |
| `PDFEpubNote.exe` | 主程序 |
| `WebView2Loader.dll` | WebView2 加载库，必须与 exe 放在同一目录 |
| `WebView2 Runtime 安装说明.txt` | 运行要求、WebView2 Runtime 检测与安装、常见问题说明 |

运行步骤：

1. 将压缩包解压到任意可写目录（不要在压缩包内直接运行）。
2. 确保 `PDFEpubNote.exe` 与 `WebView2Loader.dll` 位于同一目录。
3. 确保系统已安装 Microsoft Edge WebView2 Runtime；若未安装，请参考 `WebView2 Runtime 安装说明.txt`：
   - 官方下载页：<https://developer.microsoft.com/microsoft-edge/webview2/>
   - 联网电脑可下载 Evergreen Bootstrapper；离线电脑可下载 x64 Evergreen Standalone Installer（约 100 MB 以上）。
4. 双击 `PDFEpubNote.exe` 运行。

> 说明：当前 exe 尚未代码签名，首次在别的电脑运行可能触发 Windows SmartScreen 提示，可选择“更多信息 → 仍要运行”。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+O` | 打开 PDF |
| `V` | 选择工具 |
| `H` | 高亮工具 / 高亮所选文字（浏览模式下不可用） |
| `R` | 矩形工具 |
| `P` | 画笔工具 |
| `Delete` / `Backspace` | 删除当前选中的批注 |
| `Esc` | 关闭弹层 / 取消当前操作 / 清除选择 |
| `+` / `=` | 放大 PDF |
| `-` | 缩小 PDF |

## 数据存储与隐私

- **原 PDF / EPUB 文件不会被修改**。
- 批注保存在原文件旁的独立 JSON 文件中：`<原文件名>.annotations.json`（PDF 与 EPUB 共用此格式）。
- 侧栏笔记保存在原文件旁：`<原文件名>.notes.md`。
- 应用内新建的 Markdown 笔记自动保存到用户文档目录下的 `pdf-note\notes\`（例如 `C:\Users\用户名\Documents\pdf-note\notes`）。
- 程序为离线本地工具，不上传文档、批注或笔记。
- 侧车文件写入需要原文件所在目录可写；只读目录或受保护目录可能保存失败，界面会给出提示。

## 技术栈与项目结构

- 桌面框架：Tauri 2
- 后端：Rust + PDFium（`pdfium-render` 0.9.7，`vendor/pdfium.dll` 内嵌）
- 前端：TypeScript + Vite
- 渲染：PDFium 原生渲染（Tauri）；浏览器开发模式回退 pdf.js
- 批注绘制：Konva
- Markdown：marked + DOMPurify
- EPUB 解析：纯前端 ZIP 解析（中央目录 + `DecompressionStream`）

```text
pdf-note/
├─ src/                    # 前端源码
│  ├─ main.ts              # 主界面、文档标签、批注/笔记/搜索/语言逻辑
│  ├─ pdfView.ts           # PDF 视图与渲染引擎适配（PDFium / pdf.js）
│  ├─ annotator.ts         # PDF 批注绘制与命中检测（Konva）
│  ├─ textSelection.ts     # PDF 文本选择与高亮
│  ├─ epub.ts              # EPUB 解析（章节、TOC、图片）
│  ├─ backend.ts           # 文件/侧车/应用笔记读写（Tauri 命令与浏览器回退）
│  ├─ i18n.ts              # 中文 / English 文案
│  ├─ types.ts             # 批注与文档类型定义
│  └─ style.css            # 界面样式
├─ src-tauri/              # Tauri / Rust 后端
│  ├─ src/lib.rs           # PDFium 渲染、文字提取、目录、裁切、侧车与应用笔记命令
│  ├─ src/main.rs          # 程序入口
│  ├─ vendor/              # pdfium.dll 与许可文件
│  └─ tauri.conf.json      # Tauri 配置
├─ index.html
├─ package.json
└─ vite.config.ts
```

## 从源码构建

### 环境要求

- Node.js（建议使用较新的 LTS 版本）与 npm
- Rust 工具链
- Tauri 2 在 Windows 上的构建依赖（WebView2、相应构建工具）
- Windows 环境

### 构建步骤

```powershell
# 安装前端依赖
npm install

# 浏览器开发模式（仅用于开发调试，地址 http://localhost:1420）
npm run dev

# 前端类型检查并构建
npm run build

# 桌面开发模式
npx tauri dev

# 构建发布版 exe（不生成安装包）
$env:CARGO_NET_OFFLINE = "true"   # 如需离线构建可设置
npx tauri build --no-bundle
```

构建产物位于：

```text
src-tauri/target/release/PDFEpubNote.exe
```

使用 GNU 工具链构建时，发布需同时复制同目录的 `WebView2Loader.dll`；目标电脑还需要安装 WebView2 Runtime。若改用 MSVC 工具链，WebView2Loader 会静态链接进 exe。

## 已知限制与注意事项

- 当前发布版仅支持 Windows 10/11 64 位。
- 当前构建未做代码签名，其他电脑首次运行可能出现 SmartScreen 提示。
- 单文件 `PDFEpubNote.exe` 当前依赖同目录的 `WebView2Loader.dll`，两者需一起分发。
- 目标电脑必须安装 WebView2 Runtime，否则界面无法启动。
- 首次打开 PDF 时，程序会将内嵌的 PDFium 释放到 `%TEMP%\pdf-note\pdfium.dll`，请确保临时目录可写，并避免安全软件误拦截。
- PDF 渲染依赖 PDFium；PDF 内嵌字体或扫描件（纯图片 PDF）可能无法提取文字，只影响文本选择 / 搜索 / 按文字裁切，不影响页面显示。
- 新建笔记路径为系统“文档”目录下的 `pdf-note\notes`；如系统文档目录被重定向，以实际显示路径为准。

## 作者与反馈

- 作者邮箱：854982774@qq.com
- 第三方许可：PDFium 许可信息见 `src-tauri/vendor/PDFIUM-LICENSE.txt`（分发时请一并保留）。
