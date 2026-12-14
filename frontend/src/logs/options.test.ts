import { describe, expect, it } from "vitest";
import { checkLogForm, containerChoices, initialLogForm, maxLogPanes, parseHistory, perPodUnavailable, toggleAllContainers, toggleContainer, togglePicked } from "./options";

describe("log dialog form", () => {
  it("defaults to every container, the configured tail, following", () => {
    const f = initialLogForm(["app", "side"], 100);
    expect(f).toEqual({ containers: ["app", "side"], picked: ["app", "side"], history: "100", follow: true, previous: false, timestamps: false, perPod: false, newTab: false });
    // all checked: no names sent, so a later pod's containers are followed too
    expect(checkLogForm(f)).toEqual({ tail: 100, containers: undefined, follow: true });
  });

  it("parses the history field: lines, a duration, or all", () => {
    expect(parseHistory("500")).toEqual({ tail: 500 });
    expect(parseHistory(" 10m ")).toEqual({ since: "10m" });
    expect(parseHistory("1h30m")).toEqual({ since: "1h30m" });
    expect(parseHistory("1.5h")).toEqual({ since: "1.5h" });
    expect(parseHistory("All")).toEqual({ all: true });
    expect(parseHistory("")).toEqual({ all: true });
    expect(parseHistory("  ")).toEqual({ all: true });
    expect(parseHistory("0")).toBe("the number of lines must be at least 1");
    expect(parseHistory("0m")).toMatch(/duration/);
    expect(parseHistory("10 minutes")).toMatch(/duration/);
  });

  it("toggles containers, keeping their order", () => {
    let f = initialLogForm(["app", "side", "init"], 100);
    f = toggleContainer(f, "side");
    expect(f.picked).toEqual(["app", "init"]);
    expect(checkLogForm({ ...f, follow: false })).toEqual({ tail: 100, containers: ["app", "init"], follow: false });
    f = toggleContainer(f, "side");
    expect(f.picked).toEqual(["app", "side", "init"]);
    f = toggleAllContainers(f);
    expect(f.picked).toEqual([]);
    expect(checkLogForm(f)).toBe("pick at least one container");
    expect(toggleAllContainers(f).picked).toEqual(["app", "side", "init"]);
  });

  it("previous: the last instance's logs, read once whatever follow says", () => {
    const f = { ...initialLogForm(["app"], 100), previous: true };
    expect(checkLogForm(f)).toEqual({ tail: 100, containers: undefined, follow: false, previous: true });
    expect(checkLogForm({ ...f, history: "all" })).toEqual({ all: true, containers: undefined, follow: false, previous: true });
  });

  it("offers a pane per pod for 2 to 8 pods", () => {
    expect(perPodUnavailable(1)).toBe("one pod");
    expect(perPodUnavailable(2)).toBeUndefined();
    expect(perPodUnavailable(maxLogPanes)).toBeUndefined();
    expect(perPodUnavailable(9)).toBe("9 pods, at most 8 panes");
  });

  it("no containers known yet (no pods): nothing to pick, the tail still starts", () => {
    expect(checkLogForm(initialLogForm([], 100))).toEqual({ tail: 100, containers: undefined, follow: true });
  });
});

describe("log pane container picker", () => {
  it("lists the pods' containers, then picked ones no pod has now", () => {
    expect(containerChoices(["app", "proxy"], undefined)).toEqual(["app", "proxy"]);
    expect(containerChoices(["app"], ["gone", "app"])).toEqual(["app", "gone"]);
  });

  it("unchecking one of all names the rest; checking every one is all again; the last stays", () => {
    const all = ["app", "proxy", "init"];
    let picked = togglePicked(all, undefined, "proxy");
    expect(picked).toEqual(["app", "init"]);
    picked = togglePicked(all, picked, "init");
    expect(picked).toEqual(["app"]);
    expect(togglePicked(all, picked, "app")).toBe(picked);
    picked = togglePicked(all, picked, "init");
    expect(picked).toEqual(["app", "init"]);
    expect(togglePicked(all, picked, "proxy")).toBeUndefined();
    expect(togglePicked(["app"], undefined, "app")).toBeUndefined();
  });
});
