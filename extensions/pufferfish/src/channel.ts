import type { ChannelPlugin } from "openclaw/plugin-sdk/core";
import { resolvePufferfishAccountFromConfig } from "./accounts.js";
import { PufferfishAPIClient } from "./api-client.js";
import { pufferfishConfigAdapter } from "./config-adapter.js";
import { PufferfishChannelConfigSchema } from "./config-schema.js";
import { pufferfishOutboundAdapter } from "./outbound.js";
import { pufferfishSetupAdapter } from "./setup-core.js";
import { pufferfishSetupWizard } from "./setup-surface.js";
import { normalizePufferfishChatId } from "./targets.js";
import type { ResolvedPufferfishAccount } from "./types.js";

const pufferfishAuth: NonNullable<ChannelPlugin<ResolvedPufferfishAccount>["auth"]> = {
  login: async ({ cfg, accountId, runtime }) => {
    // 这里做的是“连通 + 鉴权校验”；真正运行期 token 仍由 gateway bootstrap 管理。
    const resolved = resolvePufferfishAccountFromConfig(cfg, accountId ?? undefined);
    const resolvedAccountId = resolved.accountId;
    const apiUrl = resolved.apiUrl.trim();
    const botUid = (resolved.botUid ?? resolvedAccountId).trim();
    const privateKeyRaw = resolved.privateKey;
    const privateKey = typeof privateKeyRaw === "string" ? privateKeyRaw.trim() : "";
    if (!apiUrl) {
      throw new Error(
        "pufferfish login requires channels.pufferfish.accounts.<id>.apiUrl (or run channels add first).",
      );
    }
    if (!privateKey) {
      throw new Error(
        // 目前 login 流程只接受 PEM 字符串，SecretRef 解析后续再接入。
        "pufferfish login requires channels.pufferfish.accounts.<id>.privateKey as a PEM string (SecretRef is not supported here yet).",
      );
    }
    const account = await PufferfishAPIClient.connectBot(apiUrl, botUid, privateKey);
    // login 成功只表示凭据有效；实际收发仍由 gateway runtime 启动连接。
    runtime.log(
      `QQvu login OK: account=${resolvedAccountId} botUid=${account.botUid ?? botUid} botUserId=${account.botUserId}`,
    );
  },
};

export const pufferfishPlugin: ChannelPlugin<ResolvedPufferfishAccount> = {
  id: "pufferfish",
  meta: {
    id: "pufferfish",
    label: "QQvu",
    selectionLabel: "QQvu (Pufferfish IM)",
    docsPath: "/channels/pufferfish",
    blurb: "Connect to QQvu / Pufferfish instant messaging with AI bot integration.",
    aliases: ["pf", "pufferfish-im"],
  },
  capabilities: {
    chatTypes: ["direct", "group"],
    media: true,
    threads: false,
    reactions: false,
  },
  reload: { configPrefixes: ["channels.pufferfish"] },
  configSchema: PufferfishChannelConfigSchema,
  config: pufferfishConfigAdapter,
  setupWizard: pufferfishSetupWizard,
  setup: pufferfishSetupAdapter,
  messaging: {
    // 统一 target 规范，降低上层输入差异（数字/user:/group: 等）。
    normalizeTarget: (target: string) => normalizePufferfishChatId(target),
    inferTargetChatType: ({ to }: { to: string }) => {
      const t = to.trim();
      if (/^group_\d+$/iu.test(t)) {
        return "group";
      }
      if (/^group:\d+$/iu.test(t)) {
        return "group";
      }
      if (/^channel:\d+$/iu.test(t)) {
        return "group";
      }
      if (/^user_\d+$/iu.test(t)) {
        return "direct";
      }
      if (/^user:\d+$/iu.test(t)) {
        return "direct";
      }
      if (/^\d+$/u.test(t)) {
        return "direct";
      }
      return undefined;
    },
    targetResolver: {
      hint: "DM: `user_<id>`, `user:<id>`, or numeric id. Group: `group_<id>` or `group:<id>`.",
      looksLikeId: (trimmed: string) => {
        if (/^(user|group)_\d+$/iu.test(trimmed)) {
          return true;
        }
        if (/^(user|group):\d+$/iu.test(trimmed)) {
          return true;
        }
        if (/^channel:\d+$/iu.test(trimmed)) {
          return true;
        }
        if (/^\d+$/u.test(trimmed)) {
          return true;
        }
        return false;
      },
      resolveTarget: async (params: {
        cfg: unknown;
        accountId?: string | null;
        input: string;
        normalized: string;
        preferredKind?: "group" | "user" | "channel";
      }) => {
        // 这里是“解析用户输入 -> 最终投递 ID”的最后落点。
        const raw = (params.normalized?.trim() ? params.normalized : params.input).trim();
        let chatId = normalizePufferfishChatId(raw);
        if (
          (params.preferredKind === "group" || params.preferredKind === "channel") &&
          /^\d+$/u.test(raw)
        ) {
          chatId = `group_${raw}`;
        } else if (params.preferredKind === "user" && /^\d+$/u.test(raw)) {
          chatId = `user_${raw}`;
        }
        const kind = /^group_/iu.test(chatId) ? "group" : "user";
        const display = chatId.replace(/^(user|group)_/iu, "");
        return {
          to: chatId,
          kind,
          display,
          source: "normalized" as const,
        };
      },
    },
  },
  outbound: pufferfishOutboundAdapter,
  auth: pufferfishAuth,
};
