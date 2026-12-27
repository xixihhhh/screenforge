/**
 * ScreenForge Full Node & Browser SDK Entrypoint.
 */

export * from "./browser-engine.js";

export { ProjectStore } from "./storage/project-store.js";
export type {
  RenderJobStatus,
  RenderJobRecord,
  ProjectStoreOptions,
} from "./storage/project-store.js";

export {
  checkFfmpegAvailability,
  probeH264Encoder,
  probeMedia,
  generateSyntheticTestVideo,
  renderProjectWithFfmpeg,
} from "./render/ffmpeg-renderer.js";
export type {
  FfmpegAvailability,
  MediaProbeInfo,
  RenderProgressEvent,
  RenderExecutionOptions,
  RenderExecutionResult,
} from "./render/ffmpeg-renderer.js";

export { createStudioServer, startStudioServer } from "./server/index.js";
export type { StudioServerOptions, StudioServerHandle } from "./server/index.js";

export {
  MCP_PROTOCOL_VERSION,
  SCREENFORGE_MCP_TOOLS,
  executeMcpTool,
  handleMcpRequest,
  startMcpStdioServer,
} from "./mcp/server.js";
export type {
  JsonRpcRequest,
  JsonRpcResponse,
  McpToolDefinition,
} from "./mcp/server.js";

export { runCli, formatHelpText } from "./cli/index.js";
export type { CliIo } from "./cli/index.js";
