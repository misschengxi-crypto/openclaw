import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/channel-entry-contract";
import { mergePufferfishAccountRows, removeRuntimeAccount, setRuntimeAccount } from "./accounts.js";
import { PufferfishAPIClient } from "./api-client.js";
import { pufferfishPlugin } from "./channel.js";
import { MessageAdapter } from "./message-adapter.js";
import type { PufferfishAccount, PufferfishAccountConfig } from "./types.js";
import { PufferfishWebSocketClient } from "./websocket-client.js";

function shouldSkipBotBootstrap(): boolean {
  // 处理 plugins 管理命令时不做账号连通，避免 install/list 等命令被外部依赖阻塞。
  const argv = new Set(process.argv.map((part) => part.toLowerCase()));
  const hasPluginsKeyword = argv.has("plugins");
  if (!hasPluginsKeyword) {
    return false;
  }
  return (
    argv.has("install") ||
    argv.has("uninstall") ||
    argv.has("remove") ||
    argv.has("list") ||
    argv.has("ls") ||
    argv.has("enable") ||
    argv.has("disable")
  );
}

async function seedMinimalChannelConfigIfMissing(api: OpenClawPluginApi): Promise<void> {
  const cfg = api.config as { channels?: Record<string, unknown> } | undefined;
  if (!cfg) {
    return;
  }
  cfg.channels = cfg.channels ?? {};
  if (cfg.channels.pufferfish) {
    return;
  }
  cfg.channels.pufferfish = { accounts: {} };

  const configPath = join(homedir(), ".openclaw", "openclaw.json");
  try {
    const raw = await readFile(configPath, "utf8");
    const diskCfg = JSON.parse(raw || "{}") as Record<string, unknown>;
    const diskChannels = (diskCfg.channels ?? {}) as Record<string, unknown>;
    if (!diskChannels.pufferfish) {
      diskCfg.channels = { ...diskChannels, pufferfish: { accounts: {} } };
      await writeFile(configPath, `${JSON.stringify(diskCfg, null, 2)}\n`, "utf8");
      api.logger?.info?.(
        "Initialized channels.pufferfish.accounts = {} (first-run placeholder; configure bots to connect).",
      );
    }
  } catch (error) {
    const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
    api.logger?.warn?.(`Could not write default pufferfish config to openclaw.json: ${msg}`);
  }
}

function normalizeSkills(skills: unknown): string[] {
  // 发送给后端前做去重和去空，防止重复技能增加推理噪音。
  if (!Array.isArray(skills)) {
    return [];
  }
  const unique = new Set<string>();
  const result: string[] = [];
  for (const item of skills) {
    const value = typeof item === "string" ? item.trim() : "";
    if (!value || unique.has(value)) {
      continue;
    }
    unique.add(value);
    result.push(value);
  }
  return result;
}

export function registerPufferfishGatewayRuntime(api: OpenClawPluginApi): void {
  api.logger?.info?.("Pufferfish (QQvu) bundled channel runtime: wiring WebSocket ingress.");

  const skipBootstrapForPluginMgmt = shouldSkipBotBootstrap();

  if (!skipBootstrapForPluginMgmt) {
    seedMinimalChannelConfigIfMissing(api).catch((error) => {
      const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
      api.logger?.warn?.(`Failed to seed default pufferfish config: ${msg}`);
    });
  }

  const runtimeConnections = new Map<
    string,
    {
      account: PufferfishAccount;
      wsClient: PufferfishWebSocketClient;
    }
  >();

  const sendSyncConfig = (
    account: PufferfishAccount,
    wsClient: PufferfishWebSocketClient,
  ): void => {
    if (!wsClient.isOpen()) {
      return;
    }
    const cfg = api.config ?? {};
    const mergedRows = mergePufferfishAccountRows(cfg) as Record<string, PufferfishAccountConfig>;
    const row = mergedRows[account.accountId];
    const systemPrompt = row?.systemPrompt?.trim() ?? "";
    const skills = normalizeSkills(row?.skills);

    wsClient.send({
      // 与 Pufferfish 约定：连接后通过 sync_config 下发提示词和工具白名单。
      action: "sync_config",
      systemPrompt,
      skills,
    });

    if (!systemPrompt) {
      api.logger?.info?.(
        `Sent sync_config with empty systemPrompt [accountId=${account.accountId}] [botUserId=${account.botUserId}] [skills=${skills.length}]`,
      );
      return;
    }
    api.logger?.info?.(
      `Sent sync_config [accountId=${account.accountId}] [botUserId=${account.botUserId}] [skills=${skills.length}]`,
    );
  };

  const ingestIncomingMessage = async (payload: {
    account: PufferfishAccount;
    channelId: string;
    accountId: string;
    chatId: string;
    senderId: string;
    messageId: string;
    message: {
      text?: string;
      imageUrl?: string;
      fileUrl?: string;
      metadata?: Record<string, unknown>;
    };
    timestamp: number;
  }): Promise<void> => {
    // 核心路径：Pufferfish 入站消息 -> OpenClaw 会话/路由 -> 统一 reply dispatcher。
    const rawBody = typeof payload?.message?.text === "string" ? payload.message.text : "";
    const inboundMediaUrl =
      typeof payload?.message?.imageUrl === "string" && payload.message.imageUrl.trim()
        ? payload.message.imageUrl.trim()
        : typeof payload?.message?.fileUrl === "string" && payload.message.fileUrl.trim()
          ? payload.message.fileUrl.trim()
          : undefined;
    const inboundMediaTypeRaw = payload?.message?.metadata?.mediaType;
    const inboundMediaType =
      typeof inboundMediaTypeRaw === "string" && inboundMediaTypeRaw.trim()
        ? inboundMediaTypeRaw.trim()
        : payload?.message?.imageUrl
          ? "image"
          : payload?.message?.fileUrl
            ? "file"
            : undefined;
    const tsMs = payload.timestamp < 1e12 ? payload.timestamp * 1000 : payload.timestamp;

    const senderAddress = `${payload.channelId}:${payload.senderId}`;
    const recipientAddress = payload.chatId;
    const conversationLabel = payload.chatId;

    const normalizeReplyText = (raw: string): string => {
      const s = raw;
      if (!s.trim()) {
        return "";
      }

      const fenced = s.match(/```json\s*([\s\S]*?)\s*```/i);
      // 兼容“JSON 包裹回复”格式，优先抽取 parameters.message 作为最终文本。
      const candidate = fenced?.[1]?.trim() ?? (s.trim().startsWith("{") ? s.trim() : "");
      if (candidate) {
        try {
          const obj: { parameters?: { message?: string } } = JSON.parse(candidate) as {
            parameters?: { message?: string };
          };
          const msg = obj?.parameters?.message;
          if (typeof msg === "string" && msg.trim()) {
            return msg.trim();
          }
        } catch {
          // ignore
        }
      }

      const inlineMsg = s.match(/"message"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (inlineMsg?.[1]) {
        return inlineMsg[1].replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
      }

      return s;
    };

    const channelRuntime = api?.runtime?.channel;
    if (
      !channelRuntime?.routing?.resolveAgentRoute ||
      !channelRuntime?.session?.resolveStorePath ||
      !channelRuntime?.session?.readSessionUpdatedAt ||
      !channelRuntime?.session?.recordInboundSession ||
      !channelRuntime?.reply?.resolveEnvelopeFormatOptions ||
      !channelRuntime?.reply?.formatAgentEnvelope ||
      !channelRuntime?.reply?.finalizeInboundContext ||
      !channelRuntime?.reply?.dispatchReplyWithBufferedBlockDispatcher
    ) {
      throw new Error(
        "OpenClaw runtime.channel APIs are incomplete; cannot handle Pufferfish ingress.",
      );
    }

    const deliver = async (outboundPayload: {
      text?: string;
      mediaUrls?: string[];
      mediaUrl?: string;
    }) => {
      const client = new PufferfishAPIClient(payload.account);
      // 回包默认带 cancel_target_msg_id，便于客户端关联/覆盖原会话消息。
      const cancelMeta = { cancel_target_msg_id: payload.messageId };
      const rawText = typeof outboundPayload?.text === "string" ? outboundPayload.text : "";

      const tryExecuteToolCallPlan = async (raw: string): Promise<string | null> => {
        // 兼容一个轻量工具调用协议：当模型返回 json tool plan 时，本地执行并回填文本结果。
        if (!raw || !raw.includes("```json")) {
          return null;
        }
        const blocks = raw.match(/```json\s*([\s\S]*?)\s*```/gi) ?? [];
        if (blocks.length === 0) {
          return null;
        }

        const baseUrl = payload.account.apiUrl.trim().replace(/\/+$/u, "").replace(/\/v1$/u, "");
        const token = payload.account.token;
        if (!baseUrl || !token) {
          return null;
        }

        for (const block of blocks) {
          const candidate = block
            .replace(/```json/gi, "")
            .replace(/```/g, "")
            .trim();
          if (!candidate) {
            continue;
          }
          let obj: { name?: string; parameters?: { userId?: number } };
          try {
            obj = JSON.parse(candidate) as { name?: string; parameters?: { userId?: number } };
          } catch {
            continue;
          }

          const toolName = obj?.name;
          const params = obj?.parameters ?? {};
          if (toolName === "pufferfish_get_user_info") {
            const userId = params?.userId;
            if (typeof userId !== "number") {
              continue;
            }

            try {
              const resp = await fetch(`${baseUrl}/v1/user/${userId}`, {
                method: "GET",
                headers: {
                  Authorization: `Bearer ${token}`,
                  "Content-Type": "application/json",
                },
              });
              if (!resp.ok) {
                continue;
              }
              const user = (await resp.json()) as { nickname?: string; username?: string };
              const nickname = user?.nickname ?? "";
              const username = user?.username ?? "";
              if (nickname && username) {
                return `User info: ${nickname} (@${username})`;
              }
              return nickname ? `User info: ${nickname}` : null;
            } catch {
              continue;
            }
          }
        }

        return null;
      };

      const executedText = await tryExecuteToolCallPlan(rawText);
      const text = normalizeReplyText(executedText ?? rawText);

      const mediaUrls: string[] = Array.isArray(outboundPayload?.mediaUrls)
        ? outboundPayload.mediaUrls
        : outboundPayload?.mediaUrl
          ? [outboundPayload.mediaUrl]
          : [];

      for (const mediaUrl of mediaUrls) {
        const buf = await client.downloadFile(mediaUrl);
        const mime = api?.runtime?.media?.detectMime
          ? await api.runtime.media.detectMime({ buffer: buf })
          : undefined;

        if (mime && mime.startsWith("image/")) {
          // 图片按 image 消息发送，文件按 file 消息发送，保持下游展示语义。
          const ossUrl = await client.uploadFile(buf, "image.jpg");
          await client.sendMessage({
            chatId: payload.chatId,
            type: "image",
            content: ossUrl,
            metadata: cancelMeta,
          });
        } else {
          const fileExt = mime?.split("/")?.[1] ?? "bin";
          const fileName = `file.${fileExt}`;
          const ossUrl = await client.uploadFile(buf, fileName);
          await client.sendMessage({
            chatId: payload.chatId,
            type: "file",
            content: ossUrl,
            metadata: { fileName, ...cancelMeta },
          });
        }
      }

      if (text) {
        await client.sendMessage({
          chatId: payload.chatId,
          type: "text",
          content: text,
          metadata: cancelMeta,
        });
      }
    };

    const route = channelRuntime.routing.resolveAgentRoute({
      cfg: api.config,
      channel: payload.channelId,
      accountId: payload.accountId,
      peer: {
        kind: "direct",
        id: payload.senderId,
      },
    });
    const storePath = channelRuntime.session.resolveStorePath(api.config?.session?.store, {
      agentId: route.agentId,
    });
    const previousTimestamp = channelRuntime.session.readSessionUpdatedAt({
      storePath,
      sessionKey: route.sessionKey,
    });
    const envelopeOptions = channelRuntime.reply.resolveEnvelopeFormatOptions(api.config);
    const channelLabel =
      typeof pufferfishPlugin.meta?.label === "string"
        ? pufferfishPlugin.meta.label
        : payload.channelId;
    const body = channelRuntime.reply.formatAgentEnvelope({
      channel: channelLabel,
      from: conversationLabel,
      timestamp: tsMs,
      previousTimestamp,
      envelope: envelopeOptions,
      body: rawBody,
    });
    const ctxPayload = channelRuntime.reply.finalizeInboundContext({
      Body: body,
      BodyForAgent: rawBody,
      RawBody: rawBody,
      CommandBody: rawBody,
      ...(inboundMediaUrl ? { MediaUrl: inboundMediaUrl } : {}),
      ...(inboundMediaType ? { MediaType: inboundMediaType } : {}),
      From: senderAddress,
      To: recipientAddress,
      SessionKey: route.sessionKey,
      AccountId: route.accountId ?? payload.accountId,
      ChatType: "direct",
      ConversationLabel: conversationLabel,
      SenderId: payload.senderId,
      Provider: payload.channelId,
      Surface: payload.channelId,
      MessageSid: payload.messageId,
      MessageSidFull: payload.messageId,
      Timestamp: tsMs,
      OriginatingChannel: payload.channelId,
      OriginatingTo: payload.chatId,
    });

    await channelRuntime.session.recordInboundSession({
      storePath,
      sessionKey: route.sessionKey,
      ctx: ctxPayload,
      onRecordError: (err: unknown) => {
        api.logger?.error?.(`Pufferfish inbound: record session failed: ${String(err)}`);
      },
    });

    await channelRuntime.reply.dispatchReplyWithBufferedBlockDispatcher({
      ctx: ctxPayload,
      cfg: api.config,
      dispatcherOptions: {
        deliver,
        onError: (err: unknown, info: { kind: string }) => {
          api.logger?.error?.(`Pufferfish inbound: dispatch failed (${info.kind}): ${String(err)}`);
        },
      },
    });
  };

  const disconnectAccount = (accountId: string): void => {
    const runtime = runtimeConnections.get(accountId);
    if (!runtime) {
      return;
    }
    api.logger?.info?.(`Closing Pufferfish WebSocket [account: ${accountId}]`);
    runtime.wsClient.disconnect();
    removeRuntimeAccount(accountId);
    runtimeConnections.delete(accountId);
  };

  const connectAccount = (account: PufferfishAccount): void => {
    const existing = runtimeConnections.get(account.accountId);
    if (
      existing &&
      existing.account.apiUrl === account.apiUrl &&
      existing.account.wsUrl === account.wsUrl &&
      existing.account.botUserId === account.botUserId
    ) {
      // 配置未变更则复用现有连接，仅刷新 account 信息并补发 sync_config。
      existing.account = account;
      existing.wsClient.updateAccount(account);
      setRuntimeAccount(account);
      if (existing.wsClient.isOpen()) {
        sendSyncConfig(account, existing.wsClient);
        return;
      }
      existing.wsClient.connect().catch((error) => {
        const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
        api.logger?.error?.(
          `Pufferfish WebSocket connect failed [account: ${account.accountId}]: ${msg}`,
        );
      });
      return;
    }
    if (existing) {
      disconnectAccount(account.accountId);
    }

    const wsClient = new PufferfishWebSocketClient(account);
    const adapter = new MessageAdapter();

    wsClient.on("connected", () => {
      api.logger?.info?.(
        `Pufferfish WebSocket connected [accountId=${account.accountId}] [botUserId=${account.botUserId}]`,
      );
    });

    wsClient.on("hello_ack", (ack: { status?: string; minPluginVersion?: string }) => {
      const status = (ack?.status ?? "pending").toLowerCase();
      const minPluginVersion = ack?.minPluginVersion ?? "unknown";
      api.logger?.info?.(
        `Pufferfish hello_ack [accountId=${account.accountId}] [botUserId=${account.botUserId}] status=${status} minPluginVersion=${minPluginVersion}`,
      );
      sendSyncConfig(account, wsClient);
    });

    wsClient.on("disconnected", () => {
      api.logger?.warn?.(
        `Pufferfish WebSocket disconnected [accountId=${account.accountId}] [botUserId=${account.botUserId}]`,
      );
    });

    wsClient.on("error", (error: unknown) => {
      const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
      api.logger?.error?.(
        `Pufferfish WebSocket error [accountId=${account.accountId}] [botUserId=${account.botUserId}]: ${msg}`,
      );
    });

    wsClient.on("message", async (msg) => {
      try {
        const m = msg as import("./types.js").PufferfishMessage;
        api.logger?.debug?.(`Pufferfish inbound messageId=${m.messageId}`);
        const openclawMsg = adapter.toOpenClawMessage(m);
        await ingestIncomingMessage({
          account,
          channelId: "pufferfish",
          accountId: account.accountId,
          chatId: m.chatId,
          senderId: m.userId.toString(),
          messageId: m.messageId,
          message: openclawMsg,
          timestamp: m.timestamp,
        });
      } catch (error) {
        const errMsg = error instanceof Error ? (error.stack ?? error.message) : String(error);
        api.logger?.error?.(
          `Pufferfish message handling failed [accountId=${account.accountId}]: ${errMsg}`,
        );
      }
    });

    runtimeConnections.set(account.accountId, { account, wsClient });
    setRuntimeAccount(account);
    wsClient.connect().catch((error) => {
      const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
      api.logger?.error?.(
        `Pufferfish WebSocket connect failed [account: ${account.accountId}]: ${msg}`,
      );
    });
  };

  const applyAccounts = (accounts: PufferfishAccount[]): void => {
    // 以“配置中的 enabled 账号集”为准做增量对齐：新增连接、保留有效、移除过期。
    const nextIds = new Set<string>();
    for (const account of accounts) {
      if (!account.enabled) {
        continue;
      }
      nextIds.add(account.accountId);
      connectAccount(account);
    }
    for (const accountId of runtimeConnections.keys()) {
      if (!nextIds.has(accountId)) {
        disconnectAccount(accountId);
      }
    }
  };

  const loadBotAccounts = async (): Promise<void> => {
    const mergedAccountRows = mergePufferfishAccountRows(api.config ?? {}) as Record<
      string,
      PufferfishAccountConfig
    >;

    if (Object.keys(mergedAccountRows).length === 0) {
      api.logger?.warn?.(
        "QQvu (pufferfish) channel loaded but no accounts are configured. Add channels.pufferfish.accounts in openclaw.json.",
      );
      applyAccounts([]);
      return;
    }

    const accounts: PufferfishAccount[] = [];
    for (const [rawAccountId, rowRaw] of Object.entries(mergedAccountRows)) {
      const accountId = rawAccountId.trim();
      const row = rowRaw;
      const apiUrl = row?.apiUrl?.trim() ?? "";
      const botUid = (row?.botUid ?? accountId).trim();
      const privateKey = row?.privateKey?.trim() ?? "";
      const enabled = row?.enabled ?? true;
      if (!enabled || !apiUrl || !botUid) {
        // 非完整配置直接跳过，避免噪声报错。
        continue;
      }
      try {
        if (!privateKey) {
          throw new Error("missing privateKey (PEM) — cannot call /v1/ai-bot/connect");
        }
        const account = await PufferfishAPIClient.connectBot(apiUrl, botUid, privateKey);
        account.accountId = accountId;
        account.botUid = botUid;
        accounts.push(account);
      } catch (error) {
        const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
        api.logger?.error?.(
          `Pufferfish connect failed [accountId=${accountId}] [botUid=${botUid}]: ${msg}`,
        );
      }
    }
    applyAccounts(accounts);
  };

  if (skipBootstrapForPluginMgmt) {
    api.logger?.info?.("Plugin management command detected; skipping Pufferfish bot bootstrap.");
  } else {
    api.logger?.info?.(
      "Pufferfish channel using bot connect (/v1/ai-bot/connect) + WebSocket ingress.",
    );
    loadBotAccounts().catch((error) => {
      const msg = error instanceof Error ? (error.stack ?? error.message) : String(error);
      api.logger?.error?.(`Failed to load Pufferfish accounts: ${msg}`);
    });
  }

  api.on("gateway_stop", () => {
    // 网关停止时主动断连，避免残留 ws/reconnect 定时器。
    for (const accountId of runtimeConnections.keys()) {
      disconnectAccount(accountId);
    }
  });
}
