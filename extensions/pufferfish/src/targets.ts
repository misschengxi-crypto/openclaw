import type { PufferfishAccount, ResolvedPufferfishAccount } from "./types.js";

export function normalizePufferfishChatId(raw: string): string {
  const t = raw.trim();
  if (!t) {
    return t;
  }

  const userColon = /^user:(\d+)$/iu.exec(t);
  if (userColon) {
    return `user_${userColon[1]}`;
  }
  if (/^user_\d+$/iu.test(t)) {
    return t;
  }

  const groupColon = /^group:(\d+)$/iu.exec(t);
  if (groupColon) {
    return `group_${groupColon[1]}`;
  }
  if (/^group_\d+$/iu.test(t)) {
    return t;
  }

  const channelNum = t.match(/^channel:(\d+)$/iu);
  if (channelNum) {
    return `group_${channelNum[1]}`;
  }

  if (/^\d+$/u.test(t)) {
    return `user_${t}`;
  }

  return t;
}

export function validatePufferfishAccountReady(
  account: PufferfishAccount | ResolvedPufferfishAccount,
): string | null {
  const apiUrl = account.apiUrl.trim();
  const token = account.token.trim();
  if (!apiUrl) {
    return "QQvu not configured: missing channels.pufferfish.accounts.*.apiUrl";
  }
  if (!token) {
    return "QQvu not configured: bot has not completed connect auth (missing runtime token)";
  }
  return null;
}
