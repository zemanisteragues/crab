import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/config.js";
import { applyOnboardingHookDefaults } from "./onboard-hooks.js";

describe("onboard-hooks", () => {
  describe("applyOnboardingHookDefaults", () => {
    it("keeps session-memory off by default", () => {
      const result = applyOnboardingHookDefaults({});

      expect(result.hooks?.internal?.enabled).toBeUndefined();
      expect(result.hooks?.internal?.entries).toEqual({
        "session-memory": { enabled: false },
      });
    });

    it("preserves explicit internal hook disablement", () => {
      const cfg: OpenClawConfig = {
        hooks: {
          internal: {
            enabled: false,
          },
        },
      };

      expect(applyOnboardingHookDefaults(cfg)).toBe(cfg);
    });

    it.each([true, false])("preserves explicit session-memory enabled=%s", (enabled) => {
      const cfg: OpenClawConfig = {
        hooks: {
          internal: {
            entries: {
              "session-memory": { enabled },
            },
          },
        },
      };

      expect(applyOnboardingHookDefaults(cfg)).toBe(cfg);
    });

    it("preserves existing per-hook settings without opting into session-memory", () => {
      const result = applyOnboardingHookDefaults({
        hooks: {
          internal: {
            entries: {
              "session-memory": {
                messages: 25,
              },
            },
          },
        },
      });

      expect(result.hooks?.internal?.entries?.["session-memory"]).toEqual({
        enabled: false,
        messages: 25,
      });
    });
  });
});
