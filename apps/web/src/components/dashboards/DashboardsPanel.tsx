import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import { LayoutDashboard, Play, Plus, RotateCw, Settings2, Square, Trash2 } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentScope } from "~/state/session";

interface Dashboard {
  readonly id: string;
  readonly name: string;
  /** The local port, or a Unix socket path. */
  readonly target: string;
  readonly url: string;
  readonly command: string | null;
  readonly cwd: string | null;
  /** systemd state of the start command, such as `active`; null without a command. */
  readonly state: string | null;
}

interface DraftRow {
  readonly key: number;
  /** Set for rows loaded from the server, so their start command can be controlled. */
  readonly id: string | null;
  readonly name: string;
  readonly target: string;
  readonly command: string;
  readonly cwd: string;
}

type DashboardsState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly dashboards: readonly Dashboard[] };

async function requestDashboards(
  init: RequestInit,
  path = "/api/dashboards",
): Promise<readonly Dashboard[]> {
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl(path), {
    credentials: "include",
    ...init,
  });
  if (!response.ok)
    throw new Error((await response.text()) || `The server answered ${response.status}.`);
  const body = (await response.json()) as { dashboards: Dashboard[] };
  return body.dashboards;
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const isRunning = (state: string | null) =>
  state === "active" || state === "activating" || state === "reloading";

function DashboardControls(props: {
  dashboard: Dashboard;
  busy: boolean;
  onAction: (action: "start" | "stop" | "restart") => void;
}) {
  const running = isRunning(props.dashboard.state);
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className={
          running ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-muted-foreground/40"
        }
      />
      <span>{props.dashboard.state ?? "unknown"}</span>
      {running ? (
        <>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.busy}
            onClick={() => props.onAction("restart")}
          >
            <RotateCw />
            Restart
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.busy}
            onClick={() => props.onAction("stop")}
          >
            <Square />
            Stop
          </Button>
        </>
      ) : (
        <Button
          size="xs"
          variant="ghost"
          disabled={props.busy}
          onClick={() => props.onAction("start")}
        >
          <Play />
          Start
        </Button>
      )}
    </div>
  );
}

function DashboardsEditor(props: {
  dashboards: readonly Dashboard[];
  onSaved: (dashboards: readonly Dashboard[]) => void;
  onChanged: (dashboards: readonly Dashboard[]) => void;
  onCancel: () => void;
}) {
  const [rows, setRows] = useState<readonly DraftRow[]>(() =>
    props.dashboards.map((dashboard, key) => ({
      key,
      id: dashboard.id,
      name: dashboard.name,
      target: dashboard.target,
      command: dashboard.command ?? "",
      cwd: dashboard.cwd ?? "",
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = (key: number, change: Partial<DraftRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const run = (
    request: Promise<readonly Dashboard[]>,
    done: (list: readonly Dashboard[]) => void,
  ) => {
    setBusy(true);
    setError(null);
    request
      .then(done, (cause: unknown) => setError(messageOf(cause)))
      .finally(() => setBusy(false));
  };
  const save = () =>
    run(
      requestDashboards({
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dashboards: rows.map((row) => ({
            name: row.name,
            target: row.target,
            command: row.command,
            cwd: row.cwd,
          })),
        }),
      }),
      props.onSaved,
    );
  const control = (id: string, action: "start" | "stop" | "restart") =>
    run(
      requestDashboards(
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, action }),
        },
        "/api/dashboards/control",
      ),
      props.onChanged,
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-sm">
      <p className="text-muted-foreground">
        List local dashboards on this server by name and port, or by Unix socket path. Each gets its
        own address on the proxy, protected by your client certificate. An optional start command
        runs as a user service, so it keeps running when T3 restarts.
      </p>
      {rows.map((row) => {
        const saved = props.dashboards.find((dashboard) => dashboard.id === row.id);
        return (
          <div key={row.key} className="flex flex-col gap-2 rounded-md border p-2">
            <div className="flex items-center gap-2">
              <Input
                aria-label="Dashboard name"
                placeholder="Name"
                value={row.name}
                onChange={(event) => update(row.key, { name: event.target.value })}
              />
              <div className="w-64 shrink-0">
                <Input
                  aria-label="Local port or socket path"
                  placeholder="Port or socket path"
                  font="mono"
                  value={row.target}
                  onChange={(event) => update(row.key, { target: event.target.value })}
                />
              </div>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${row.name || "dashboard"}`}
                onClick={() =>
                  setRows((current) => current.filter((other) => other.key !== row.key))
                }
              >
                <Trash2 />
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Start command"
                placeholder="Start command (optional)"
                font="mono"
                value={row.command}
                onChange={(event) => update(row.key, { command: event.target.value })}
              />
              <div className="w-64 shrink-0">
                <Input
                  aria-label="Working directory"
                  placeholder="Working directory"
                  font="mono"
                  value={row.cwd}
                  onChange={(event) => update(row.key, { cwd: event.target.value })}
                />
              </div>
            </div>
            {saved?.command ? (
              <DashboardControls
                dashboard={saved}
                busy={busy}
                onAction={(action) => control(saved.id, action)}
              />
            ) : null}
          </div>
        );
      })}
      <div>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            setRows((current) => [
              ...current,
              {
                key: Math.max(-1, ...current.map((row) => row.key)) + 1,
                id: null,
                name: "",
                target: "",
                command: "",
                cwd: "",
              },
            ])
          }
        >
          <Plus />
          Add dashboard
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={save}>
          {busy ? "Working…" : "Save"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={props.onCancel}>
          Close
        </Button>
      </div>
    </div>
  );
}

/**
 * Messages between a dashboard frame and this panel. The dashboard sends `hello`; the panel
 * answers with `host`, listing what it can do, and then accepts `open-file` with an absolute
 * path (and optional 1-based line) to show in the thread's file viewer, such as the PDF viewer.
 */
const DASHBOARD_HELLO = "t3:dashboard-hello";
const DASHBOARD_HOST = "t3:dashboard-host";
const DASHBOARD_OPEN_FILE = "t3:open-file";

function useDashboardHostMessages(
  frame: RefObject<HTMLIFrameElement | null>,
  dashboardUrl: string | undefined,
  threadRef: ScopedThreadRef | undefined,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window message listener for the dashboard frame, held while it is shown.
  useEffect(() => {
    if (!dashboardUrl || !threadRef) return;
    const origin = new URL(dashboardUrl, window.location.href).origin;
    const onMessage = (event: MessageEvent) => {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || event.origin !== origin) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as { type?: unknown; path?: unknown; line?: unknown };
      if (message.type === DASHBOARD_HELLO) {
        source.postMessage({ type: DASHBOARD_HOST, capabilities: ["open-file"] }, origin);
      } else if (
        message.type === DASHBOARD_OPEN_FILE &&
        typeof message.path === "string" &&
        isAbsolutePath(message.path)
      ) {
        const line =
          typeof message.line === "number" && Number.isInteger(message.line) && message.line > 0
            ? message.line
            : undefined;
        useRightPanelStore.getState().openFile(threadRef, message.path, line);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frame, dashboardUrl, threadRef]);
}

export function DashboardsPanel(props: {
  environmentId: EnvironmentId;
  /** The thread whose right panel opens files a dashboard asks to show. */
  threadRef?: ScopedThreadRef;
}) {
  const canConfigure = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const [state, setState] = useState<DashboardsState>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the list from the server once per mount.
  useEffect(() => {
    const controller = new AbortController();
    requestDashboards({ signal: controller.signal }).then(
      (dashboards) => setState({ status: "ready", dashboards }),
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: "error", message: messageOf(cause) });
      },
    );
    return () => controller.abort();
  }, []);

  const selectedUrl =
    state.status === "ready" && !editing
      ? (state.dashboards.find((dashboard) => dashboard.id === selectedId) ?? state.dashboards[0])
          ?.url
      : undefined;
  useDashboardHostMessages(frameRef, selectedUrl, props.threadRef);

  if (state.status !== "ready") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {state.status === "loading"
          ? "Loading dashboards…"
          : `Unable to list dashboards. ${state.message}`}
      </div>
    );
  }

  const selected =
    state.dashboards.find((dashboard) => dashboard.id === selectedId) ?? state.dashboards[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
        {editing
          ? null
          : state.dashboards.map((dashboard) => (
              <Button
                key={dashboard.id}
                size="xs"
                variant={dashboard.id === selected?.id ? "secondary" : "ghost"}
                onClick={() => setSelectedId(dashboard.id)}
              >
                <LayoutDashboard />
                {dashboard.name}
              </Button>
            ))}
        <div className="flex-1" />
        {selected && !editing ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Reload dashboard"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            <RotateCw />
          </Button>
        ) : null}
        {canConfigure ? (
          <Button
            size="icon-xs"
            variant={editing ? "secondary" : "ghost"}
            aria-label="Configure dashboards"
            aria-pressed={editing}
            onClick={() => setEditing((value) => !value)}
          >
            <Settings2 />
          </Button>
        ) : null}
      </div>
      {editing ? (
        <DashboardsEditor
          dashboards={state.dashboards}
          onCancel={() => setEditing(false)}
          onSaved={(dashboards) => {
            setState({ status: "ready", dashboards });
            setEditing(false);
          }}
          onChanged={(dashboards) => setState({ status: "ready", dashboards })}
        />
      ) : selected ? (
        <iframe
          ref={frameRef}
          key={`${selected.id}:${reloadKey}`}
          title={selected.name}
          src={selected.url}
          // oxlint-disable-next-line react/iframe-missing-sandbox -- always another origin than T3, so allow-same-origin cannot lift the sandbox.
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
          {canConfigure
            ? "No dashboards yet. Use the settings button to add one."
            : "No dashboards are configured on this server."}
        </div>
      )}
    </div>
  );
}
