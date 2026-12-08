// Tests for the URJARVIS brand.
import type { Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { webManifest } from "./pwa-plugin.js";
import {
  brandEnabled,
  brandIndexHtml,
  brandManifest,
  brandText,
  catalogLocale,
  productNameFor,
  urjarvisBrand,
} from "./urjarvis-brand.js";

describe("URJARVIS brand", () => {
  it("names the product 贾维斯 in Chinese and URJARVIS elsewhere", () => {
    expect(productNameFor("zh-CN")).toBe("贾维斯");
    expect(productNameFor("zh-TW")).toBe("贾维斯");
    expect(productNameFor("en")).toBe("URJARVIS");
    expect(productNameFor("ja")).toBe("URJARVIS");
  });

  it("renames messages and drops the spaces around a Han name", () => {
    expect(brandText("登录 Rakazo", "zh-CN")).toBe("登录贾维斯");
    expect(brandText("使用 Rakazo 额度", "zh-CN")).toBe("使用贾维斯额度");
    expect(brandText("Rakazo，你好", "zh-CN")).toBe("贾维斯，你好");
    expect(brandText("Open Rakazo on {0}", "zh-CN")).toBe("Open 贾维斯 on {0}");
    expect(brandText("Sign in to Rakazo", "en")).toBe("Sign in to URJARVIS");
    expect(brandText("Rakazoにログイン", "ja")).toBe("URJARVISにログイン");
    expect(brandText("rakazo-shared", "zh-CN")).toBe("rakazo-shared");
  });

  it("rewrites compiled catalog modules, keeping the code valid", () => {
    const messages = {
      a1: "登录 Rakazo",
      b2: ["使用 Rakazo ", ["0"], " 额度"],
      c3: "Workspace",
    };
    const code = `export const messages=JSON.parse(${JSON.stringify(JSON.stringify(messages))});`;
    const plugin = urjarvisBrand(true);
    const transform = plugin.transform as (code: string, id: string) => { code: string } | null;
    const result = transform(code, "/app/packages/i18n/locales/zh-CN/messages.po");
    const literal = /^export const messages=JSON\.parse\((.*)\);$/su.exec(result!.code)![1]!;
    const parsed = JSON.parse(JSON.parse(literal) as string) as typeof messages;
    expect(parsed).toEqual({
      a1: "登录贾维斯",
      b2: ["使用贾维斯 ", ["0"], " 额度"],
      c3: "Workspace",
    });
    expect(transform(code, "/app/packages/i18n/locales/en/messages.po?lingui")!.code).toContain(
      "URJARVIS",
    );
    expect(transform(code, "/app/apps/web/src/main.tsx")).toBeNull();
    const off = urjarvisBrand(false).transform as typeof transform;
    expect(off(code, "/app/packages/i18n/locales/zh-CN/messages.po")).toBeNull();
  });

  it("finds catalog locales by path", () => {
    expect(catalogLocale("/app/packages/i18n/locales/zh-CN/messages.po")).toBe("zh-CN");
    expect(catalogLocale("C:\\app\\packages\\i18n\\locales\\pt-BR\\messages.po?lingui")).toBe(
      "pt-BR",
    );
    expect(catalogLocale("/app/packages/i18n/locales/messages.pot")).toBeUndefined();
  });

  it("names the page and the installed app", () => {
    expect(brandIndexHtml("<title>Rakazo</title>")).toBe("<title>贾维斯</title>");
    const manifest = JSON.parse(brandManifest(JSON.stringify(webManifest())));
    expect(manifest.name).toBe("贾维斯 URJARVIS");
    expect(manifest.short_name).toBe("贾维斯");
    expect(manifest.icons).toEqual(webManifest().icons);

    const bundle = {
      "site.webmanifest": {
        type: "asset",
        fileName: "site.webmanifest",
        source: JSON.stringify(webManifest()),
      },
    } as unknown as Rolldown.OutputBundle;
    const generateBundle = urjarvisBrand(true).generateBundle as (
      options: unknown,
      bundle: Rolldown.OutputBundle,
    ) => void;
    generateBundle({}, bundle);
    const asset = bundle["site.webmanifest"] as Rolldown.OutputAsset;
    expect(JSON.parse(String(asset.source)).short_name).toBe("贾维斯");
  });

  it("stays off under Vitest and when turned off", () => {
    expect(brandEnabled({})).toBe(true);
    expect(brandEnabled({ VITEST: "true" })).toBe(false);
    expect(brandEnabled({ URJARVIS_BRAND: "off" })).toBe(false);
  });
});
