import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { captureEnv, deleteTestEnvValue, setTestEnvValue } from "../../test-utils/env.js";
import { buildWorkspaceSkillCommandSpecs } from "../discovery/command-specs.js";
import { buildWorkspaceSkillStatus } from "../discovery/status.js";
import { writeSkill } from "../test-support/e2e-test-helpers.js";
import { loadWorkspaceSkills, prepareWorkspaceSkills } from "./workspace-skill-loader.js";
import { buildSkillSnapshot } from "./workspace-skill-prompt.js";

const buildWorkspaceSkillsPrompt = async (
  workspaceDir: string,
  opts?: Parameters<typeof buildSkillSnapshot>[1],
): Promise<string> => (await buildSkillSnapshot(workspaceDir, opts)).prompt;

describe("buildWorkspaceSkillsPrompt", () => {
  it.each([{ allowBundled: ["missing-skill"] }, { allowBundled: [] }])(
    "applies bundled allowlist $allowBundled without affecting explicitly approved workspace skills",
    async ({ allowBundled }) => {
      const env = captureEnv(["HOME", "USERPROFILE", "OPENCLAW_HOME", "OPENCLAW_STATE_DIR"]);
      const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-"));
      try {
        setTestEnvValue("HOME", workspaceDir);
        setTestEnvValue("USERPROFILE", workspaceDir);
        deleteTestEnvValue("OPENCLAW_HOME");
        deleteTestEnvValue("OPENCLAW_STATE_DIR");
        const bundledDir = path.join(workspaceDir, ".bundled");
        const bundledSkillDir = path.join(bundledDir, "peekaboo");
        const workspaceSkillDir = path.join(workspaceDir, "skills", "demo-skill");

        await writeSkill({
          dir: bundledSkillDir,
          name: "peekaboo",
          description: "Capture UI",
          body: "# Peekaboo\n",
        });
        await writeSkill({
          dir: workspaceSkillDir,
          name: "demo-skill",
          description: "Workspace version",
          body: "# Workspace\n",
        });

        const options = {
          bundledSkillsDir: bundledDir,
          managedSkillsDir: path.join(workspaceDir, ".managed"),
          config: { skills: { allowBundled, entries: { "demo-skill": { enabled: true } } } },
        };
        const prompt = await buildWorkspaceSkillsPrompt(workspaceDir, options);
        expect(
          buildWorkspaceSkillCommandSpecs(workspaceDir, options).map((spec) => spec.skillName),
        ).toEqual(["demo-skill"]);

        const denied = { ...options, config: { skills: { allowBundled } } };
        const entries = loadWorkspaceSkills(workspaceDir, denied);
        const status = buildWorkspaceSkillStatus(workspaceDir, { ...denied, entries });
        expect(status.skills.find((item) => item.name === "demo-skill")).toMatchObject({
          disabled: true,
          modelVisible: false,
          eligible: false,
        });
        expect(
          await buildWorkspaceSkillsPrompt(workspaceDir, {
            ...denied,
            skillOverrides: { "demo-skill": true },
          }),
        ).toBe("");
        expect(buildWorkspaceSkillCommandSpecs(workspaceDir, denied)).toEqual([]);
        expect(
          (await prepareWorkspaceSkills(workspaceDir, denied)).some(
            (entry) => entry.skill.name === "demo-skill",
          ),
        ).toBe(false);

        expect(prompt).toContain("Workspace version");
        expect(prompt).not.toContain("peekaboo");
      } finally {
        env.restore();
        await fs.rm(workspaceDir, { recursive: true, force: true });
      }
    },
  );
});
