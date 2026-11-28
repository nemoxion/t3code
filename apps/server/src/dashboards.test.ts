import { describe, expect, it } from "vite-plus/test";
import { type DashboardDraft, dashboardsFromConfig, planDashboards } from "./dashboards.ts";

const entry = { id: "bibi", name: "BIBI", localPort: 4317, publicPort: 7001 };
const socket = "/run/user/1025/dashboards/bibi.sock";
const listed = { command: null, cwd: null, state: null };

describe("dashboardsFromConfig", () => {
  it("lists each dashboard at its public port with its port or socket target", () => {
    expect(
      dashboardsFromConfig({
        publicHost: "130.92.64.118",
        dashboards: [
          entry,
          {
            id: "gamr",
            name: "GAMR",
            socket,
            publicPort: 7002,
            command: "npm run dashboard",
            cwd: "/srv/gamr",
          },
        ],
      }),
    ).toEqual([
      { ...listed, id: "bibi", name: "BIBI", target: "4317", url: "https://130.92.64.118:7001/" },
      {
        id: "gamr",
        name: "GAMR",
        target: socket,
        url: "https://130.92.64.118:7002/",
        command: "npm run dashboard",
        cwd: "/srv/gamr",
        state: null,
      },
    ]);
  });

  it("lists none when the public host is a hostname that would share T3's cookies", () => {
    expect(dashboardsFromConfig({ publicHost: "hydra.inf.unibe.ch", dashboards: [entry] })).toEqual(
      [],
    );
  });

  it("drops entries with invalid ids, privileged ports, or both or neither target", () => {
    expect(
      dashboardsFromConfig({
        publicHost: "130.92.64.118",
        dashboards: [
          { ...entry, id: "Bad Id" },
          { ...entry, id: "low", publicPort: 443 },
          { ...entry, id: "both", socket },
          { id: "neither", publicPort: 7003 },
          { ...entry, id: "plain", name: " " },
        ],
      }),
    ).toEqual([
      { ...listed, id: "plain", name: "plain", target: "4317", url: "https://130.92.64.118:7001/" },
    ]);
  });
});

describe("planDashboards", () => {
  it("keeps existing public ports and gives new dashboards the next free one", () => {
    const previous = [entry, { id: "old", localPort: 8051, publicPort: 7002 }];
    expect(
      planDashboards(previous, [
        { name: "Merge analyzer", target: "8051" },
        {
          name: "TensorBoard",
          target: socket,
          command: " tensorboard --logdir runs ",
          cwd: "/srv/tb",
        },
        { name: "BIBI", target: "4317" },
      ]),
    ).toEqual([
      { id: "merge-analyzer", name: "Merge analyzer", localPort: 8051, publicPort: 7002 },
      {
        id: "tensorboard",
        name: "TensorBoard",
        socket,
        publicPort: 7003,
        command: "tensorboard --logdir runs",
        cwd: "/srv/tb",
      },
      { id: "bibi", name: "BIBI", localPort: 4317, publicPort: 7001 },
    ]);
  });

  it("frees a removed dashboard's port for the next one", () => {
    expect(planDashboards([entry], [{ name: "Other", target: "5000" }])).toEqual([
      { id: "other", name: "Other", localPort: 5000, publicPort: 7001 },
    ]);
  });

  it("rejects T3's own port, duplicates, and names or paths that could reach the proxy config", () => {
    const plan = (...drafts: DashboardDraft[]) => planDashboards([], drafts);
    expect(plan({ name: "T3", target: "3773" })).toMatch(/not T3's own port/);
    expect(plan({ name: "A", target: "5000" }, { name: "B", target: "5000" })).toMatch(/twice/);
    expect(plan({ name: " ", target: "5000" })).toMatch(/needs a name/);
    expect(plan({ name: "x\n}\n:80 {", target: "5000" })).toMatch(/needs a name/);
    expect(plan({ name: "A", target: "relative.sock" })).toMatch(/absolute socket path/);
    expect(plan({ name: "A", target: "/run/../etc/x.sock" })).toMatch(/absolute socket path/);
    expect(plan({ name: "A", target: "/run/a b.sock" })).toMatch(/absolute socket path/);
    expect(plan({ name: "A", target: "5000", command: "a\nb" })).toMatch(/one line/);
    expect(plan({ name: "A", target: "5000", command: "x", cwd: "rel/dir" })).toMatch(
      /absolute path/,
    );
    expect(plan({ name: "A", target: "5000", command: "x", cwd: "/a/../b" })).toMatch(
      /absolute path/,
    );
  });
});
