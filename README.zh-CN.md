<div align="center">

# ScreenForge

**开源录屏、剪辑和本地视频导出工具**

用浏览器录制产品操作，编辑运镜、画中画、按键与字幕，在本机导出视频。

**[免安装体验 15 秒遮罩对比，现场验证输入内容不会进入遥测日志](https://xixihhhh.github.io/screenforge/redaction-playground.html?lang=zh)**

[![在线离线工作台](https://img.shields.io/badge/离线浏览器工作台-GitHub%20Pages-FF4D2E?style=flat-square)](https://xixihhhh.github.io/screenforge/?lang=zh)
[![Release v0.6.0](https://img.shields.io/badge/release-v0.6.0-3B82F6?style=flat-square)](https://github.com/xixihhhh/screenforge/releases/tag/v0.6.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981?style=flat-square)](LICENSE)

[立即打开离线工作台](https://xixihhhh.github.io/screenforge/?lang=zh) · [English](README.md) · [Agent Skill](skills/screenforge/SKILL.md) · [更新日志](CHANGELOG.md)

<br />

![ScreenForge 5轨非线性剪辑与二阶弹簧自动缩放演示](docs/assets/demo.gif)

</div>

---

## ScreenForge v0.6.0

打开[浏览器剪辑台](https://xixihhhh.github.io/screenforge/?lang=zh)，按空格键预览内置的 16 秒合成演示。使用自己的素材时，进入「录制 / 导入」，按需添加光标轨迹、摄像头录像或替换音频，再选择 MP4 或 WebM 录屏。

| 工作方式 | 导出内容 | 素材保存位置 |
| --- | --- | --- |
| 浏览器和缓存后的离线 PWA | VP9 WebM 预览，30 fps，长边最多 1280 像素，有音频时编码为 Opus | 素材保存在当前会话。请下载工程 JSON 并保留原片，以便再次打开时重新关联。 |
| 本地 Studio 或 CLI | 最高 4K 60fps 的 H.264/AAC MP4、VP9/Opus WebM 或无声双遍调色板 GIF | Studio 在工作区保存 SQLite 工程和原始素材。CLI 也可以显式指定输入文件。 |
| 交给其他编辑器 | FCPXML 1.10、`shot-manifest.json` 1.0、`cutstudio.overlay.v1.json`、SRT 和 WebVTT | 包含引用和编辑元数据，需另行交付素材。目标编辑器对效果的支持各有不同。 |

弹簧相机以 120 Hz 固定步长计算，按成片每一帧取样。预览和本地成片共用设备边框（`none`、`macos-window`、`browser-chrome` 含地址栏与安全锁、`phone-frame` 含圆角机框与听筒岛）、12 套编辑室渐变/纯色壁纸、圆角投影、速度联动轻 3D 透视倾斜与高光边缘、智能点击聚焦聚光灯暗角（点击缩放时平滑展开高亮圆框与软边暗角）、速度相关模糊、光标、点击涟漪、画中画、平滑淡入淡出的快捷键浮窗 HUD 和字幕。不同系统的字体和抗锯齿可能有差异。浏览器需要 WebCodecs 以及对应的解码能力。浏览器预览变速可能改变音高，保音高变速和大文件建议使用本地 FFmpeg。

录屏使用浏览器提供的授权界面，系统声音取决于浏览器及所选捕获对象。Studio 自带录制只采集当前页面的光标和快捷键。自有演示页可使用下方授权脚本，其他应用内的操作需要导入 `.cursor-track.json`，当前版本未提供原生桌面伴侣或系统级输入钩子。

### 工作室质感套件：设备边框、速度联动 3D 倾斜、智能点击聚光灯与快捷键 HUD

在「舞台 → 设备边框」中可一键切换 **`macos-window`**（红黄绿窗控与标题栏）、**`browser-chrome`**（前进后退、地址栏与 HTTPS 安全锁图标）、**`phone-frame`**（圆角金属机框、顶部听筒岛摄像头与底部指示条）及 **`none`**（无边框），并搭配 12 套渐变/纯色壁纸或自定义背景图。在顶栏切换成片画幅，手机边框会保留完整原画面。

开启 **速度联动 3D 倾斜**（强度 `0–100%`）后，二阶弹簧相机的实时运镜速度会驱动轻微的 pitch/yaw 透视倾斜与定向边缘高光，临界阻尼零抖动，且在浏览器预览与本地 FFmpeg 导出中保持一致。开启 **点击聚焦聚光灯**（暗角压暗强度 `0–100%` 与可调高亮圆框半径）后，点击放大聚焦时会在焦点区域平滑展开高亮圆框与软边暗角，浏览器 Canvas 预览与 FFmpeg 帧合成器完全同步。在「按键与字幕」标签页中可开关快捷键 HUD、自由切换 `左下 / 中下 / 右下` 停靠位置与显示时长（`450–4000 ms`），支持 `⌘K`、`⇧⌘P`、`Enter` 等带时间戳按键胶囊平滑淡入淡出。

```bash
screenforge present demo.sforge.json -o styled.sforge.json \
  --bezel macos-window --wallpaper alpine-slate \
  --tilt-3d on --tilt-strength 0.6 \
  --spotlight on --spotlight-strength 0.6 --spotlight-radius 0.24 \
  --keystroke-position bottom-right --keystroke-duration 1500
```

导出 MP4 时，`--encoder auto` 为默认值。`auto` 和 `hardware` 均按实际分辨率与帧率试编码，依次检测 VideoToolbox、NVENC、VAAPI。VAAPI 使用 `/dev/dri/renderD128`。探测或编码失败时自动回退到 libx264。`software` 可跳过硬件探测。CLI 的 JSON 回执、MCP 返回值和本地任务记录会列出实际 `encoder` 及回退原因 `encoderFallback`。预演只生成软件编码方案。

本地 FFmpeg 的 `--audio-mastering` 默认为 `off`。`podcast-16lufs` 和 `clean-voice` 都会在剪辑完成后使用 75 Hz 高通，目标响度 −16 LUFS、真峰值上限 −1.5 dBTP、响度范围 11 LU。后者另有轻量降噪和门限处理。严格交付时请测量最终文件。无音轨、GIF 和浏览器预览不会应用母带。

### 用自有演示页的点击生成运镜

将 [page-recorder.js](docs/page-recorder.js) 放在有权录制的 HTTP(S) 演示页同目录。此模块零依赖，仅在顶层页面由用户点击并明确授权后启动。用 `data-sforge-ignore` 标记录制控件或私密区域。仅在内存中保留相对视口的点击坐标、滚轮和有限的 Ctrl 或 Command 快捷键。跳过可编辑区域、输入法、普通键入和 AltGr。不会读取其他标签页或子页面。离开页面或到达 50,000 条事件时自动停止，请在跳转前下载。

```html
<button id="begin" data-sforge-ignore>Start</button>
<button id="finish" data-sforge-ignore disabled>Stop &amp; save</button>
<script type="module">
  import { startPageRecorder } from "./page-recorder.js";
  const begin = document.getElementById("begin");
  const finish = document.getElementById("finish");
  let session;
  begin.onclick = () => {
    session = startPageRecorder();
    begin.disabled = Boolean(session);
    finish.disabled = !session;
  };
  finish.onclick = () => {
    session?.download();
    finish.disabled = true;
    begin.disabled = false;
  };
</script>
```

请只录制页面视口。在「录制 / 导入」的本地媒体页先选下载的 `.sforge-telemetry.json`，再选录屏，也可以替换当前工程的光标、变焦和快捷键。替换可撤销。如果录屏先启动，填入相差的正毫秒数。请确保录屏与记录视口一致且未经裁剪。每个独立点击时间对应一个变焦目标，弹簧镜头会在画面范围内平滑跟随。

```bash
screenforge import-telemetry edit.sforge.json demo.sforge-telemetry.json -o focused.sforge.json --offset-ms 0
screenforge render focused.sforge.json --input capture.mp4 -o demo.mp4 --res 4k --encoder auto --audio-mastering clean-voice --json
```

### 缩放前遮挡源画面

在「舞台」的「源画面遮挡」里点「框选区域」，在预览画面拖出矩形。遮挡跟随原画面缩放和移动，默认覆盖整段录制。拖动琥珀色手柄调整起止时间，拖动中间区域移动整段。「移动」可在画面中重新定位选框，「预演」跳到剪辑后第一段可见区间的中点。展开遮挡项可微调像素边界、原片时间和外扩留边。遇到高饱和或压缩画面，建议先向外多留 8 像素，再逐帧检查开头、结尾和运镜最快的部分。

工程顶层使用 `redactionMasks` 数组，坐标以未裁切原片的左上角为原点，按源宽和源高归一化。以下示例遮挡画面中部，生效时间为原片的 500 至 1500 毫秒。

```json
{
  "redactionMasks": [
    { "id": "account", "x": 0.375, "y": 0.4, "width": 0.25, "height": 0.2, "startMs": 500, "endMs": 1500, "paddingPx": 8 }
  ]
}
```

起点包含在内，终点不含。裁切、变速和转换帧率时会额外保护相邻采样帧。`color` 可填六位十六进制不透明色值。每一帧都先在源图层覆盖像素，主镜头和拖影均取自同一张已遮挡的画面。本地 FFmpeg 还会在变速前根据原始时间戳处理限时遮挡。无效遮挡配置会阻止处理。

**只对渲染成片中的屏幕图层生效。** 原片、工程、FCPXML 和引用原片的清单仍可能暴露原始内容。请单独检查窗口标题、字幕、快捷键、画中画和音频。固定矩形不会自动跟踪移动内容，更换原片后应重新检查。录制控件不会触发运镜，按键轨排除普通输入、仅按 Shift 的字符、输入法组合和可编辑区域的按键。录屏画面和声音本身仍会记录可见或可听到的内容。

### 素材、剪辑与恢复

本地 Studio 将工程写到 `.screenforge/projects.sqlite`，原片写到 `.screenforge/assets/<sha256>.<ext>`，请一起备份。导入时用 ffprobe 获取真实声画轨道，渲染前校验摘要。文件缺失或内容变化会阻止导出，在界面中重新选择对应素材即可恢复。合成画面只用于显式标记的演示工程或 `--synthetic` 命令。

给已有工程注册素材时，直接发送文件字节。将下方的 `my-project` 换成从 `GET /api/projects` 获取的工程 ID。

```bash
curl -f --data-binary @capture.mp4 -H 'Content-Type: video/mp4' \
  'http://127.0.0.1:4190/api/projects/my-project/media?kind=video'
```

摄像头录像用 `kind=webcam`，替换音轨用 `kind=audio`。返回值包含资产 ID、SHA-256、本机路径、探测信息和已更新工程。相同地址支持 GET、HEAD 和按字节分段读取。分享工程 JSON 前请先检查其中的本机路径。

自动去气口只扣除当前剪辑与静音区间重叠的部分。关闭时恢复开启前的快照，包括裁切、变速和静音。开启后还要手动剪辑时，建议另存一版。浏览器录制波形分析限 64 MiB 以内，更长的旁白可用下方 WAV 分析命令处理。

## 安装本地 CLI 与 Studio

请安装 Node.js 20 或更新版本，将支持 H.264、VP9 的 FFmpeg 和 ffprobe 加入 PATH。原生 Canvas 包需要 npm 的平台可选依赖。请从希望存放工程库的目录启动 Studio。

### Homebrew（macOS / Linux）

```bash
brew install xixihhhh/tap/screenforge
screenforge studio --port 4190
```

### 固定版本 Release 包直跑（Node.js >= 20，免全局安装）

```bash
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz screenforge --help
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz screenforge studio --port 4190
```

---

## 常用 CLI 命令

```bash
# 启动本地工作台服务（SQLite + FFmpeg SSE 队列 + Web UI）
screenforge studio --port 4190

# 生成内置 16 秒交互演示工程 .sforge.json
screenforge init-demo launch.sforge.json --silence-cut --bezel macos-window --tilt-3d on --tilt-strength 0.6

# 配置工作室质感外观（设备边框、壁纸、速度联动 3D 倾斜、快捷键 HUD 位置与时长）
screenforge present launch.sforge.json -o styled.sforge.json --bezel browser-chrome --window-url https://app.example.dev --keystroke-position bottom-right --keystroke-duration 1500

# 真实录屏，使用自己的工程和源文件
screenforge render edit.sforge.json --input capture.mp4 -o walkthrough.mp4 --res 1080p --fps 30

# 根据 .cursor-track.json 原始鼠标/键盘轨迹聚类生成缩放与按键轨
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# 分析 WAV 人声气口并生成无损剪辑片段
screenforge silence-cut voiceover.wav -o cuts.json --threshold -34 --min-silence 450

# 本地 FFmpeg 渲染 4K 60fps MP4 或 2-Pass 调色板高清 GIF
screenforge render launch.sforge.json -o launch-4k.mp4 --res 4k --fps 60
screenforge render launch.sforge.json -o launch-preview.gif --res gif --fps 15 --synthetic

# 导出达芬奇 / Final Cut Pro / CutBridge / CutStudio 时间线与 V2 叠加轨包
screenforge export-fcpxml launch.sforge.json -o launch.fcpxml --fps 60
screenforge export-manifest launch.sforge.json -o launch.shot-manifest.json
screenforge export-cutstudio launch.sforge.json -o launch.cutstudio.overlay.v1.json --fps 60
```

---

## 10 工具 Stdio MCP 服务（Claude / Cursor / Codex）

运行 `screenforge mcp` 即可让 AI Agent 编排产品演示时间线、通过 `set_studio_presentation` 配置设备边框 / 3D 透视倾斜 / 点击聚光灯 / 快捷键 HUD、通过 `export_cutstudio_overlay` 导出 CutStudio V2 叠加轨包、调整弹簧相机、切除气口、导出 FCPXML 并调用本地 FFmpeg 渲染 4K 视频：

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "npx",
      "args": [
        "-y",
        "--package",
        "https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz",
        "screenforge",
        "mcp"
      ]
    }
  }
}
```

### 验证

在源码目录运行以下命令。最后一项使用已安装的 Chrome，默认仅监听本机 4282 端口。录制用例使用测试画布和测试音，不会采集真实桌面、麦克风或摄像头。

```bash
npm ci
npm run typecheck
npm run build
npm test
npm audit --audit-level=high
npm run test:chrome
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

隶属于 **[xixihhhh 本地优先开源工具矩阵](https://xixihhhh.github.io/zh.html)**，与 `CutBridge`、`NodeReel`、`MCPTape`、`MuxGate`、`UIProof` 等项目共享开源生态。

基于 [MIT License](LICENSE) 开源。
