import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import type { ChannelSetupAdapter } from "openclaw/plugin-sdk/setup";
import { defaultPufferfishAccountId } from "./accounts.js";

export function patchPufferfishAccount(params: {
  cfg: OpenClawConfig;
  accountId: string;
  patch: Record<string, unknown>;
}): OpenClawConfig {
  // 统一写入 channels.pufferfish.accounts.<accountId>，避免 top-level/bots 多入口漂移。
  const accountId = params.accountId.trim();
  const prev = (params.cfg.channels?.pufferfish ?? {}) as Record<string, unknown>;
  const accounts = { ...(prev.accounts as Record<string, unknown> | undefined) };
  const existing = (accounts[accountId] as Record<string, unknown> | undefined) ?? {};
  return {
    ...params.cfg,
    channels: {
      ...params.cfg.channels,
      pufferfish: {
        ...prev,
        accounts: {
          ...accounts,
          [accountId]: {
            ...existing,
            ...params.patch,
          },
        },
      },
    },
  };
}

export const pufferfishSetupAdapter: ChannelSetupAdapter = {
  resolveAccountId: ({ cfg, accountId }) => accountId?.trim() || defaultPufferfishAccountId(cfg),
  validateInput: ({ input }) => {
    // channels add 的非交互校验：最小可用集为 apiUrl + privateKey。
    const raw = input as Record<string, unknown>;
    const apiUrl = (raw.apiUrl ?? raw.httpUrl ?? raw.url) as string | undefined;
    if (!apiUrl?.trim()) {
      return "QQvu requires --url (or --http-url/apiUrl).";
    }
    if (typeof raw.privateKey !== "string" || !raw.privateKey.trim()) {
      return "QQvu requires --private-key (Ed25519 PEM string).";
    }
    return null;
  },
  applyAccountConfig: ({ cfg, accountId, input }) => {
    // add 命令允许只更新部分字段，因此按 patch 合并而不是全量覆盖。
    const raw = input as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    const apiUrl = (raw.apiUrl ?? raw.httpUrl ?? raw.url) as string | undefined;
    if (typeof apiUrl === "string" && apiUrl.trim()) {
      patch.apiUrl = apiUrl.trim();
    }
    if (typeof raw.privateKey === "string") {
      patch.privateKey = raw.privateKey;
    }
    if (typeof raw.botUid === "string") {
      patch.botUid = raw.botUid.trim();
    }
    if (typeof raw.systemPrompt === "string") {
      patch.systemPrompt = raw.systemPrompt;
    }
    if (Array.isArray(raw.skills)) {
      patch.skills = raw.skills;
    }
    if (typeof raw.enabled === "boolean") {
      patch.enabled = raw.enabled;
    }
    return patchPufferfishAccount({ cfg, accountId, patch });
  },
};
