import type { CreditInfo, ProviderId } from "../shared/types";

export const billingPages: Partial<Record<ProviderId, string>> = {
  "gemini-live": "https://aistudio.google.com/usage",
  "openai-realtime": "https://platform.openai.com/settings/organization/billing/overview",
  "openrouter-live": "https://openrouter.ai/settings/credits",
};

function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Ask only after an explicit refresh. Never request a management key. */
export async function openRouterCredit(apiKey: string, request = fetch): Promise<CreditInfo> {
  if (!apiKey) return { message: "Save an OpenRouter key to check credit." };
  const signal = AbortSignal.timeout(6500);
  const read = async (endpoint: "credits" | "key") => {
    const result = await request("https://openrouter.ai/api/v1/" + endpoint, {
      headers: { Authorization: "Bearer " + apiKey },
      redirect: "error",
      signal,
    });
    if (!result.ok) return null;
    const body = await result.json() as { data?: Record<string, unknown> };
    return body?.data;
  };
  try {
    const account = await read("credits");
    if (amount(account?.total_credits) && amount(account?.total_usage)) {
      return { scope: "account", spent: account.total_usage, remaining: account.total_credits - account.total_usage };
    }
    const key = await read("key");
    if (amount(key?.limit_remaining) && amount(key?.usage)) {
      return { scope: "key", spent: key.usage, remaining: key.limit_remaining };
    }
  } catch {
    // Network error details may contain authorization headers.
  }
  return { message: "Balance unavailable. Check OpenRouter billing." };
}
