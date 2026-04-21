import {
  defineBundledChannelEntry,
  loadBundledEntryExportSync,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/channel-entry-contract";

export default defineBundledChannelEntry({
  id: "pufferfish",
  name: "QQvu",
  description: "QQvu / Pufferfish instant messaging channel for OpenClaw",
  importMetaUrl: import.meta.url,
  plugin: {
    specifier: "./channel-plugin-api.js",
    exportName: "pufferfishPlugin",
  },
  registerFull(api: OpenClawPluginApi) {
    const register = loadBundledEntryExportSync<(api: OpenClawPluginApi) => void>(import.meta.url, {
      specifier: "./src/bootstrap.js",
      exportName: "registerPufferfishGatewayRuntime",
    });
    register(api);
  },
});
