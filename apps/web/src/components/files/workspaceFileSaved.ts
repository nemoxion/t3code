import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";

const FILE_SAVED = "t3code:workspace-file-saved";
interface SavedFile {
  environmentId: EnvironmentId;
  path: string;
}

export function notifyWorkspaceFileSaved(environmentId: EnvironmentId, path: string) {
  window.dispatchEvent(new CustomEvent<SavedFile>(FILE_SAVED, { detail: { environmentId, path } }));
}

export function useWorkspaceFileSaved(
  environmentId: EnvironmentId,
  cwd: string,
  refresh: () => void,
) {
  const onSaved = useEffectEvent((event: CustomEvent<SavedFile>) => {
    if (event.detail.environmentId !== environmentId) return;
    const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
    const path = event.detail.path.replaceAll("\\", "/");
    if (path.startsWith(`${root}/`)) refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe file trees to successful host saves without reloading the open document.
  useEffect(() => {
    const listener = (event: Event) => onSaved(event as CustomEvent<SavedFile>);
    window.addEventListener(FILE_SAVED, listener);
    return () => window.removeEventListener(FILE_SAVED, listener);
  }, []);
}
