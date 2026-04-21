import { buildChannelConfigSchema } from "openclaw/plugin-sdk/channel-config-schema";
import { buildSecretInputSchema } from "openclaw/plugin-sdk/secret-input";
import { z } from "openclaw/plugin-sdk/zod";

const AccountSchema = z
  .object({
    enabled: z.boolean().optional(),
    apiUrl: z.string(),
    botUid: z.string().optional(),
    privateKey: buildSecretInputSchema().optional(),
    systemPrompt: z.string().optional(),
    skills: z.array(z.string()).optional(),
  })
  .strict();

export const PufferfishConfigSchema = z
  .object({
    // Host runtime may write channel-level enable flags for generic flows.
    enabled: z.boolean().optional(),
    accounts: z.record(z.string(), AccountSchema).optional(),
    /** @deprecated Use `accounts` entries instead. */
    bots: z.record(z.string(), AccountSchema).optional(),
    defaultAccount: z.string().optional(),
  })
  .strict();

export const PufferfishChannelConfigSchema = buildChannelConfigSchema(PufferfishConfigSchema);

export type PufferfishConfigSchemaType = z.infer<typeof PufferfishConfigSchema>;
