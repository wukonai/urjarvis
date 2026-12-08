// The URJARVIS mark on the sign-in pages.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { URJARVIS_MARK_SRC, UrjarvisMark } from "./UrjarvisMark";

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../public");

describe("UrjarvisMark", () => {
  it("is a decorative image of the requested size", () => {
    const html = renderToStaticMarkup(<UrjarvisMark size={74} />);
    expect(html).toContain(`src="${URJARVIS_MARK_SRC}"`);
    expect(html).toContain('width="74"');
    expect(html).toContain('height="74"');
    expect(html).toContain('alt=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("data-urjarvis-mark");
  });

  it("points at a 256 px PNG in public/, from jarvis/brand/build-bot-icons.py", () => {
    const png = readFileSync(path.join(publicDir, URJARVIS_MARK_SRC.slice(1)));
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(256);
    expect(png.readUInt32BE(20)).toBe(256);
  });
});
