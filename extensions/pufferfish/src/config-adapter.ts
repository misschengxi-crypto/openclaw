import { describeAccountSnapshot } from "openclaw/plugin-sdk/account-helpers";
import { createScopedChannelConfigAdapter } from "openclaw/plugin-sdk/channel-config-helpers";
import { hasConfiguredSecretInput } from "openclaw/plugin-sdk/secret-input-runtime";
import {
  defaultPufferfishAccountId,
  listMergedPufferfishAccountIds,
  resolvePufferfishAccountFromConfig,
} from "./accounts.js";
import type { ResolvedPufferfishAccount } from "./types.js";

export function isPufferfishAccountConfigured(account: ResolvedPufferfishAccount): boolean {
  const apiUrl = account.apiUrl.trim();
  const pkConfigured = hasConfiguredSecretInput(account.privateKey);
  const token = account.token.trim();
  return Boolean(apiUrl && (pkConfigured || token));
}

export const pufferfishConfigAdapterBase = createScopedChannelConfigAdapter<
  ResolvedPufferfishAccount,
  ResolvedPufferfishAccount
>({
  sectionKey: "pufferfish",
  listAccountIds: listMergedPufferfishAccountIds,
  resolveAccount: (cfg, accountId) =>
    resolvePufferfishAccountFromConfig(cfg, accountId ?? undefined),
  defaultAccountId: defaultPufferfishAccountId,
  clearBaseFields: ["apiUrl", "privateKey", "botUid", "systemPrompt", "skills"],
  resolveAllowFrom: () => null,
  formatAllowFrom: () => [],
});

export const pufferfishConfigAdapter = {
  ...pufferfishConfigAdapterBase,
  isConfigured: (account: ResolvedPufferfishAccount) => isPufferfishAccountConfigured(account),
  describeAccount: (account: ResolvedPufferfishAccount) =>
    describeAccountSnapshot({
      account,
      configured: isPufferfishAccountConfigured(account),
      extra: {
        botUid: account.botUid ?? null,
        botUserId: account.botUserId,
      },
    }),
};
