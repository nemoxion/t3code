import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { notifyWorkspaceFileSaved, useWorkspaceFileSaved } from "./workspaceFileSaved";

it("refreshes only trees containing the saved file in the same environment", async () => {
  const environment = EnvironmentId.make("hydra");
  const refresh = vi.fn();
  function Tree(props: { cwd: string }) {
    useWorkspaceFileSaved(environment, props.cwd, refresh);
    return null;
  }
  await using screen = await render(<Tree cwd="/work/paper/" />);
  const save = async (path: string, env = environment) => {
    await act(async () => {
      notifyWorkspaceFileSaved(env, path);
    });
  };
  await save("/work/paper/main_2026-11-16.pdf", EnvironmentId.make("other"));
  await save("/work/paper-other/main.pdf");
  expect(refresh).not.toHaveBeenCalled();
  await save("/work/paper/response/main_2026-11-16.pdf");
  expect(refresh).toHaveBeenCalledTimes(1);
  await screen.rerender(<Tree cwd="/work/new" />);
  await save("/work/paper/main.pdf");
  expect(refresh).toHaveBeenCalledTimes(1);
  await save("/work/new/main.pdf");
  expect(refresh).toHaveBeenCalledTimes(2);
});
