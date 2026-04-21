import { DEFAULT_ACCOUNT_ID } from "openclaw/plugin-sdk/account-id";
import type { ChannelSetupWizardAdapter } from "openclaw/plugin-sdk/setup";
import { resolvePufferfishAccountFromConfig } from "./accounts.js";
import { patchPufferfishAccount } from "./setup-core.js";

const channel = "pufferfish" as const;

function parseSkills(value: string): string[] {
  // skills 在配置里落成 string[]，这里把逗号输入标准化。
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export const pufferfishSetupWizard: ChannelSetupWizardAdapter = {
  channel,
  getStatus: async ({ cfg, accountOverrides }) => {
    // 向导“已配置”定义：至少具备可连通的 apiUrl + privateKey。
    const accountId = accountOverrides[channel] ?? DEFAULT_ACCOUNT_ID;
    const account = resolvePufferfishAccountFromConfig(cfg, accountId);
    const configured = Boolean(
      account.apiUrl.trim() && typeof account.privateKey === "string" && account.privateKey.trim(),
    );
    return {
      channel,
      configured,
      statusLines: [`QQvu: ${configured ? "configured" : "needs apiUrl + privateKey"}`],
      selectionHint: configured ? "configured" : "needs auth",
      quickstartScore: configured ? 1 : 0,
    };
  },
  configure: async ({ cfg, prompter, accountOverrides }) => {
    // 第五步收敛：向导只写 accounts.<id>，不再引导写 bots/profile 旧结构。
    const accountId =
      (accountOverrides[channel] ?? DEFAULT_ACCOUNT_ID).trim() || DEFAULT_ACCOUNT_ID;
    const existing = resolvePufferfishAccountFromConfig(cfg, accountId);

    const apiUrl = await prompter.text({
      message: "QQvu API URL",
      initialValue: existing.apiUrl,
      placeholder: "https://api.qqvu.example",
    });
    const privateKey = await prompter.text({
      message: "Bot private key (Ed25519 PEM)",
      initialValue: typeof existing.privateKey === "string" ? existing.privateKey : "",
    });
    const botUid = await prompter.text({
      message: "Bot UID (optional; defaults to accountId)",
      initialValue: existing.botUid ?? "",
      placeholder: accountId,
    });
    const systemPrompt = await prompter.text({
      message: "System prompt (optional)",
      initialValue: existing.systemPrompt ?? "",
    });
    const skillsRaw = await prompter.text({
      message: "Skills (comma-separated, optional)",
      initialValue: Array.isArray(existing.skills) ? existing.skills.join(", ") : "",
      placeholder: "pufferfish_get_user_info,pufferfish_get_group_info",
    });

    let next = cfg;
    // 仅更新用户本次填写的字段，未填写字段沿用旧值。
    next = patchPufferfishAccount({
      cfg: next,
      accountId,
      patch: {
        enabled: true,
        ...(apiUrl?.trim() ? { apiUrl: apiUrl.trim() } : {}),
        ...(privateKey?.trim() ? { privateKey: privateKey.trim() } : {}),
        ...(botUid?.trim() ? { botUid: botUid.trim() } : {}),
        ...(systemPrompt?.trim() ? { systemPrompt } : {}),
        ...(skillsRaw?.trim() ? { skills: parseSkills(skillsRaw) } : {}),
      },
    });

    // 兼容迁移：用户一旦经过新版向导配置，即清理 legacy 字段，避免后续双写漂移。
    const section = (next.channels?.pufferfish ?? {}) as Record<string, unknown>;
    if ("bots" in section || "botProfilesByBotUid" in section) {
      // 清理 legacy 字段后，后续就只维护 accounts 单一模型。
      const { bots: _bots, botProfilesByBotUid: _profiles, ...rest } = section;
      next = {
        ...next,
        channels: {
          ...next.channels,
          pufferfish: rest,
        },
      };
    }

    return { cfg: next, accountId };
  },
};
