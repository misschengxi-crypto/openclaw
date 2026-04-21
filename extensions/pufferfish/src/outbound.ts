import type { ChannelOutboundAdapter, ChannelPlugin } from "openclaw/plugin-sdk/core";
import { chunkTextForOutbound } from "openclaw/plugin-sdk/text-chunking";
import { resolvePufferfishAccountFromConfig } from "./accounts.js";
import { PufferfishAPIClient } from "./api-client.js";
import { normalizePufferfishChatId, validatePufferfishAccountReady } from "./targets.js";
import type { ResolvedPufferfishAccount } from "./types.js";

export const pufferfishOutboundAdapter: NonNullable<
  ChannelPlugin<ResolvedPufferfishAccount>["outbound"]
> = {
  deliveryMode: "direct",
  chunker: chunkTextForOutbound,
  chunkerMode: "text",
  textChunkLimit: 4000,
  sendText: async ({ cfg, to, text, accountId }) => {
    const chatId = normalizePufferfishChatId(to.trim());
    const account = resolvePufferfishAccountFromConfig(cfg, accountId ?? undefined);
    const notReady = validatePufferfishAccountReady(account);
    if (notReady) {
      return { channel: "pufferfish", messageId: "", meta: { error: notReady } };
    }

    const client = new PufferfishAPIClient(account);
    try {
      const res = await client.sendMessage({
        chatId,
        type: "text",
        content: text,
      });
      return {
        channel: "pufferfish",
        messageId: res.messageId ?? "",
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      return { channel: "pufferfish", messageId: "", meta: { error: msg } };
    }
  },
  sendMedia: async ({ cfg, to, text: _text, mediaUrl, accountId }) => {
    const chatId = normalizePufferfishChatId(to.trim());
    const url = mediaUrl?.trim() ?? "";
    const account = resolvePufferfishAccountFromConfig(cfg, accountId ?? undefined);
    const notReady = validatePufferfishAccountReady(account);
    if (notReady) {
      return { channel: "pufferfish", messageId: "", meta: { error: notReady } };
    }
    if (!url) {
      return { channel: "pufferfish", messageId: "", meta: { error: "mediaUrl is required" } };
    }

    const client = new PufferfishAPIClient(account);
    try {
      const buf = await client.downloadFile(url);
      // Lightweight image vs file: inspect JPEG magic bytes.
      const isLikelyImage =
        buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      const fileName = isLikelyImage ? "image.jpg" : "file.bin";
      const ossUrl = await client.uploadFile(buf, fileName);
      const res = await client.sendMessage({
        chatId,
        type: isLikelyImage ? "image" : "file",
        content: ossUrl,
        metadata: isLikelyImage ? undefined : { fileName },
      });
      return {
        channel: "pufferfish",
        messageId: res.messageId ?? "",
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      return { channel: "pufferfish", messageId: "", meta: { error: msg } };
    }
  },
} satisfies ChannelOutboundAdapter;
