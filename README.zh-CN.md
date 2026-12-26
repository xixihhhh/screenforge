<div align="center">

# ScreenForge

**开源跨平台 Screen Studio —— 多轨产品演示录制与二阶弹簧物理自动缩放剪辑台**

集多轨录屏采集、120Hz 二阶弹簧阻尼自动缩放 5 轨 NLE 时间线、一键自动去气口、FCPXML v1.10 导出与 4K 60fps FFmpeg 本地母带渲染于一体 —— **100% 纯本地运行，0 B 云端上传**。

[![在线离线工作台](https://img.shields.io/badge/离线浏览器工作台-GitHub%20Pages-FF4D2E?style=flat-square)](https://xixihhhh.github.io/screenforge/?lang=zh)
[![Release v0.1.0](https://img.shields.io/badge/release-v0.1.0-3B82F6?style=flat-square)](https://github.com/xixihhhh/screenforge/releases/tag/v0.1.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981?style=flat-square)](LICENSE)
[![零上传隐私审计](https://img.shields.io/badge/隐私审计-0%20B%20外发-10B981?style=flat-square)](https://xixihhhh.github.io/screenforge/?lang=zh)

[立即打开离线工作台](https://xixihhhh.github.io/screenforge/?lang=zh) · [English](README.md) · [Agent Skill](skills/screenforge/SKILL.md) · [更新日志](CHANGELOG.md)

<br />

![ScreenForge 5轨非线性剪辑与二阶弹簧自动缩放演示](docs/assets/demo.gif)

</div>

---

## 为什么选择 ScreenForge？

Screen Studio 让产品演示视频变得丝滑，但它仅限 macOS、闭源且售价高达 `$229/年`。**ScreenForge** 以 MIT 协议将电影级演示制作工作流带到 **macOS、Windows、Linux 与离线浏览器**：

| 核心能力 | **ScreenForge (v0.1.0)** | Screen Studio | OBS / Kap |
| --- | :---: | :---: | :---: |
| **全平台运行**（macOS / Windows / Linux / 离线 PWA） | **支持** | 仅 macOS | 部分支持 |
| **二阶弹簧阻尼自动缩放**（120Hz ODE，严格边界防黑边） | **支持（4 种物理预设）** | 支持 | 不支持 |
| **真实 5 轨交互式 NLE 时间线**（拖拽缩放片段与裁剪） | **支持** | 有限 | 不支持 |
| **一键自动去气口**（PCM 静音检测 + 实时显示节省秒数） | **支持** | 不支持 | 手动剪辑 |
| **人像画中画缩放自动避让**（正圆 / 超椭圆 / 圆角） | **支持** | 支持 | 手动 |
| **快捷键浮窗 HUD**（`⌘K`、`⇧⌘P`、`↵`） | **支持** | 支持 | 需插件 |
| **导出 FCPXML v1.10**（达芬奇 / Final Cut / CutBridge） | **支持** | 不支持 | 不支持 |
| **导出 `shot-manifest.json` v1.0 与 SRT / WebVTT 字幕** | **支持** | 部分 | 不支持 |
| **4K 60fps MP4 + 2-Pass 高清 GIF（FFmpeg）与离线 WebM** | **支持** | MP4 / GIF | 原始录制 |
| **CLI 与 8 工具 Stdio MCP 服务**（AI Agent 自动化） | **支持** | 不支持 | 不支持 |
| **价格与数据隐私** | **免费 · MIT · 0 B 上传** | $229 / 年 | 免费 |

---

## 2 秒免安装上手体验

打开 **[https://xixihhhh.github.io/screenforge/?lang=zh](https://xixihhhh.github.io/screenforge/?lang=zh)**，按下 **`空格键`**：
- 内置 **16 秒交互式 SaaS 产品演示工程**，在浏览器内实时运行 120Hz 二阶弹簧相机物理引擎。
- 拖动朱红播放头，在第 2 轨上直接拖拽 / 拉伸钴蓝缩放片段，切换 8 款编辑室背景墙，点击 **自动去气口** 一键剪除静音空拍，并 100% 离线导出 **WebM 视频**、**FCPXML v1.10**、**`shot-manifest.json`**、**SRT/VTT 字幕** 或 **`.sforge.json` 工程**。
- 点击顶栏实时 **`0 B`** 隐私审计角标（基于 `PerformanceObserver`），随时验证外部网络传输恒为 `0 B`。

---

## 安装本地 CLI 与 4K FFmpeg 本地工作台

在本地启动 `screenforge studio`，界面自动识别本地引擎并解锁 **SQLite 多工程持久化库**（`.screenforge/projects.sqlite`）与 **4K 60fps H.264 MP4 / 2-Pass 调色板 GIF 实时 SSE 渲染队列**：

### Homebrew（macOS / Linux）

```bash
brew install xixihhhh/tap/screenforge
screenforge studio --port 4190
```

### 固定版本 Release 包直跑（Node.js >= 20，免全局安装）

```bash
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz screenforge --help
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz screenforge studio --port 4190
```

---

## 常用 CLI 命令

```bash
# 启动本地工作台服务（SQLite + FFmpeg SSE 队列 + Web UI）
screenforge studio --port 4190

# 生成内置 16 秒交互演示工程 .sforge.json
screenforge init-demo launch.sforge.json --silence-cut

# 根据 .cursor-track.json 原始鼠标/键盘轨迹聚类生成缩放与按键轨
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# 分析 WAV 人声气口并生成无损剪辑片段
screenforge silence-cut voiceover.wav -o cuts.json --threshold -34 --min-silence 450

# 本地 FFmpeg 渲染 4K 60fps MP4 或 2-Pass 调色板高清 GIF
screenforge render launch.sforge.json -o launch-4k.mp4 --res 4k --fps 60
screenforge render launch.sforge.json -o launch-preview.gif --res gif --fps 15 --synthetic

# 导出达芬奇 / Final Cut Pro / CutBridge 时间线
screenforge export-fcpxml launch.sforge.json -o launch.fcpxml --fps 60
screenforge export-manifest launch.sforge.json -o launch.shot-manifest.json
```

---

## 8 工具 Stdio MCP 服务（Claude / Cursor / Codex）

运行 `screenforge mcp` 即可让 AI Agent 编排产品演示时间线、调整弹簧相机、切除气口、导出 FCPXML 并调用本地 FFmpeg 渲染 4K 视频：

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "npx",
      "args": [
        "-y",
        "--package",
        "https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz",
        "screenforge",
        "mcp"
      ]
    }
  }
}
```

### 快捷键一览
- `Space` —— 播放 / 暂停
- `J` / `K` / `L` —— 倒放 / 暂停 / 2 倍速快进
- `S` —— 在播放头处分割视频片段
- `Z` —— 在播放头处插入缩放关键帧
- `⌘Z` / `⇧⌘Z` —— 撤销 / 重做（60 步历史栈）
- `←` / `→` —— 微调播放头（`±100ms`，按住 `Shift` 为 `±1s`）

---

## 开源生态与协议

隶属于 **[xixihhhh 本地优先开源工具矩阵](https://xixihhhh.github.io/zh.html)**，与 `CutBridge`、`NodeReel`、`MCPTape`、`MuxGate`、`UIProof` 无缝协作。

基于 [MIT License](LICENSE) 开源。
