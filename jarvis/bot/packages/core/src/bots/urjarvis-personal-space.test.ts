// The default "Personal" space shown in the user's language.
import { describe, expect, it } from "vitest";
import { displayIdentityResult, PERSONAL_SPACE_NAME } from "./identity-display.js";

const labels = {
  bot: "Bot",
  group: "Group",
  space: "Space",
  chats: "Chats",
  routine: "Routine",
  member: "Member",
  subagent: "subagent",
  owner: "Owner",
};
const zh = { ...labels, personalSpace: "个人" };

function space(name: string, isDefault: boolean) {
  return {
    id: `space-${name}-${isDefault}`,
    name,
    isDefault,
    bots: [],
    groups: [],
    botSections: [],
  };
}

describe("URJARVIS: the default Personal space", () => {
  it("matches the name signup stores", () => {
    expect(PERSONAL_SPACE_NAME).toBe("Personal");
  });

  it("shows the default space in the user's language, and only that space", () => {
    const spaces = [space("Personal", true), space("Personal", false), space("Work", true)];
    const result = displayIdentityResult(["spaces", "list"], { current: spaces[0], spaces }, zh);
    expect(result).toMatchObject({
      current: { name: "个人" },
      spaces: [{ name: "个人" }, { name: "Personal" }, { name: "Work" }],
    });
    expect(spaces[0]?.name).toBe("Personal");
  });

  it("covers the bootstrap and renames", () => {
    expect(
      displayIdentityResult(["bootstrap"], { spaces: [space("Personal", true)] }, zh),
    ).toMatchObject({ spaces: [{ name: "个人" }] });
    expect(displayIdentityResult(["spaces", "rename"], space("Personal", true), zh)).toMatchObject({
      name: "个人",
    });
  });

  it("keeps Rakazo's behaviour without the label", () => {
    const spaces = [space("Personal", true)];
    expect(displayIdentityResult(["spaces", "list"], { spaces }, labels)).toMatchObject({
      spaces: [{ name: "Personal" }],
    });
  });
});
