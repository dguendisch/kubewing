import { describe, expect, it } from "vitest";
import { describeTokens } from "./describe";

function highlight(text: string) {
  let state = describeTokens.getInitialState();
  return text.split("\n").map((line) => {
    const result = describeTokens.tokenize(line, state);
    state = result.endState;
    return {
      line,
      tokens: result.tokens,
      at: (value: string) => {
        const start = line.indexOf(value);
        expect(start, value + " in " + line).toBeGreaterThanOrEqual(0);
        return result.tokens.findLast((t) => t.startIndex <= start)?.scopes.replace("describe.", "");
      },
    };
  });
}

describe("describe highlighting", () => {
  it("separates structural keys from label, annotation and environment keys", () => {
    const lines = highlight([
      "Labels:       app=web",
      "              tier=worker",
      "Annotations:  example.com/owner: platform",
      "              example.com/zone: europe",
      "Containers:",
      "  app:",
      "    Environment:",
      "      MODE:     production",
      "      ENABLED:  true",
      "    Args:",
      "      --workers=2",
      "      --verbose",
    ].join("\n"));
    expect(lines[0]!.at("Labels")).toBe("key");
    expect(lines[0]!.at("app")).toBe("entry-key");
    expect(lines[0]!.at("web")).toBe("string");
    expect(lines[1]!.at("tier")).toBe("entry-key");
    expect(lines[1]!.at("worker")).toBe("string");
    expect(lines[2]!.at("example.com/owner")).toBe("entry-key");
    expect(lines[3]!.at("example.com/zone")).toBe("entry-key");
    expect(lines[4]!.at("Containers")).toBe("heading");
    expect(lines[5]!.at("app")).toBe("heading-alt");
    expect(lines[6]!.at("Environment")).toBe("heading");
    expect(lines[7]!.at("MODE")).toBe("entry-key");
    expect(lines[7]!.at("production")).toBe("string");
    expect(lines[8]!.at("true")).toBe("true");
    expect(lines[10]!.at("--workers")).toBe("entry-key");
    expect(lines[10]!.at("2")).toBe("number");
    expect(lines[11]!.at("--verbose")).toBe("plain");
  });

  it("gives CPU, memory, storage and unitless numbers one color, including allocation tables", () => {
    const lines = highlight([
      "Limits:",
      "  cpu:                1",
      "  memory:             128Mi",
      "Requests:",
      "  cpu:                250m",
      "  memory:             64Mi",
      "  ephemeral-storage:  2Gi",
      "Allocated resources:",
      "  Resource  Requests     Limits",
      "  --------  --------     ------",
      "  cpu       250m (12%)    1 (50%)",
      "  memory    128Mi (6%)    1Gi (50%)",
    ].join("\n"));
    for (const [i, values] of [[1, ["1"]], [2, ["128Mi"]], [4, ["250m"]], [5, ["64Mi"]], [6, ["2Gi"]], [10, ["250m", "12%", "1 (", "50%"]], [11, ["128Mi", "6%", "1Gi", "50%"]]] as const) {
      for (const value of values) expect(lines[i]!.at(value)).toBe("number");
    }
  });

  it.each(["0", "-42", "1.5", ".5", "+2", "500m", "1500u", "100n", "128Mi", "1Gi", "2Ti", "1k", "1M", "1e3", "1E-3"])("recognizes %s as a number/quantity", (value) => {
    expect(highlight("  value: " + value)[0]!.at(value)).toBe("number");
  });

  it("uses the same boolean types in fields, entries and tables, and recognizes healthy states", () => {
    const lines = highlight([
      "Status: Running",
      "Enabled: True",
      "Labels: enabled=true",
      "Conditions:",
      "  Type   Status",
      "  Ready  True",
      "Events:",
      "  Type    Reason  Age  From     Message",
      "  Normal  Pulled  2m   kubelet  Pulled image",
    ].join("\n"));
    expect(lines[0]!.at("Running")).toBe("ok");
    expect(lines[1]!.at("True")).toBe("true");
    expect(lines[2]!.at("true")).toBe("true");
    expect(lines[5]!.at("True")).toBe("ok");
    expect(lines[8]!.at("Normal")).toBe("ok");
    expect(lines[8]!.at("Pulled")).toBe("ok");
    expect(lines[8]!.at("2m")).toBe("duration");
  });

  it("distinguishes keys, headings, values and empty placeholders without parsing URLs or JSON", () => {
    const lines = highlight([
      "Name:             web-0",
      "Namespace:        shop",
      "Priority:         0",
      "Annotations:      example.com/config: {\"status\": \"Failed\"}",
      "                  example.com/url: https://[::1]:6443/healthz",
      "Status:           Pending",
      "IPs:",
      "  IP:             2001:db8::1",
      "Node-Selectors:   <none>",
    ].join("\n"));
    expect(lines[0]!.at("Name")).toBe("key");
    expect(lines[0]!.at("web-0")).toBe("string");
    expect(lines[2]!.at("0")).toBe("number");
    expect(lines[3]!.at("example.com/config")).toBe("entry-key");
    expect(lines[3]!.at("Failed")).toBe("string");
    expect(lines[4]!.at("https:")).toBe("string");
    expect(lines[5]!.at("Pending")).toBe("warn");
    expect(lines[6]!.at("IPs")).toBe("heading");
    expect(lines[7]!.at("2001:db8::1")).toBe("string");
    expect(lines[8]!.at("<none>")).toBe("muted");
  });

  it.each(["Containers", "Init Containers", "Ephemeral Containers"])("colors %s states, reasons, readiness, exits and restarts", (section) => {
    const lines = highlight([
      section + ":",
      "  app:",
      "    State:          Waiting",
      "      Reason:       CrashLoopBackOff",
      "    Last State:     Terminated",
      "      Reason:       OOMKilled",
      "      Exit Code:    137",
      "    Ready:          False",
      "    Restart Count:  4",
      "  setup:",
      "    State:          Terminated",
      "      Reason:       Completed",
      "      Exit Code:    0",
      "    Restart Count:  0",
    ].join("\n"));
    expect(lines[2]!.at("Waiting")).toBe("warn");
    for (const [i, value] of [[3, "CrashLoopBackOff"], [5, "OOMKilled"], [6, "137"], [7, "False"]] as const) {
      expect(lines[i]!.at(value)).toBe("bad");
    }
    expect(lines[4]!.at("Terminated")).toBe("string"); // could be a successful exit
    expect(lines[8]!.at("4")).toBe("warn");
    expect(lines[11]!.at("Completed")).toBe("ok");
    expect(lines[12]!.at("0")).toBe("ok");
    expect(lines[13]!.at("0")).toBe("number");
  });

  it("colors conditions without requiring a dashed separator, respecting condition polarity", () => {
    const lines = highlight([
      "Conditions:",
      "  Type                 Status",
      "  Ready                False",
      "  DiskPressure         False",
      "  MemoryPressure       True",
      "  NetworkUnavailable   Unknown",
      "  ResourcesProgressing True",
      "Volumes:",
      "  data:",
      "    ReadOnly:  false",
    ].join("\n"));
    expect(lines[1]!.at("Status")).toBe("table-heading");
    expect(lines[2]!.at("False")).toBe("bad");
    expect(lines[3]!.at("False")).toBe("ok");
    expect(lines[4]!.at("True")).toBe("bad");
    expect(lines[5]!.at("Unknown")).toBe("warn");
    expect(lines[6]!.at("True")).toBe("warn");
    expect(lines[7]!.at("Volumes")).toBe("heading");
    expect(lines[9]!.at("false")).toBe("false");
  });

  it("uses header positions for node conditions and normalized event tables with empty time cells", () => {
    const lines = highlight([
      "Conditions:",
      "  Type          Status  LastHeartbeatTime  Reason               Message",
      "  ----          ------  -----------------  ------               -------",
      "  DiskPressure  False                      KubeletHasNoDiskPressure  kubelet has no disk pressure",
      "Events:",
      "  Type     Reason   Age   From     Message",
      "  ----     ------   ----  ----     -------",
      "  Warning  BackOff        kubelet  Back-off: restarting failed container",
      "  Normal   Pulled   (x3)  kubelet  Successfully pulled image",
    ].join("\n"));
    expect(lines[2]!.at("----")).toBe("muted");
    expect(lines[3]!.at("False")).toBe("ok");
    expect(lines[7]!.at("Warning")).toBe("warn");
    expect(lines[7]!.at("BackOff")).toBe("bad");
    expect(lines[7]!.at("kubelet")).toBe("string");
    expect(lines[7]!.at("Back-off:")).toBe("string");
    expect(lines[8]!.at("Normal")).toBe("ok");
  });

  it("does not treat arbitrary values, annotation continuations, commands or environment as health", () => {
    const lines = highlight([
      "Name:         Failed",
      "Labels:       state=Pending",
      "              health=False",
      "Annotations:  note: Running",
      "              Status: Failed",
      "Containers:",
      "  app:",
      "    Args:",
      "      Status: Failed",
      "      Type    Status",
      "      Ready   False",
      "    Environment:",
      "      Ready:    False",
      "      State:    Running",
      "    Ready:      True",
      "Status:         SomeFutureState",
    ].join("\n"));
    for (const l of lines.slice(0, 14)) {
      expect(l.tokens.some((t) => /\.(ok|warn|bad)$/.test(t.scopes)), l.line).toBe(false);
    }
    expect(lines[14]!.at("True")).toBe("ok");
    expect(lines[15]!.at("SomeFutureState")).toBe("string");
  });

  it("keeps state immutable and isolates separate models", () => {
    const initial = describeTokens.getInitialState();
    const events = describeTokens.tokenize("Events:", initial).endState;
    const clone = events.clone();
    describeTokens.tokenize("  Type     Reason  Age  From  Message", events);
    expect(initial.equals(describeTokens.getInitialState())).toBe(true);
    expect(events.equals(clone)).toBe(true);
    expect(events.equals(initial)).toBe(false);
    expect(highlight("Status: Failed")[0]!.at("Failed")).toBe("bad");
  });
});
