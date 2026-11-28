export function browserEditorUrl(input: {
  baseUrl: string | undefined;
  hostname: string | undefined;
  configuredHostname: string | undefined;
  path: string | null;
  isFile: boolean;
}): string | null {
  if (
    !input.baseUrl ||
    !input.path ||
    !input.hostname ||
    input.hostname !== input.configuredHostname
  )
    return null;
  if (!input.path.startsWith("/")) return null;
  try {
    const url = new URL(input.baseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (input.isFile) {
      if (!url.searchParams.has("folder")) {
        url.searchParams.set("folder", input.path.slice(0, input.path.lastIndexOf("/")) || "/");
      }
      const file = new URL(`vscode-remote://${url.host}/`);
      file.pathname = input.path;
      url.searchParams.set("payload", JSON.stringify([["openFile", file.href]]));
    } else {
      url.searchParams.set("folder", input.path);
      url.searchParams.delete("payload");
    }
    return url.href;
  } catch {
    return null;
  }
}
