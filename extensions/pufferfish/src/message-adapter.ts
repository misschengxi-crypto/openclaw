import type { OpenClawMessage, PufferfishMessage } from "./types.js";

export class MessageAdapter {
  private isDataUrl(value: string): boolean {
    return /^data:[^;,]+;base64,/iu.test(value.trim());
  }

  private decodedMediaUrl(
    decoded: Record<string, unknown> | null,
    kinds: string[],
  ): string | undefined {
    const kind = typeof decoded?.kind === "string" ? decoded.kind.toLowerCase() : "";
    if (!decoded || !kinds.includes(kind)) {
      return undefined;
    }
    const mediaFromList = (decoded as { mediaList?: Array<{ url?: string }> }).mediaList?.[0]?.url;
    if (typeof mediaFromList === "string" && mediaFromList.trim()) {
      return mediaFromList;
    }
    const fileUrl = (decoded as { file?: { url?: string } }).file?.url;
    if (typeof fileUrl === "string" && fileUrl.trim()) {
      return fileUrl;
    }
    return undefined;
  }

  private tryDecodeMessageContent(content: string): unknown {
    if (!content) {
      return null;
    }
    try {
      const jsonStr = Buffer.from(content, "base64").toString("utf8");
      return JSON.parse(jsonStr) as unknown;
    } catch {
      return null;
    }
  }

  toOpenClawMessage(msg: PufferfishMessage): OpenClawMessage {
    const result: OpenClawMessage = {
      metadata: {
        messageId: msg.messageId,
        chatId: msg.chatId,
        userId: msg.userId,
        timestamp: msg.timestamp,
        ...msg.metadata,
      },
    };

    const decoded = this.tryDecodeMessageContent(msg.content) as Record<string, unknown> | null;

    switch (msg.type) {
      case "text": {
        if (decoded?.kind === "text" && typeof decoded.text === "string") {
          result.text = decoded.text;
        } else if (this.decodedMediaUrl(decoded, ["image"])) {
          result.imageUrl = this.decodedMediaUrl(decoded, ["image"]);
          result.text = "[图片]";
          result.metadata = { ...result.metadata, mediaType: "image" };
        } else if (this.decodedMediaUrl(decoded, ["audio"])) {
          result.fileUrl = this.decodedMediaUrl(decoded, ["audio"]);
          result.text = "[语音消息]";
          result.metadata = { ...result.metadata, mediaType: "audio" };
        } else if (this.decodedMediaUrl(decoded, ["video"])) {
          result.fileUrl = this.decodedMediaUrl(decoded, ["video"]);
          result.text = "[视频]";
          result.metadata = { ...result.metadata, mediaType: "video" };
        } else if (this.decodedMediaUrl(decoded, ["file"])) {
          result.fileUrl = this.decodedMediaUrl(decoded, ["file"]);
          result.text = "[文件]";
          result.metadata = { ...result.metadata, mediaType: "file" };
        } else if (this.isDataUrl(msg.content)) {
          // 某些服务端会把图片/语音 data-url 以 text 透传，这里做兜底识别。
          result.imageUrl = msg.content;
          result.text = "[图片]";
          result.metadata = { ...result.metadata, mediaType: "image" };
        } else {
          result.text = msg.content;
        }
        break;
      }
      case "image": {
        const imgUrl: string | undefined = this.decodedMediaUrl(decoded, ["image"]);
        result.imageUrl = imgUrl || msg.content;
        result.text = "[图片]";
        result.metadata = { ...result.metadata, mediaType: "image" };
        break;
      }
      case "file": {
        const fileUrl: string | undefined = this.decodedMediaUrl(decoded, ["file"]);
        const fileNameFromContent: string | undefined =
          decoded?.kind === "file"
            ? (decoded as { file?: { url?: string; name?: string } }).file?.name
            : undefined;

        result.fileUrl = fileUrl || msg.content;
        result.fileName = fileNameFromContent || (msg.metadata?.fileName as string) || "file";
        result.text = `[文件: ${result.fileName}]`;
        result.metadata = { ...result.metadata, mediaType: "file" };
        break;
      }
      case "audio": {
        const audioUrl: string | undefined = this.decodedMediaUrl(decoded, ["audio"]);
        result.fileUrl = audioUrl || msg.content;
        result.text = "[语音消息]";
        result.metadata = { ...result.metadata, mediaType: "audio" };
        break;
      }
      case "video": {
        const videoUrl: string | undefined = this.decodedMediaUrl(decoded, ["video"]);
        result.fileUrl = videoUrl || msg.content;
        result.text = "[视频]";
        result.metadata = { ...result.metadata, mediaType: "video" };
        break;
      }
      default: {
        result.text =
          decoded?.kind === "text" && typeof (decoded as { text?: string }).text === "string"
            ? (decoded as { text: string }).text
            : msg.content;
      }
    }

    return result;
  }
}
