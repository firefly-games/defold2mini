import { z } from "zod";

const flags = ["share", "timeline", "recommend", "customer_service", "analytics", "preload",
  "screenshot", "updates", "ranking", "desktop", "recorder", "profile_button"];
const strings = ["title", "image_url", "club_openlink", "customer_corp_id", "customer_url",
  "subscription_id", "rewarded_unit", "interstitial_unit", "banner_unit", "custom_unit",
  "cloud_env", "cloud_function"];

// Public client settings only. Keep the entire query within one bridge result.
export const wechatFeatures = z.strictObject({
  ...Object.fromEntries(flags.map((key) => [key, z.boolean().optional()])),
  ...Object.fromEntries(strings.map((key) => [key, z.string().trim().max(1024).optional()])),
  interval: z.number().int().min(60).optional(),
  rank_key: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  rank_title: z.string().trim().min(1).max(14).optional(),
}).refine((f) => !!f.cloud_env === !!f.cloud_function, "Set both cloud_env and cloud_function")
  .refine((f) => Buffer.byteLength(JSON.stringify(f)) <= 3500, "WeChat feature settings exceed 3500 bytes");
