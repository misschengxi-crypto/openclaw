import crypto from "node:crypto";
import type { PufferfishAccount, SendMessageRequest, SendMessageResponse } from "./types.js";

export class PufferfishAPIClient {
  private baseURL: string;
  private token: string;
  private botUserId: number;

  constructor(account: PufferfishAccount) {
    this.baseURL = PufferfishAPIClient.normalizeBaseUrl(account.apiUrl);
    this.token = account.token;
    this.botUserId = account.botUserId ?? 0;
  }

  static normalizeBaseUrl(apiUrl: string): string {
    let url = apiUrl.trim().replace(/\/+$/u, "");
    if (url.endsWith("/v1")) {
      url = url.slice(0, -3);
    }
    try {
      const u = new URL(url);
      const host = u.hostname;
      const isInsecureSafeHost = this.isInsecureSafeHost(host);
      if (u.protocol === "http:" && !isInsecureSafeHost) {
        u.protocol = "https:";
      }
      url = u.toString().replace(/\/+$/u, "");
    } catch {
      // keep raw
    }
    return url;
  }

  static normalizeWsUrl(apiUrl: string, wsUrl: string): string {
    const ws = wsUrl.trim();
    if (!ws) {
      return ws;
    }
    try {
      const u = new URL(ws);
      const host = u.hostname;
      const isInsecureSafeHost = this.isInsecureSafeHost(host);
      if (u.protocol === "ws:" && !isInsecureSafeHost) {
        u.protocol = "wss:";
      }
      return u.toString();
    } catch {
      return ws;
    }
  }

  static async connectBot(
    apiUrl: string,
    botUid: string,
    privateKeyPem: string,
  ): Promise<PufferfishAccount> {
    const base = PufferfishAPIClient.normalizeBaseUrl(apiUrl);
    const challengeResp = await fetch(`${base}/v1/ai-bot/connect/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botUid }),
    });
    if (!challengeResp.ok) {
      const text = await challengeResp.text().catch(() => "");
      throw new Error(`connect challenge failed: ${challengeResp.status} ${text}`);
    }
    const challenge = (await challengeResp.json()) as {
      challengeId?: string;
      nonce?: string;
    };
    const challengeId =
      typeof challenge.challengeId === "string" ? challenge.challengeId.trim() : "";
    const nonceB64 = typeof challenge.nonce === "string" ? challenge.nonce.trim() : "";
    if (!challengeId || !nonceB64) {
      throw new Error(`connect challenge returned invalid payload: ${JSON.stringify(challenge)}`);
    }

    const nonceBytes = Buffer.from(nonceB64, "base64");
    if (!nonceBytes.length) {
      throw new Error("connect challenge nonce parse failed");
    }
    const key = crypto.createPrivateKey(privateKeyPem);
    const signature = crypto.sign(null, nonceBytes, key).toString("base64");

    const response = await fetch(`${base}/v1/ai-bot/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botUid, challengeId, signature }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`connect failed: ${response.status} ${text}`);
    }

    const data = (await response.json()) as {
      accountId?: string;
      botUid?: string;
      enabled?: boolean;
      apiUrl?: string;
      wsUrl?: string;
      botUserId?: number;
      token?: string;
    };
    if (!data.enabled || !data.apiUrl || !data.wsUrl || !data.botUserId || !data.token) {
      throw new Error(`connect returned invalid payload: ${JSON.stringify(data)}`);
    }
    const normalizedWsUrl = PufferfishAPIClient.normalizeWsUrl(data.apiUrl, data.wsUrl);
    return {
      accountId: data.accountId ?? botUid,
      enabled: true,
      apiUrl: data.apiUrl,
      wsUrl: normalizedWsUrl,
      botUserId: data.botUserId,
      botUid: data.botUid ?? botUid,
      token: data.token,
    };
  }

  async sendMessage(params: SendMessageRequest): Promise<SendMessageResponse> {
    const encodedContent = this.encodeMessageContent(params.type, params.content, params.metadata);
    const body = JSON.stringify({
      botId: this.accountBotId(),
      chatId: params.chatId,
      messageType: params.type,
      content: encodedContent,
      metadata: this.toStringMap(params.metadata),
    });

    const response = await fetch(`${this.baseURL}/v1.AIBot/BotSendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    if (!response.ok) {
      throw new Error(`Failed to send message: ${response.status} ${response.statusText}`);
    }

    return response.json() as Promise<SendMessageResponse>;
  }

  async sendStreamMessage(params: {
    chatId: string;
    content: string;
    isStream: boolean;
    streamEnd: boolean;
    metadata?: Record<string, unknown>;
  }): Promise<SendMessageResponse> {
    const encodedContent = this.encodeMessageContent("text", params.content, {
      isStream: params.isStream,
      streamEnd: params.streamEnd,
    });
    const body = JSON.stringify({
      botId: this.accountBotId(),
      chatId: params.chatId,
      messageType: "text",
      content: encodedContent,
      metadata: this.toStringMap({
        ...params.metadata,
        isStream: params.isStream,
        streamEnd: params.streamEnd,
      }),
    });

    const response = await fetch(`${this.baseURL}/v1.AIBot/BotSendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });

    if (!response.ok) {
      throw new Error(`Failed to send stream message: ${response.status} ${response.statusText}`);
    }

    return response.json() as Promise<SendMessageResponse>;
  }

  async uploadFile(fileData: Buffer, fileName: string): Promise<string> {
    const presignedResp = await fetch(`${this.baseURL}/v1/file/presigned`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fileName }),
    });

    if (!presignedResp.ok) {
      throw new Error("Failed to get presigned URL");
    }

    const { uploadUrl, publicUrl } = (await presignedResp.json()) as {
      uploadUrl: string;
      publicUrl: string;
    };

    const uploadResp = await fetch(uploadUrl, {
      method: "PUT",
      body: new Uint8Array(fileData),
    });

    if (!uploadResp.ok) {
      throw new Error("Failed to upload file");
    }

    return publicUrl;
  }

  async downloadFile(url: string): Promise<Buffer> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to download file: ${response.status}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  private accountBotId(): number {
    return this.botUserId;
  }

  private static isInsecureSafeHost(hostname: string): boolean {
    const host = hostname.trim().toLowerCase();
    if (!host) {
      return false;
    }
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      return true;
    }
    if (this.isPrivateIPv4(host)) {
      return true;
    }
    if (host.startsWith("[") && host.endsWith("]")) {
      const unwrapped = host.slice(1, -1);
      if (unwrapped === "::1") {
        return true;
      }
      if (unwrapped.startsWith("fc") || unwrapped.startsWith("fd")) {
        return true;
      }
      if (unwrapped.startsWith("fe80:")) {
        return true;
      }
    }
    return false;
  }

  private static isPrivateIPv4(host: string): boolean {
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u);
    if (!m) {
      return false;
    }
    const nums = m.slice(1).map((v) => Number(v));
    if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = nums;
    if (a === 10) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    return false;
  }

  private encodeMessageContent(
    type: "text" | "image" | "file",
    content: string,
    metadata?: Record<string, unknown>,
  ): string {
    const kind = type;
    const msg: Record<string, unknown> = { kind };
    if (type === "text") {
      msg.text = content;
    } else if (type === "image") {
      msg.mediaList = [{ url: content }];
      const caption = typeof metadata?.caption === "string" ? metadata.caption : null;
      if (caption) {
        (msg.mediaList as Array<Record<string, unknown>>)[0].caption = caption;
      }
    } else if (type === "file") {
      const fileName = typeof metadata?.fileName === "string" ? metadata.fileName : "file";
      msg.file = {
        url: content,
        name: fileName,
      };
      const caption = typeof metadata?.caption === "string" ? metadata.caption : null;
      if (caption) {
        (msg.file as Record<string, unknown>).caption = caption;
      }
    } else {
      msg.text = content;
    }
    const json = JSON.stringify(msg);
    return Buffer.from(json, "utf8").toString("base64");
  }

  private toStringMap(input?: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    if (!input) {
      return out;
    }
    for (const [k, v] of Object.entries(input)) {
      out[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    return out;
  }
}
