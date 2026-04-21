import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { getPluginVersion } from "./plugin-version.js";
import type { PufferfishAccount, PufferfishMessage } from "./types.js";

export class PufferfishWebSocketClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private account: PufferfishAccount;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private isConnecting = false;
  private shouldReconnect = true;
  private ackedMessageIds = new Set<string>();
  private ackedQueue: string[] = [];
  private static readonly pluginVersion = getPluginVersion();

  constructor(account: PufferfishAccount) {
    super();
    this.account = account;
  }

  private prefix(): string {
    const botUserId = this.account?.botUserId ?? 0;
    const accountId = this.account?.accountId ?? "unknown";
    return `[Pufferfish WS] [accountId=${accountId}] [botUserId=${botUserId}]`;
  }

  private tokenDigest(token: string): string {
    const value = token.trim();
    if (!value) {
      return "";
    }
    return Buffer.from(value).toString("base64").slice(0, 12);
  }

  updateAccount(account: PufferfishAccount): void {
    this.account = account;
  }

  isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (this.isConnecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) {
      return;
    }

    this.isConnecting = true;
    const tokenQ = encodeURIComponent(this.account.token);
    const botIdQ = encodeURIComponent(`${this.account.botUserId}`);
    const wsUrl = `${this.account.wsUrl}?token=${tokenQ}&botId=${botIdQ}`;
    const wsProtocol = (() => {
      try {
        return new URL(this.account.wsUrl).protocol;
      } catch {
        return "invalid";
      }
    })();

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.on("open", () => {
        this.isConnecting = false;
        this.emit("connected");
        this.send({
          action: "hello",
          pluginVersion: PufferfishWebSocketClient.pluginVersion,
        });
        this.startHeartbeat();
      });

      this.ws.on("message", (data: WebSocket.RawData) => {
        try {
          const raw = this.rawDataToString(data);
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && typeof parsed.action === "string") {
            const action = parsed.action.toLowerCase();
            if (action === "hello_ack") {
              this.emit("hello_ack", parsed);
              return;
            }
            if (action === "error") {
              this.emit("channel_error", parsed);
              return;
            }
          }
          const message = parsed as unknown as PufferfishMessage;
          this.ackInboundMessage((message as { messageId?: string }).messageId);
          this.emit("message", message);
        } catch (error) {
          const rawLen = this.rawDataToString(data).length;
          console.error(`${this.prefix()} Failed to parse message:`, error, `rawLen=${rawLen}`);
        }
      });

      this.ws.on("close", () => {
        this.isConnecting = false;
        this.stopHeartbeat();
        this.emit("disconnected");

        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      });

      this.ws.on("error", (error) => {
        this.isConnecting = false;
        console.error(
          `${this.prefix()} Error: wsUrlBase=${this.account.wsUrl} wsProtocol=${wsProtocol} tokenDigest=${this.tokenDigest(this.account.token)} botId=${this.account.botUserId}`,
          error,
        );
        this.emit("error", error);
      });
    } catch (error) {
      this.isConnecting = false;
      throw error;
    }
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.stopHeartbeat();

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  send(data: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  private ackInboundMessage(messageId: unknown): void {
    const id = typeof messageId === "string" ? messageId.trim() : "";
    if (!id || this.ackedMessageIds.has(id)) {
      return;
    }

    this.ackedMessageIds.add(id);
    this.ackedQueue.push(id);

    const maxSize = 5000;
    if (this.ackedQueue.length > maxSize) {
      const removed = this.ackedQueue.splice(0, this.ackedQueue.length - maxSize);
      for (const r of removed) {
        this.ackedMessageIds.delete(r);
      }
    }

    try {
      this.send({ action: "ack", ackIds: [id] });
    } catch {
      // ignore
    }
  }

  private rawDataToString(data: WebSocket.RawData): string {
    if (typeof data === "string") {
      return data;
    }
    if (data instanceof Buffer) {
      return data.toString("utf8");
    }
    if (Array.isArray(data)) {
      return Buffer.concat(data).toString("utf8");
    }
    if (data instanceof ArrayBuffer) {
      return Buffer.from(new Uint8Array(data)).toString("utf8");
    }
    return Buffer.from(data as Buffer).toString("utf8");
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.ping();
      }
    }, 30000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((error) => {
        console.error("[Pufferfish WS] Reconnect failed:", error);
      });
    }, 3000);
  }
}
