import type { OpenClawConfig } from "openclaw/plugin-sdk/config-runtime";
import type { PufferfishAccount, ResolvedPufferfishAccount } from "./types.js";

const PLACEHOLDER_ACCOUNT_ID = "default";

// 仅缓存“已 connect 成功后的运行态账号”，避免每次出站都重新握手。
const runtimeAccounts = new Map<string, PufferfishAccount>();

export function setRuntimeAccount(account: PufferfishAccount): void {
  runtimeAccounts.set(account.accountId, account);
}

export function removeRuntimeAccount(accountId: string): void {
  runtimeAccounts.delete(accountId);
}

type PufferfishSection = {
  accounts?: Record<string, unknown>;
  bots?: Record<string, unknown>;
};
type PufferfishConfigLike = OpenClawConfig | (Record<string, unknown> & { channels?: unknown });

/** Merge legacy `bots` with `accounts` (accounts wins on key collision). */
export function mergePufferfishAccountRows(cfg: PufferfishConfigLike): Record<string, unknown> {
  // 历史上曾使用 bots；第五步之后以 accounts 为准。
  // 这里仍做合并读取，保证老配置升级前不中断。
  const section = (cfg as { channels?: { pufferfish?: PufferfishSection } }).channels?.pufferfish;
  const fromAccounts =
    section?.accounts && typeof section.accounts === "object" ? section.accounts : {};
  const fromBots = section?.bots && typeof section.bots === "object" ? section.bots : {};
  return { ...fromBots, ...fromAccounts };
}

export function listMergedPufferfishAccountIds(cfg: PufferfishConfigLike): string[] {
  const hasChannelNode = Boolean(
    (cfg as { channels?: { pufferfish?: unknown } }).channels?.pufferfish,
  );
  const merged = mergePufferfishAccountRows(cfg);
  const ids = Object.keys(merged).filter((k) => k.trim().length > 0);
  if (ids.length > 0) {
    return ids;
  }
  // 若用户已显式存在 channels.pufferfish 但尚未填账号，返回占位 id 供 UI 显示入口。
  return hasChannelNode ? [PLACEHOLDER_ACCOUNT_ID] : [];
}

export function resolvePufferfishAccountFromConfig(
  cfg: PufferfishConfigLike,
  accountId?: string,
): ResolvedPufferfishAccount {
  const resolvedAccountId = accountId?.trim() ? accountId.trim() : "default";
  const runtime = runtimeAccounts.get(resolvedAccountId);
  if (runtime) {
    // 运行态 token/ws 信息优先；但 profile 字段仍跟随配置热更新。
    const merged = mergePufferfishAccountRows(cfg);
    const row = merged[resolvedAccountId] as Record<string, unknown> | undefined;
    return {
      ...runtime,
      privateKey: row?.privateKey,
      systemPrompt: typeof row?.systemPrompt === "string" ? row.systemPrompt : undefined,
      skills: Array.isArray(row?.skills) ? (row.skills as string[]) : undefined,
    };
  }

  const merged = mergePufferfishAccountRows(cfg);
  const account = merged[resolvedAccountId] as Record<string, unknown> | undefined;
  if (!account) {
    // 返回禁用占位账号，供列表/面板渲染，不触发实际网络行为。
    return {
      accountId: resolvedAccountId,
      enabled: false,
      apiUrl: "",
      wsUrl: "",
      botUserId: 0,
      botUid: undefined,
      token: "",
    };
  }

  return {
    accountId: resolvedAccountId,
    enabled: (account.enabled as boolean | undefined) ?? true,
    apiUrl: typeof account.apiUrl === "string" ? account.apiUrl : "http://localhost:8080",
    wsUrl: typeof account.wsUrl === "string" ? account.wsUrl : "ws://localhost:8080/v1/ai-bot/ws",
    botUserId: Number(account.botUserId ?? 0),
    botUid: typeof account.botUid === "string" ? account.botUid : resolvedAccountId,
    token: typeof account.token === "string" ? account.token : "",
    // privateKey 允许 SecretInput（字符串或 SecretRef），所以保留 unknown。
    privateKey: (account as { privateKey?: unknown }).privateKey,
    systemPrompt: typeof account.systemPrompt === "string" ? account.systemPrompt : undefined,
    skills: Array.isArray(account.skills) ? (account.skills as string[]) : undefined,
  };
}

export function defaultPufferfishAccountId(cfg: PufferfishConfigLike): string {
  const ids = listMergedPufferfishAccountIds(cfg).filter((id) => id !== PLACEHOLDER_ACCOUNT_ID);
  if (ids.length > 0) {
    return ids[0];
  }
  return PLACEHOLDER_ACCOUNT_ID;
}
