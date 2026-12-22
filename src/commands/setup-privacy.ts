import type { OpenClawConfig } from "../config/types.openclaw.js";

export function applyLocalPrivacyDefaults(cfg: OpenClawConfig): OpenClawConfig {
  return {
    ...cfg,
    browser: { enabled: false, ...cfg.browser },
    cron: { enabled: false, ...cfg.cron },
    discovery: {
      ...cfg.discovery,
      mdns: { mode: "off", ...cfg.discovery?.mdns },
    },
    update: { checkOnStart: false, ...cfg.update },
  };
}
