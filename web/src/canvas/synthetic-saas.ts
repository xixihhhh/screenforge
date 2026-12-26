/**
 * Synthetic 1920x1080 Interactive SaaS / IDE Product Demo Screen Renderer.
 *
 * Synchronized to `createDemoCursorTrack()` (16s):
 * - 2.35s: ⌘K opens Command Palette at (0.49, 0.22..0.38)
 * - 3.05s: Clicks "Deploy Edge Pipeline" at (0.48, 0.32)
 * - 3.45s: Enter confirms -> Emerald deployment toast
 * - 6.65s..9.0s: ⇧⌘P highlights Spring Physics Inspector on right (0.72, 0.44..0.58)
 * - 8.65s: Click flips "Directional Motion Blur" switch ON (0.69, 0.56)
 * - 12.40s..14.5s: Clicks "Export 4K Master" top-right (0.84, 0.16) -> live render bar
 *
 * Zero purple/violet neon — crafted in crisp titanium/cobalt/emerald/vermilion developer aesthetic.
 */

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawSyntheticSaasScreen(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sourceMs: number,
): void {
  const sx = width / 1920;
  const sy = height / 1080;

  ctx.save();
  ctx.scale(sx, sy);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  // Base app surface (deep graphite slate)
  ctx.fillStyle = "#0F131A";
  ctx.fillRect(0, 0, 1920, 1080);

  // Left sidebar (272px wide)
  ctx.fillStyle = "#131821";
  ctx.fillRect(0, 0, 272, 1080);
  ctx.fillStyle = "#222A38";
  ctx.fillRect(272, 0, 1, 1080);

  // Sidebar workspace header
  roundRectPath(ctx, 24, 28, 34, 34, 9);
  ctx.fillStyle = "#FF4D2E";
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "700 18px Inter, -apple-system, sans-serif";
  ctx.fillText("DF", 30, 51);

  ctx.fillStyle = "#F3F5F8";
  ctx.font = "600 18px Inter, -apple-system, sans-serif";
  ctx.fillText("DeployFlow", 70, 44);
  ctx.fillStyle = "#6F7B90";
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText("prod-us-east · v2.4", 70, 62);

  // Sidebar search shortcut button
  roundRectPath(ctx, 24, 86, 224, 38, 8);
  ctx.fillStyle = "#0D1017";
  ctx.fill();
  ctx.strokeStyle = "#242D3C";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#7D899E";
  ctx.font = "500 14px Inter, -apple-system, sans-serif";
  ctx.fillText("Quick jump...", 40, 110);
  roundRectPath(ctx, 196, 94, 42, 22, 5);
  ctx.fillStyle = "#1C2330";
  ctx.fill();
  ctx.fillStyle = "#AEB7C7";
  ctx.font = "600 12px 'JetBrains Mono', monospace";
  ctx.fillText("⌘K", 205, 109);

  // Sidebar navigation items
  const navItems = [
    { label: "Overview", active: sourceMs < 6400 },
    { label: "Edge Pipelines", active: sourceMs >= 3400 && sourceMs < 6400 },
    { label: "Spring Physics", active: sourceMs >= 6400 && sourceMs < 12000 },
    { label: "4K Releases", active: sourceMs >= 12000 },
    { label: "Telemetry Logs", active: false },
    { label: "FFmpeg Workers", active: false },
  ];
  navItems.forEach((item, idx) => {
    const y = 152 + idx * 46;
    if (item.active) {
      roundRectPath(ctx, 16, y, 240, 38, 8);
      ctx.fillStyle = "#1B2332";
      ctx.fill();
      roundRectPath(ctx, 16, y + 8, 3, 22, 2);
      ctx.fillStyle = "#3B82F6";
      ctx.fill();
    }
    ctx.fillStyle = item.active ? "#F3F5F8" : "#8894A8";
    ctx.font = item.active
      ? "600 15px Inter, -apple-system, sans-serif"
      : "500 15px Inter, -apple-system, sans-serif";
    ctx.fillText(item.label, 34, y + 24);
  });

  // Sidebar status card at bottom
  roundRectPath(ctx, 20, 944, 232, 108, 12);
  ctx.fillStyle = "#10151E";
  ctx.fill();
  ctx.strokeStyle = "#222B3A";
  ctx.stroke();
  ctx.fillStyle = "#10B981";
  ctx.beginPath();
  ctx.arc(40, 974, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#E4E8F0";
  ctx.font = "600 14px Inter, -apple-system, sans-serif";
  ctx.fillText("Local Engine Online", 54, 979);
  ctx.fillStyle = "#7D899E";
  ctx.font = "500 12px 'JetBrains Mono', monospace";
  ctx.fillText("SQLite WAL · 0 B Cloud", 36, 1008);
  ctx.fillText("60fps Spring Solver", 36, 1030);

  // Top Header Bar inside main workspace
  ctx.fillStyle = "#11161F";
  ctx.fillRect(273, 0, 1647, 104);
  ctx.fillStyle = "#222A38";
  ctx.fillRect(273, 104, 1647, 1);

  ctx.fillStyle = "#6F7B90";
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText("WORKSPACE / RELEASE PIPELINES / MASTER", 316, 40);
  ctx.fillStyle = "#F5F7FA";
  ctx.font = "700 28px Inter, -apple-system, sans-serif";
  ctx.fillText("Production Launch Pipeline", 316, 78);

  // Live deploy badge
  const pipelineArmed = sourceMs >= 3450;
  roundRectPath(ctx, 734, 48, 186, 32, 16);
  ctx.fillStyle = pipelineArmed ? "rgba(16, 185, 129, 0.16)" : "rgba(59, 130, 246, 0.16)";
  ctx.fill();
  ctx.strokeStyle = pipelineArmed ? "rgba(16, 185, 129, 0.45)" : "rgba(59, 130, 246, 0.45)";
  ctx.stroke();
  ctx.fillStyle = pipelineArmed ? "#10B981" : "#60A5FA";
  ctx.beginPath();
  ctx.arc(756, 64, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "600 13px 'JetBrains Mono', monospace";
  ctx.fillText(pipelineArmed ? "EDGE ARMED ✓" : "STAGING READY", 770, 69);

  // Top-right primary CTA button at ~ (x=0.84, y=0.16 => 1612, 172 -> place toolbar button right around there!)
  const exportBtnX = 1510;
  const exportBtnY = 142;
  const exportBtnW = 248;
  const exportBtnH = 54;
  const exportActive = sourceMs >= 12350;

  // Sub-toolbar row (y=124..210)
  roundRectPath(ctx, 316, 142, 340, 52, 10);
  ctx.fillStyle = "#151B26";
  ctx.fill();
  ctx.strokeStyle = "#263042";
  ctx.stroke();
  ctx.fillStyle = "#94A1B5";
  ctx.font = "500 15px Inter, -apple-system, sans-serif";
  ctx.fillText("Filter deployments, commits...", 338, 174);

  roundRectPath(ctx, exportBtnX, exportBtnY, exportBtnW, exportBtnH, 10);
  ctx.fillStyle = exportActive ? "#FF4D2E" : "#E6462B";
  ctx.fill();
  if (exportActive) {
    ctx.strokeStyle = "#FFA18F";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "600 16px Inter, -apple-system, sans-serif";
  ctx.fillText("Export 4K Master", exportBtnX + 48, exportBtnY + 33);

  // KPI Metric Row (y=228..356)
  const kpis = [
    { label: "Frame Delivery", value: "60.0 fps", delta: "+0.0 jitter", color: "#10B981" },
    { label: "Spring Latency", value: "8.33 ms", delta: "120Hz ODE", color: "#3B82F6" },
    {
      label: "Dead Air Trimmed",
      value: sourceMs > 5400 ? "2.48 sec" : "Scanning...",
      delta: "-15.5% runtime",
      color: "#F59E0B",
    },
    { label: "Cloud Bytes Sent", value: "0 B", delta: "100% Local", color: "#10B981" },
  ];
  kpis.forEach((k, idx) => {
    const x = 316 + idx * 388;
    roundRectPath(ctx, x, 228, 366, 126, 14);
    ctx.fillStyle = "#141A24";
    ctx.fill();
    ctx.strokeStyle = "#222B3B";
    ctx.stroke();
    ctx.fillStyle = "#8793A7";
    ctx.font = "500 14px Inter, -apple-system, sans-serif";
    ctx.fillText(k.label, x + 22, 260);
    ctx.fillStyle = "#F5F7FA";
    ctx.font = "700 34px 'JetBrains Mono', monospace";
    ctx.fillText(k.value, x + 22, 308);
    ctx.fillStyle = k.color;
    ctx.font = "600 13px 'JetBrains Mono', monospace";
    ctx.fillText(k.delta, x + 22, 336);
  });

  // Left Main Panel: Realtime Telemetry & Pipeline Graph (x=316..1130, y=382..1030)
  roundRectPath(ctx, 316, 382, 814, 648, 16);
  ctx.fillStyle = "#141A24";
  ctx.fill();
  ctx.strokeStyle = "#222B3B";
  ctx.stroke();

  ctx.fillStyle = "#F3F5F8";
  ctx.font = "600 18px Inter, -apple-system, sans-serif";
  ctx.fillText("Live Pipeline Throughput & Camera Velocity", 344, 420);
  ctx.fillStyle = "#7D899E";
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText("120Hz fixed-step integrator · zero black-edge clamp", 344, 444);

  // Subtle chart grid
  for (let i = 0; i < 5; i++) {
    const gy = 480 + i * 54;
    ctx.strokeStyle = "#1E2534";
    ctx.beginPath();
    ctx.moveTo(344, gy);
    ctx.lineTo(1100, gy);
    ctx.stroke();
  }

  // Animated smooth emerald & cobalt telemetry waves
  const phase = sourceMs * 0.0022;
  ctx.beginPath();
  for (let i = 0; i <= 76; i++) {
    const px = 344 + i * 9.95;
    const wave =
      Math.sin(i * 0.19 + phase) * 34 +
      Math.cos(i * 0.09 - phase * 0.7) * 22 +
      (pipelineArmed && i > 36 ? -24 : 0);
    const py = 590 + wave;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = "#3B82F6";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i <= 76; i++) {
    const px = 344 + i * 9.95;
    const wave = Math.sin(i * 0.14 - phase * 0.8) * 24 + Math.cos(i * 0.27 + phase) * 14;
    const py = 640 + wave;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = "#10B981";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.lineWidth = 1;

  // Deployment table inside left panel
  const rows = [
    { name: "edge-zoom-solver", region: "us-east-1", status: pipelineArmed ? "ACTIVE" : "QUEUED", ms: "4.1ms" },
    { name: "ffmpeg-4k-master", region: "local-gpu", status: exportActive ? "RENDERING" : "READY", ms: "16.6ms" },
    { name: "fcpxml-bridge-v10", region: "resolve-19", status: "SYNCED", ms: "1.2ms" },
    { name: "pcm-silence-gate", region: "wasm-core", status: "ACTIVE", ms: "2.8ms" },
  ];
  rows.forEach((row, idx) => {
    const ry = 746 + idx * 62;
    roundRectPath(ctx, 344, ry, 758, 50, 10);
    ctx.fillStyle = idx % 2 === 0 ? "#10151E" : "#121822";
    ctx.fill();
    ctx.strokeStyle = "#1E2634";
    ctx.stroke();
    ctx.fillStyle = "#E5E9F0";
    ctx.font = "600 15px 'JetBrains Mono', monospace";
    ctx.fillText(row.name, 366, ry + 30);
    ctx.fillStyle = "#7D899E";
    ctx.font = "500 14px 'JetBrains Mono', monospace";
    ctx.fillText(row.region, 660, ry + 30);
    ctx.fillStyle = row.status === "ACTIVE" || row.status === "SYNCED" ? "#10B981" : "#F59E0B";
    ctx.font = "600 13px 'JetBrains Mono', monospace";
    ctx.fillText(row.status, 845, ry + 30);
    ctx.fillStyle = "#B3BDCE";
    ctx.fillText(row.ms, 1018, ry + 30);
  });

  // Right Inspector Panel: Spring Physics Inspector (x=1158..1870, y=382..1030)
  // Coordinates 0.72, 0.44..0.56 -> x ≈ 1382, y ≈ 475..605!
  const inspectorFocused = sourceMs >= 6400 && sourceMs <= 10500;
  const motionBlurFlipped = sourceMs >= 8650;

  roundRectPath(ctx, 1158, 382, 712, 648, 16);
  ctx.fillStyle = "#141A24";
  ctx.fill();
  ctx.strokeStyle = inspectorFocused ? "#3B82F6" : "#222B3B";
  ctx.lineWidth = inspectorFocused ? 2 : 1;
  ctx.stroke();
  ctx.lineWidth = 1;

  ctx.fillStyle = "#F5F7FA";
  ctx.font = "600 19px Inter, -apple-system, sans-serif";
  ctx.fillText("Spring Camera Physics Inspector", 1188, 424);

  roundRectPath(ctx, 1712, 400, 128, 30, 8);
  ctx.fillStyle = inspectorFocused ? "rgba(59, 130, 246, 0.2)" : "#1B2331";
  ctx.fill();
  ctx.fillStyle = inspectorFocused ? "#60A5FA" : "#8A95A9";
  ctx.font = "600 12px 'JetBrains Mono', monospace";
  ctx.fillText("⇧⌘P INSPECT", 1726, 420);

  // Spring ODE curve box at y=456..570 (exact click hotspot at 0.74, 0.52 => x=1420, y=561)
  roundRectPath(ctx, 1188, 456, 652, 124, 12);
  ctx.fillStyle = "#0D1118";
  ctx.fill();
  ctx.strokeStyle = "#222B3A";
  ctx.stroke();

  ctx.beginPath();
  for (let i = 0; i <= 120; i++) {
    const t = i / 120;
    const response = 1 - Math.exp(-7.2 * t) * Math.cos(11.5 * t);
    const px = 1212 + t * 604;
    const py = 556 - Math.min(1.12, response) * 76;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = "#3B82F6";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.lineWidth = 1;

  ctx.fillStyle = "#9BA6B8";
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText("m·x'' + c·x' + k·(x - target) = 0   |   k=170  c=26  m=1.0", 1212, 482);

  // Motion Blur Toggle Row right at (x=0.69, y=0.56 => x=1325, y=605!)
  roundRectPath(ctx, 1188, 598, 652, 66, 12);
  ctx.fillStyle = motionBlurFlipped ? "#162133" : "#10151E";
  ctx.fill();
  ctx.strokeStyle = motionBlurFlipped ? "#3B82F6" : "#222B3B";
  ctx.stroke();

  ctx.fillStyle = "#F3F5F8";
  ctx.font = "600 16px Inter, -apple-system, sans-serif";
  ctx.fillText("Directional Motion Blur", 1212, 628);
  ctx.fillStyle = "#7D899E";
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText("Velocity-coupled shutter trail (0.40)", 1212, 650);

  // Switch pill
  roundRectPath(ctx, 1756, 616, 58, 30, 15);
  ctx.fillStyle = motionBlurFlipped ? "#10B981" : "#2B3344";
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(motionBlurFlipped ? 1799 : 1771, 631, 11, 0, Math.PI * 2);
  ctx.fill();

  // Code preview inside right panel
  const codeLines = [
    "export const camera = createCameraEvaluator(project, 60);",
    "const state = camera.at(playheadMs);",
    "// Guaranteed viewport clamp: [0..1] zero black edges",
    "ctx.drawImage(src, state.viewport.x * w, state.viewport.y * h);",
    `// Motion blur: ${motionBlurFlipped ? "ENABLED (0.40)" : "STANDBY"}`,
    "exportFcpxml(project, { fps: 60 }); // DaVinci + FCP",
  ];
  roundRectPath(ctx, 1188, 684, 652, 318, 12);
  ctx.fillStyle = "#0B0E14";
  ctx.fill();
  ctx.strokeStyle = "#1E2634";
  ctx.stroke();

  codeLines.forEach((line, idx) => {
    ctx.fillStyle = "#4B5568";
    ctx.font = "500 14px 'JetBrains Mono', monospace";
    ctx.fillText(String(idx + 1).padStart(2, "0"), 1208, 726 + idx * 44);
    ctx.fillStyle = line.startsWith("//") ? "#64748B" : idx === 4 && motionBlurFlipped ? "#10B981" : "#D5DCE8";
    ctx.fillText(line, 1248, 726 + idx * 44);
  });

  // Beat 1 Overlay: Command Palette Modal centered cleanly for 2.35x spring framing
  if (sourceMs >= 2320 && sourceMs <= 4250) {
    const enterAlpha = Math.min(1, (sourceMs - 2320) / 140);
    ctx.save();
    ctx.globalAlpha = enterAlpha;

    ctx.fillStyle = "rgba(7, 9, 13, 0.56)";
    ctx.fillRect(0, 0, 1920, 1080);

    const palX = 760;
    const palY = 186;
    const palW = 540;
    const palH = 258;

    roundRectPath(ctx, palX, palY, palW, palH, 14);
    ctx.fillStyle = "#161C27";
    ctx.fill();
    ctx.strokeStyle = "#3B82F6";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Input bar
    ctx.fillStyle = "#F5F7FA";
    ctx.font = "600 18px Inter, -apple-system, sans-serif";
    ctx.fillText("deploy edge pipeline", palX + 24, palY + 42);
    roundRectPath(ctx, palX + palW - 72, palY + 20, 52, 28, 6);
    ctx.fillStyle = "#242D3F";
    ctx.fill();
    ctx.fillStyle = "#F59E0B";
    ctx.font = "700 13px 'JetBrains Mono', monospace";
    ctx.fillText("⌘K", palX + palW - 56, palY + 39);

    ctx.fillStyle = "#252F42";
    ctx.fillRect(palX, palY + 66, palW, 1);

    const paletteItems = [
      { title: "Select Edge Pipeline (60fps Spring)", badge: "↵ RUN", selected: sourceMs >= 2600 },
      { title: "Auto Silence Cut (-2.3s dead air)", badge: "AUDIO", selected: false },
      { title: "Export FCPXML v1.10 (Resolve / FCP)", badge: "NLE", selected: false },
    ];
    paletteItems.forEach((it, idx) => {
      const py = palY + 82 + idx * 54;
      if (it.selected) {
        roundRectPath(ctx, palX + 14, py, palW - 28, 44, 9);
        ctx.fillStyle = "rgba(59, 130, 246, 0.26)";
        ctx.fill();
        ctx.strokeStyle = "#3B82F6";
        ctx.stroke();
      }
      ctx.fillStyle = it.selected ? "#FFFFFF" : "#A6B1C4";
      ctx.font = it.selected
        ? "600 15px Inter, -apple-system, sans-serif"
        : "500 15px Inter, -apple-system, sans-serif";
      ctx.fillText(it.title, palX + 28, py + 27);

      ctx.fillStyle = it.selected ? "#F59E0B" : "#6F7C92";
      ctx.font = "600 12px 'JetBrains Mono', monospace";
      ctx.fillText(it.badge, palX + palW - 76, py + 27);
    });

    ctx.restore();
  }

  // Beat 3 Overlay: Export 4K Master Popover at top-right (0.82, 0.22 => x=1380..1860, y=206..406)
  if (sourceMs >= 12400 && sourceMs <= 15400) {
    const progress = Math.min(1, Math.max(0, (sourceMs - 13200) / 1400));
    roundRectPath(ctx, 1380, 206, 480, 198, 14);
    ctx.fillStyle = "#161C27";
    ctx.fill();
    ctx.strokeStyle = "#FF4D2E";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "600 18px Inter, -apple-system, sans-serif";
    ctx.fillText("4K 60fps Master Render Queue", 1408, 244);
    ctx.fillStyle = "#8B96AA";
    ctx.font = "500 13px 'JetBrains Mono', monospace";
    ctx.fillText("3840×2160 · H.264 CRF 16 · Local FFmpeg", 1408, 270);

    // Progress bar
    roundRectPath(ctx, 1408, 294, 424, 14, 7);
    ctx.fillStyle = "#0D1118";
    ctx.fill();
    roundRectPath(ctx, 1408, 294, Math.max(18, 424 * progress), 14, 7);
    ctx.fillStyle = progress >= 0.99 ? "#10B981" : "#FF4D2E";
    ctx.fill();

    ctx.fillStyle = progress >= 0.99 ? "#10B981" : "#F3F5F8";
    ctx.font = "600 14px 'JetBrains Mono', monospace";
    ctx.fillText(
      progress >= 0.99
        ? "✓ Master ready · 0 B uploaded"
        : `Rendering spring keyframes... ${Math.round(progress * 100)}%`,
      1408,
      340,
    );
    ctx.fillStyle = "#6F7C92";
    ctx.font = "500 13px 'JetBrains Mono', monospace";
    ctx.fillText("FCPXML v1.10 + SRT + shot-manifest.json", 1408, 374);
  }

  ctx.restore();
}
