import { expect, it } from "vite-plus/test";
import { browserEditorUrl } from "./browserEditor";

const config = {
  baseUrl: "https://hydra.example/user/me/openvscode/?folder=/workspace",
  hostname: "hydra",
  configuredHostname: "hydra",
  path: "/workspace/paper #1/response.tex",
  isFile: true,
};

it("opens files using OpenVSCode's workspace and openFile payload, preserving special characters", () => {
  const url = new URL(browserEditorUrl(config)!);
  expect(url.searchParams.get("folder")).toBe("/workspace");
  const [[command, resource]] = JSON.parse(url.searchParams.get("payload")!);
  expect(command).toBe("openFile");
  const uri = new URL(resource);
  expect(uri.protocol).toBe("vscode-remote:");
  expect(uri.host).toBe("hydra.example");
  expect(decodeURIComponent(uri.pathname)).toBe(config.path);
  expect(uri.hash).toBe("");
  const folder = new URL(browserEditorUrl({ ...config, isFile: false })!);
  expect(folder.searchParams.get("folder")).toBe(config.path);
  expect(folder.searchParams.has("payload")).toBe(false);
});

it("does not offer the configured editor for another environment or an unsafe URL", () => {
  expect(browserEditorUrl({ ...config, hostname: "other" })).toBeNull();
  expect(browserEditorUrl({ ...config, hostname: undefined })).toBeNull();
  expect(browserEditorUrl({ ...config, baseUrl: "javascript:alert(1)" })).toBeNull();
  expect(browserEditorUrl({ ...config, path: "relative.tex" })).toBeNull();
});
