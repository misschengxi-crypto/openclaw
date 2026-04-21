/**
 * Runtime message shapes and OpenClaw-facing types for the QQvu / Pufferfish channel.
 */
export interface PufferfishMessage {
  messageId: string;
  chatId: string;
  userId: number;
  type: "text" | "image" | "file" | "audio" | "video";
  content: string;
  metadata?: Record<string, unknown>;
  timestamp: number;
  isStream?: boolean;
  streamEnd?: boolean;
}

/** Runtime + config overlay: token/wsUrl/botUserId refresh after connect. */
export type ResolvedPufferfishAccount = PufferfishAccount & {
  privateKey?: unknown;
  systemPrompt?: string;
  skills?: string[];
};

/** After connect + WebSocket bootstrap (token + endpoints from server). */
export interface PufferfishAccount {
  accountId: string;
  enabled: boolean;
  apiUrl: string;
  wsUrl: string;
  botUserId: number;
  botUid?: string;
  token: string;
}

/** Stored under channels.pufferfish.accounts.<accountId> (legacy: bots.<accountId>). */
export interface PufferfishAccountConfig {
  enabled?: boolean;
  apiUrl: string;
  botUid?: string;
  privateKey?: string;
  systemPrompt?: string;
  skills?: string[];
}

export type PufferfishBotProfile = {
  systemPrompt?: string;
  skills?: string[];
};

export interface OpenClawMessage {
  text?: string;
  imageUrl?: string;
  fileUrl?: string;
  fileName?: string;
  metadata?: Record<string, unknown>;
}

export interface SendMessageRequest {
  chatId: string;
  type: "text" | "image" | "file";
  content: string;
  metadata?: Record<string, unknown>;
}

export interface SendMessageResponse {
  messageId: string;
  timestamp: number;
}
