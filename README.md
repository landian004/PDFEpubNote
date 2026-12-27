# PDFEpubNote

PDFEpubNote 是一款本地 PDF / EPUB 阅读与笔记软件，支持 **Windows / Linux / macOS**，版本 **1.1.13**。

它将“阅读、批注、记笔记”放在同一个窗口里：左侧阅读文档，右侧分屏显示批注与 Markdown 笔记；批注和笔记以侧车文件保存在原文档旁，**绝不修改原始 PDF / EPUB 文件**。界面支持中文 / English 随时切换。

## 功能特性

### PDF 阅读与批注

- 基于 PDFium 原生渲染（Windows 内嵌 `pdfium.dll`，Linux / macOS 随安装包分发 PDFium 动态库，无需单独安装），支持缩放、适应宽度、翻页、高分屏（HiDPI）高清渲染。
- 文本选择模式下拖选文字，右键或工具栏可高亮、下划线、添加批注、复制所选文本；点击高亮 / 下划线按钮进入文本选择模式，选中文字后自动生成对应批注。
- 高亮与下划线各有 3 个候选颜色，均可自定义并持久化保存。
- 支持矩形、画笔（自由绘制）等区域批注，可调整批注颜色；点击页面空白处可取消选中批注；鼠标悬停在有批注文字的批注上时，会在鼠标首次指向的位置显示白底黑字的批注文字弹窗，弹窗固定不随鼠标移动，离开批注后隐藏。
- 浏览模式下可手型拖拽页面，不触发文字选择。
- 批注列表可编辑说明文字（编辑框始终完整展开），批注工具栏可调整批注字号与批注字体（默认 / 默认等宽 monospace / 微软雅黑 / 宋体 / 黑体 / 楷体 / 仿宋 / 等线）；标题栏右键可复制 / 删除批注，支持删除确认开关；页面上的批注也可右键复制 / 删除。
- 支持书签：在 PDF 页面右键“添加书签”，侧栏“书签”选项卡列出所有书签，点击可跳转到对应页，右键可删除书签。

### 页面裁切（不改原文件）

- 可手动输入上 / 右 / 下 / 左裁切边距（pt）。
- 支持在页面上拖拽绘制裁切矩形，绘制时支持滚轮滚动及靠近页面上下边缘自动滚动。
- 支持“自动裁切（按文字）”：按文字范围裁去空白，左右约保留 1 个字符宽度的边距。
- 支持“所有页 / 仅当前页”范围，以及重置当前页 / 全部重置。

### Markdown 笔记

- 编辑区实时渲染 Markdown 预览。
- 可调整笔记字号（12–26），并可选择编辑器字体（默认等宽 monospace / 微软雅黑 / 宋体 / 黑体 / 楷体 / 仿宋 / 等线）。
- 支持交换编辑区与预览区的位置、拖拽分隔条调整两者比例、显示 / 隐藏预览窗格。
- 支持“渲染空白字符”开关（空格、制表符、换行符在编辑区与预览区同时可见）以及编辑区行号显示开关。
- 可一键把当前批注以 Markdown 列表插入笔记光标处。
- PDF / EPUB 侧栏笔记保存为文档旁的 `.notes.md`；新建的独立 Markdown 笔记自动保存到用户文档目录下的 `pdf-note\notes\`。

### EPUB 电子书

- 支持解析 EPUB 电子书，使用目录（EPUB3 `nav` / EPUB2 NCX）导航。
- 支持字体选择（默认衬线 / 宋体 / 黑体 / 微软雅黑 / 楷体 / 仿宋 / 等线）、字号（14–32）、1–2 倍行间距、页边距（24 / 48 / 72 / 96px）。
- EPUB 阅读区占满窗格，支持隐藏 / 显示 EPUB 页面工具栏。
- 支持“文本选择 / 浏览”模式切换：文本选择模式可拖选文字并使用“选择”工具复制或右键批注；浏览模式下手型拖拽滚动阅读区，不触发文字选择。
- 提供与 PDF 相同的批注、书签和笔记面板：可高亮 / 下划线 / 批注 EPUB 文字，批注锚点按章节字符偏移保存，调整排版后仍能恢复高亮与下划线位置；悬停批注可显示批注文字；在 EPUB 正文右键可“添加书签”，书签选项卡点击可跳转到对应章节位置，右键可删除书签。

### 分屏与多文档

- 支持左右分屏与上下分屏，可交换文档与批注 / 笔记面板的位置，支持拖拽调整面板宽高。
- 多文档标签：可同时打开多个 PDF、EPUB 和 Markdown 笔记；右键标签可关闭，选项卡栏空白处右键可“打开起始空白页”或“关闭所有选项卡”，`+` 按钮可打开新文件或新建 Markdown 笔记。
- 空白页提供最近打开历史记录（最多 20 条），右键可移除条目。
- 底部状态栏：居中页码导航、目录按钮（PDF 目录 / EPUB 目录）、隐藏 / 显示批注工具栏、隐藏 / 显示顶部工具栏、隐藏 / 显示 EPUB 页面工具栏。

### 主题与保存路径

- 设置面板提供“默认 / 绿豆沙护眼 / 深色”三种界面与文档主题，自动记忆选择；绿豆沙与深色主题同时作用于 PDF 页面、EPUB 正文与 Markdown 编辑 / 预览区；绿豆沙主题下 Markdown 编辑框选中文本使用浅粉红色高亮。
- 支持为批注 JSON（`.annotations.json`）与侧栏笔记 Markdown（`.notes.md`）分别设置自定义保存目录；留空时仍保存在原文档旁。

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

- **Windows**：Windows 10 / Windows 11 64 位；需要安装 **Microsoft Edge WebView2 Runtime**（Windows 11 通常自带；Windows 10 多数已随 Edge 安装）。
- **Linux**：x64 桌面发行版，需具备 GTK 3 与 WebKitGTK 4.1 运行库（`.deb` 安装时会自动拉取 `libwebkit2gtk-4.1-0`、`libgtk-3-0` 等依赖）。Linux 下批注编辑框默认使用 Ubuntu 字体、Markdown 编辑框默认使用 Ubuntu Mono 字体（未安装时自动回退到 Noto Sans CJK / DejaVu 等系统字体），字体下拉中也提供 Ubuntu 选项。
- **macOS**：Apple Silicon（M1 / M2 / M3 / M4 等 arm64）机型，macOS 11.0 及以上；字体下拉提供 PingFang SC（苹方）选项。
- 当前发布版不支持 32 位系统，也不提供 Intel 版 macOS 包。

## 下载与运行

发行包可从以下仓库获取：

- Gitee：<https://gitee.com/wei-zhang/pdfepub-note>
- GitHub：<https://github.com/landian004/PDFEpubNote>

### Windows（x64）

发行包（`release/PDFEpubNote-v1.1.13-win-x64` 或 `release/PDFEpubNote-v1.1.13-win-x64.zip`）包含：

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

### Linux（x64 `.deb`）

安装包路径：`release/linux-x64/PDFEpubNote_1.1.13_amd64.deb`

```bash
# Debian / Ubuntu 等使用 apt 的发行版
sudo apt install ./PDFEpubNote_1.1.13_amd64.deb
```

安装完成后可在应用菜单中找到 **PDFEpubNote**，或直接运行 `PDFEpubNote`。安装包已内置 `libpdfium.so`（位于 `/usr/lib/PDFEpubNote/vendor/linux-x64/`），无需额外安装 PDFium。

若安装时提示缺少依赖，可先执行（以 Ubuntu / Debian 为例）：

```bash
sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0
```

### macOS（Apple Silicon `.dmg`）

安装包路径：`release/macos-arm64/PDFEpubNote_1.1.13_aarch64.dmg`

1. 打开 `.dmg`，将 `PDFEpubNote.app` 拖入“应用程序”文件夹。
2. 首次打开时，由于安装包尚未进行 Apple 开发者签名与公证，系统可能提示“无法验证开发者”或“已损坏”：
   - 在“应用程序”中右键点击 `PDFEpubNote.app`，选择“打开”，在弹窗中再次点击“打开”。
   - 若提示“已损坏，无法打开”，可在终端执行：

     ```bash
     sudo xattr -dr com.apple.quarantine /Applications/PDFEpubNote.app
     ```

3. 应用内已随包附带 `libpdfium.dylib`（位于 `PDFEpubNote.app/Contents/Resources/vendor/macos-arm64/`），无需额外安装。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+O` / `⌘O` | 打开 PDF |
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
- 批注与书签保存在原文件旁的独立 JSON 文件中：`<原文件名>.annotations.json`（PDF 与 EPUB 共用此格式）。
- 侧栏笔记保存在原文件旁：`<原文件名>.notes.md`。
- 应用内新建的 Markdown 笔记自动保存到用户文档目录下的 `pdf-note/notes/`（Windows 例如 `C:\Users\用户名\Documents\pdf-note\notes`，macOS 为 `~/Documents/pdf-note/notes`，Linux 为 `~/Documents/pdf-note/notes` 或 `~/文档/pdf-note/notes`）。
- 程序为离线本地工具，不上传文档、批注或笔记。
- 侧车文件写入需要原文件所在目录可写；只读目录或受保护目录可能保存失败，界面会给出提示。

## 技术栈与项目结构

- 桌面框架：Tauri 2
- 后端：Rust + PDFium（`pdfium-render` 0.9.7；Windows 内嵌 `vendor/pdfium.dll`，Linux / macOS 通过资源目录加载 `libpdfium.so` / `libpdfium.dylib`）
- 前端：TypeScript + Vite
- 渲染：PDFium 原生渲染（Tauri）；浏览器开发模式回退 pdf.js
- 批注绘制：Konva
- Markdown：marked + DOMPurify
- EPUB 解析：纯前端 ZIP 解析（中央目录 + `DecompressionStream`）

```text
pdf-note/
├─ .github/workflows/      # GitHub Actions：自动构建 Linux deb 与 macOS dmg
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
│  ├─ vendor/              # PDFium 动态库与许可文件
│  │  ├─ pdfium.dll            # Windows（编译时内嵌）
│  │  ├─ linux-x64/libpdfium.so
│  │  └─ macos-arm64/libpdfium.dylib
│  ├─ icons/               # 各平台应用图标（含 icon.icns）
│  ├─ tauri.conf.json      # Tauri 基础配置
│  ├─ tauri.linux.conf.json   # Linux 打包配置（deb + PDFium 资源）
│  └─ tauri.macos.conf.json   # macOS 打包配置（dmg + PDFium 资源）
├─ index.html
├─ package.json
└─ vite.config.ts
```

## 从源码构建

### 环境要求

- Node.js（建议使用较新的 LTS 版本）与 npm
- Rust 工具链
- 各平台 Tauri 2 构建依赖：
  - Windows：WebView2 Runtime 与相应构建工具
  - Linux：`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`build-essential`、`libxdo-dev`、`libssl-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf` 等
  - macOS：Xcode Command Line Tools（Apple Silicon 需 `rustup target add aarch64-apple-darwin`）

### 通用步骤

```bash
# 安装前端依赖
npm install

# 浏览器开发模式（仅用于开发调试，地址 http://localhost:1420）
npm run dev

# 前端类型检查并构建
npm run build

# 桌面开发模式
npx tauri dev
```

### 构建各平台安装包

**Windows（exe）**

```powershell
$env:CARGO_NET_OFFLINE = "true"   # 如需离线构建可设置
npx tauri build --no-bundle
```

构建产物位于 `src-tauri/target/release/PDFEpubNote.exe`。使用 GNU 工具链构建时，发布需同时复制同目录的 `WebView2Loader.dll`；目标电脑还需要安装 WebView2 Runtime。若改用 MSVC 工具链，WebView2Loader 会静态链接进 exe。

**Linux（x64 `.deb`）**

```bash
npm run tauri build -- --bundles deb --config src-tauri/tauri.linux.conf.json
```

**macOS（Apple Silicon `.dmg`）**

```bash
rustup target add aarch64-apple-darwin
npm run tauri build -- --target aarch64-apple-darwin --bundles dmg --config src-tauri/tauri.macos.conf.json
```

### GitHub Actions 自动构建

仓库内置工作流 `.github/workflows/build-desktop.yml`，可在 GitHub Actions 页面手动触发（`workflow_dispatch`），推送 `main` 分支相关源码变更时也会自动运行。构建完成后可在该次运行的 Artifacts 中下载：

- `PDFEpubNote-linux-x64-deb`（内含 `PDFEpubNote_1.1.13_amd64.deb`）
- `PDFEpubNote-macos-apple-silicon-dmg`（内含 `PDFEpubNote_1.1.13_aarch64.dmg`）

## 已知限制与注意事项

- Linux 版仅提供 x64 `.deb`（适用于 Debian / Ubuntu 等），未提供 AppImage / rpm；需要系统具备 WebKitGTK 4.1。
- macOS 版仅提供 Apple Silicon（arm64）`.dmg`，最低系统版本 11.0，未提供 Intel（x64）版本。
- 当前各平台安装包均未做代码签名 / 公证：
  - Windows 首次运行可能出现 SmartScreen 提示，可选择“更多信息 → 仍要运行”。
  - macOS 首次打开需右键“打开”，或执行 `sudo xattr -dr com.apple.quarantine /Applications/PDFEpubNote.app`。
- Windows 单文件 `PDFEpubNote.exe` 当前依赖同目录的 `WebView2Loader.dll`，两者需一起分发。
- Windows 目标电脑必须安装 WebView2 Runtime，否则界面无法启动。
- Windows 首次打开 PDF 时，程序会将内嵌的 PDFium 释放到 `%TEMP%\pdf-note\pdfium.dll`，请确保临时目录可写，并避免安全软件误拦截；Linux / macOS 直接加载安装包内的 PDFium 动态库。
- PDF 渲染依赖 PDFium；PDF 内嵌字体或扫描件（纯图片 PDF）可能无法提取文字，只影响文本选择 / 搜索 / 按文字裁切，不影响页面显示。
- 新建笔记路径为系统“文档”目录下的 `pdf-note/notes`；如系统文档目录被重定向，以实际显示路径为准。

## 作者与反馈

- 作者邮箱：854982774@qq.com
- 第三方许可：PDFium 许可信息见 `src-tauri/vendor/PDFIUM-LICENSE.txt`（分发时请一并保留）。
