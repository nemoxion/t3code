import * as NodeOS from "node:os";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "./processRunner.ts";

/**
 * Local HTML dashboards that a reverse proxy publishes on their own origin, so T3 can frame
 * the real page. The proxy, not T3, forwards the traffic: T3 lists and edits the proxy's list.
 */
const DashboardEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  localPort: Schema.optional(Schema.Number),
  socket: Schema.optional(Schema.String),
  publicPort: Schema.Number,
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
});
type DashboardEntry = typeof DashboardEntry.Type;

const DashboardsConfig = Schema.Struct({
  publicHost: Schema.String,
  dashboards: Schema.Array(DashboardEntry),
});
type DashboardsConfig = typeof DashboardsConfig.Type;

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(DashboardsConfig));

/** `target` is the local port, or the absolute path of a Unix socket. */
export const DashboardDraft = Schema.Struct({
  name: Schema.String,
  target: Schema.String,
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
});
export type DashboardDraft = typeof DashboardDraft.Type;

export class DashboardsError extends Schema.TaggedError<DashboardsError>()("DashboardsError", {
  message: Schema.String,
}) {}

export interface Dashboard {
  readonly id: string;
  readonly name: string;
  readonly target: string;
  readonly url: string;
  readonly command: string | null;
  readonly cwd: string | null;
  /** The start command's systemd state, such as `active` or `failed`; null without a command. */
  readonly state: string | null;
}

export const DashboardAction = Schema.Literals(["start", "stop", "restart"]);
export type DashboardAction = typeof DashboardAction.Type;

const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
// Names and socket paths end up in the proxy config, so they must stay plain text.
const NAME_PATTERN = /^[^\u0000-\u001f\u007f{}]{1,60}$/;
const SOCKET_PATTERN = /^\/[A-Za-z0-9._/-]{1,100}$/;
const FIRST_PUBLIC_PORT = 7001;
const RESERVED_PORTS = new Set([3773, 8443]);
const MAX_DASHBOARDS = 20;
const isPort = (port: number) => Number.isSafeInteger(port) && port >= 1024 && port <= 65535;
const isSocket = (path: string) => SOCKET_PATTERN.test(path) && !path.split("/").includes("..");
// The apply script writes these into a systemd unit and a shell script.
const CWD_PATTERN = /^\/[A-Za-z0-9._/@+-]{0,200}$/;
const COMMAND_PATTERN = /^[^\u0000-\u001f\u007f]{1,2000}$/;
const isCwd = (path: string) => CWD_PATTERN.test(path) && !path.split("/").includes("..");
const serviceUnit = (id: string) => `t3-dashboard-${id}.service`;

const targetOf = (entry: DashboardEntry) =>
  entry.socket !== undefined
    ? entry.localPort === undefined && isSocket(entry.socket)
      ? entry.socket
      : null
    : entry.localPort !== undefined && isPort(entry.localPort)
      ? String(entry.localPort)
      : null;

export function dashboardsFromConfig(config: DashboardsConfig): Dashboard[] {
  // An IP keeps the dashboards on another site than T3's hostname, so T3's cookie never reaches them.
  if (!IPV4_PATTERN.test(config.publicHost)) return [];
  return config.dashboards.flatMap((entry) => {
    const target = targetOf(entry);
    return target !== null && ID_PATTERN.test(entry.id) && isPort(entry.publicPort)
      ? [
          {
            id: entry.id,
            name: entry.name?.trim() || entry.id,
            target,
            url: `https://${config.publicHost}:${entry.publicPort}/`,
            command: entry.command ?? null,
            cwd: entry.command === undefined ? null : (entry.cwd ?? null),
            state: null,
          },
        ]
      : [];
  });
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "dashboard";

/** A dashboard keeps its public port while its target stays, so its URL does not change. */
export function planDashboards(
  previous: readonly DashboardEntry[],
  drafts: readonly DashboardDraft[],
): DashboardEntry[] | string {
  if (drafts.length > MAX_DASHBOARDS) return `At most ${MAX_DASHBOARDS} dashboards are supported.`;
  const targets = new Set<string>();
  const names = new Set<string>();
  const localPorts = new Set<number>();
  for (const draft of drafts) {
    const name = draft.name.trim();
    const target = draft.target.trim();
    if (!NAME_PATTERN.test(name)) return "Each dashboard needs a name of 1 to 60 plain characters.";
    if (/^\d+$/.test(target)) {
      const port = Number(target);
      if (!isPort(port) || RESERVED_PORTS.has(port))
        return `${name}: the local port must be 1024–65535 and not T3's own port.`;
      localPorts.add(port);
    } else if (!isSocket(target)) {
      return `${name}: enter a port or an absolute socket path such as /run/user/1025/dashboards/app.sock.`;
    }
    const command = draft.command?.trim() ?? "";
    const cwd = draft.cwd?.trim() ?? "";
    if (command && !COMMAND_PATTERN.test(command))
      return `${name}: the start command must be one line of at most 2000 characters.`;
    if (cwd && !isCwd(cwd))
      return `${name}: the working directory must be an absolute path without spaces.`;
    if (targets.has(target)) return `${target} is listed twice.`;
    if (names.has(name.toLowerCase())) return `The name ${name} is used twice.`;
    targets.add(target);
    names.add(name.toLowerCase());
  }
  const kept = new Map(
    previous.flatMap((entry) => {
      const target = targetOf(entry);
      return target === null ? [] : [[target, entry.publicPort] as const];
    }),
  );
  const used = new Set(
    drafts.flatMap((draft) => {
      const port = kept.get(draft.target.trim());
      return port === undefined ? [] : [port];
    }),
  );
  const ids = new Set<string>();
  return drafts.map((draft) => {
    const target = draft.target.trim();
    let publicPort = kept.get(target);
    if (publicPort === undefined) {
      publicPort = FIRST_PUBLIC_PORT;
      while (used.has(publicPort) || RESERVED_PORTS.has(publicPort) || localPorts.has(publicPort))
        publicPort++;
      used.add(publicPort);
    }
    let id = slug(draft.name);
    for (let n = 2; ids.has(id); n++) id = `${slug(draft.name).slice(0, 36)}-${n}`;
    ids.add(id);
    const name = draft.name.trim();
    const command = draft.command?.trim();
    const cwd = draft.cwd?.trim();
    const start = command ? { command, ...(cwd ? { cwd } : {}) } : {};
    return /^\d+$/.test(target)
      ? { id, name, localPort: Number(target), publicPort, ...start }
      : { id, name, socket: target, publicPort, ...start };
  });
}

// Indented, because the file is also edited by hand.
const formatConfig = (config: DashboardsConfig) => `${JSON.stringify(config, null, 2)}\n`;

const configFile = Effect.fn("Dashboards.configFile")(function* () {
  const path = yield* Path.Path;
  const configured = yield* Config.String("T3CODE_DASHBOARDS_CONFIG").pipe(Config.option);
  return Option.getOrElse(configured, () =>
    path.join(NodeOS.homedir(), ".config", "t3-dashboards.json"),
  );
});

const readConfig = Effect.fn("Dashboards.readConfig")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.option);
  if (Option.isNone(text)) return Option.none<{ text: string; config: DashboardsConfig }>();
  const config = yield* decodeConfig(text.value).pipe(Effect.option);
  return Option.map(config, (value) => ({ text: text.value, config: value }));
});

const withStates = Effect.fn("Dashboards.withStates")(function* (dashboards: Dashboard[]) {
  const managed = dashboards.filter((dashboard) => dashboard.command !== null);
  if (managed.length === 0) return dashboards;
  const runner = yield* ProcessRunner.ProcessRunner;
  // `is-active` prints one state per unit and exits non-zero when any is not active.
  const result = yield* runner
    .run({
      command: "systemctl",
      args: ["--user", "is-active", ...managed.map((dashboard) => serviceUnit(dashboard.id))],
      timeout: "10 seconds",
      maxOutputBytes: 16 * 1024,
    })
    .pipe(Effect.option);
  const lines = Option.isSome(result) ? result.value.stdout.trim().split("\n") : [];
  const states = new Map(
    managed.map((dashboard, index) => [dashboard.id, lines[index] || "unknown"]),
  );
  return dashboards.map((dashboard) =>
    dashboard.command === null ? dashboard : { ...dashboard, state: states.get(dashboard.id)! },
  );
});

/** Reads `T3CODE_DASHBOARDS_CONFIG`, or `~/.config/t3-dashboards.json`; a missing or invalid file lists none. */
export const listDashboards = Effect.fn("Dashboards.list")(function* () {
  const current = yield* readConfig(yield* configFile());
  return yield* withStates(
    Option.isSome(current) ? dashboardsFromConfig(current.value.config) : [],
  );
});

/** Starts or stops a dashboard's start command through its systemd user service. */
export const controlDashboard = Effect.fn("Dashboards.control")(function* (
  id: string,
  action: DashboardAction,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const dashboard = (yield* listDashboards()).find((candidate) => candidate.id === id);
  if (!dashboard || dashboard.command === null)
    return yield* new DashboardsError({ message: "This dashboard has no start command." });
  const result = yield* runner
    .run({
      command: "systemctl",
      args: ["--user", action, serviceUnit(id)],
      timeout: "30 seconds",
      maxOutputBytes: 16 * 1024,
    })
    .pipe(Effect.option);
  if (Option.isNone(result) || result.value.code !== 0) {
    const detail = Option.isSome(result) ? result.value.stderr.trim().slice(-500) : "";
    return yield* new DashboardsError({
      message: `Could not ${action} ${dashboard.name}.${detail ? ` ${detail}` : ""}`,
    });
  }
  return yield* listDashboards();
});

/** Writes the list, then runs the proxy's apply script; a failed apply restores the old list. */
export const saveDashboards = Effect.fn("Dashboards.save")(function* (
  drafts: readonly DashboardDraft[],
) {
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const file = yield* configFile();
  const current = yield* readConfig(file);
  if (Option.isNone(current))
    return yield* new DashboardsError({ message: `The proxy is not set up: ${file} is missing.` });
  const planned = planDashboards(current.value.config.dashboards, drafts);
  if (typeof planned === "string") return yield* new DashboardsError({ message: planned });
  const next = { ...current.value.config, dashboards: planned };
  const write = (text: string) =>
    fs
      .writeFileString(`${file}.tmp`, text)
      .pipe(Effect.andThen(fs.rename(`${file}.tmp`, file)), Effect.orDie);
  yield* write(formatConfig(next));
  const apply = Option.getOrElse(
    yield* Config.String("T3CODE_DASHBOARDS_APPLY").pipe(Config.option),
    () => `${NodeOS.homedir()}/.local/bin/t3-dashboards-apply`,
  );
  const result = yield* runner
    .run({ command: apply, args: [], timeout: "30 seconds", maxOutputBytes: 64 * 1024 })
    .pipe(Effect.option);
  if (Option.isNone(result) || result.value.code !== 0) {
    yield* write(current.value.text);
    const detail = Option.isSome(result) ? result.value.stderr.trim().slice(-500) : "";
    return yield* new DashboardsError({
      message: `The proxy rejected the change; nothing was saved.${detail ? ` ${detail}` : ""}`,
    });
  }
  return yield* withStates(dashboardsFromConfig(next));
});
