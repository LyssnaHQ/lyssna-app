import { Copy, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "./bridge";
import { NO_LYRICS } from "./components";
import type { ProviderStatus } from "./types";

export type Health = "ok" | "degraded" | "down" | "skipped";

export interface Probe {
  id: string;
  label: string;
  health: Health;
  status: number | null;
  latency_ms: number | null;
  detail: string;
  // The API server that answered, e.g. "vancouver-ca-priv-101-api.lyssna.org".
  pop?: string;
}

export interface ConnectionReport {
  checked_at: number;
  version: string;
  os: string;
  arch: string;
  probes: Probe[];
}

export interface AppSide {
  providers: ProviderStatus[];
  loginIssue?: string | null;
  nativeReady: boolean;
  nativeStatus: string;
  lyricError: string;
  keysRefused: boolean;
}

interface Row {
  label: string;
  health: Health;
  detail: string;
  latency?: number | null;
}

function Dot({ size = 10 }: { size?: number }) {
  return (
    <svg
      className="connection-dot"
      viewBox="0 0 10 10"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <circle className="connection-pulse" cx="5" cy="5" r="4" />
      <circle cx="5" cy="5" r="4" />
    </svg>
  );
}

const RECHECK_MS = 10 * 60 * 1000;
const DOWN_RECHECK_MS = 60 * 1000;
// The API's owner allows one ping per client every 30 seconds.
const PING_MS = 30 * 1000;
const OS_NAME: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};
export const osName = (os: string) => OS_NAME[os] ?? os;

// "vancouver-ca-priv-101-api.lyssna.org" -> "Vancouver, CA". A name in
// another shape is shown as it is.
export function popName(host: string): string {
  const name = /^([a-z0-9-]+)-([a-z]{2})-[a-z0-9]+-\d+-api\./i.exec(host);
  if (!name) return host;
  const city = name[1]
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return `${city}, ${name[2].toUpperCase()}`;
}
const PROVIDER_LABEL: Record<string, string> = {
  spotify: "Spotify session",
  youtube_music: "YouTube Music session",
};
const wrong = (health: Health) => health === "down" || health === "degraded";
// A probe that fails here breaks the whole app, not just one feature.
const CRITICAL = new Set(["lyssna_api", "spotify"]);

const LYSSNA = new Set(["lyssna_api", "lyssna_key", "lyssna_account"]);

// The API's health check can pass while everything that needs its database
// hangs, so any Lyssna service failing counts. The website is hosted apart:
// when it fails too, the trouble is this connection.
export function serversDown(report: ConnectionReport | null): boolean {
  const probes = report?.probes ?? [];
  return (
    probes.some((probe) => LYSSNA.has(probe.id) && probe.health === "down") &&
    probes.some((probe) => probe.id === "website" && probe.health === "ok")
  );
}

export function appRows(app: AppSide): Row[] {
  const rows: Row[] = app.providers
    .filter(
      (provider) =>
        provider.state === "connected" || provider.state === "error",
    )
    .map((provider) => ({
      label: PROVIDER_LABEL[provider.id] ?? provider.id,
      health: provider.state === "connected" ? "ok" : "down",
      detail:
        provider.error ||
        (provider.state === "connected"
          ? `Signed in${provider.profile?.display_name ? ` as ${provider.profile.display_name}` : ""}`
          : "Sign-in failed"),
    }));
  if (app.loginIssue)
    rows.push({ label: "Sign-in", health: "down", detail: app.loginIssue });
  const settling = /connecting|starting|offline|retry|fail|error/i.test(
    app.nativeStatus,
  );
  rows.push({
    label: "Player",
    health: app.keysRefused
      ? "down"
      : app.nativeReady && !settling
        ? "ok"
        : "degraded",
    detail: app.keysRefused
      ? "Spotify refused audio keys to this player"
      : app.nativeStatus || (app.nativeReady ? "Ready" : "Starting"),
  });
  if (app.lyricError)
    rows.push({
      label: "Lyrics",
      // Nobody has synced the song; nothing is wrong.
      health: app.lyricError === NO_LYRICS ? "skipped" : "degraded",
      detail: app.lyricError,
    });
  return rows;
}

export function overall(
  report: ConnectionReport | null,
  app: AppSide,
  online: boolean,
): Health | "checking" {
  if (!online) return "down";
  const rows = appRows(app);
  const probes = report?.probes ?? [];
  if (
    serversDown(report) ||
    rows.some((row) => row.health === "down" && row.label !== "Lyrics") ||
    probes.some((probe) => probe.health === "down" && CRITICAL.has(probe.id))
  )
    return "down";
  if (
    rows.some((row) => wrong(row.health)) ||
    probes.some((probe) => wrong(probe.health))
  )
    return "degraded";
  return report ? "ok" : "checking";
}

export function diagnosticsText(
  report: ConnectionReport | null,
  app: AppSide,
  online: boolean,
): string {
  const pop = report?.probes.find((probe) => probe.id === "lyssna_api")?.pop;
  const line = (row: Row) =>
    `- ${row.label}: ${row.health.toUpperCase()}${row.latency != null ? ` (${row.latency} ms)` : ""}${row.detail ? ` — ${row.detail}` : ""}`;
  const lines = [
    "Lyssna diagnostics",
    report
      ? `Version ${report.version} · ${osName(report.os)} ${report.arch}`
      : "Version unknown",
    `Checked ${report ? new Date(report.checked_at).toISOString() : "never"}`,
    `Network: ${online ? "online" : "offline"}`,
    ...(pop ? [`Server: ${pop}`] : []),
    "",
    "Services",
    ...(report?.probes ?? []).map((probe) =>
      line({
        label: probe.status
          ? `${probe.label} [HTTP ${probe.status}]`
          : probe.label,
        health: probe.health,
        detail: probe.detail,
        latency: probe.latency_ms,
      }),
    ),
    "",
    "App",
    ...appRows(app).map(line),
  ];
  return lines.join("\n");
}

const LABEL = {
  ok: "Connected",
  degraded: "Issues",
  down: "Connection problem",
  skipped: "Connected",
  checking: "Checking",
} as const;

const speed = (ms: number) =>
  ms < 300 ? "fast" : ms < 1000 ? "slow" : "very-slow";

function Latency({ ms }: { ms: number | null | undefined }) {
  if (ms == null) return <span />;
  return <span className={`connection-latency ${speed(ms)}`}>{ms} ms</span>;
}

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function ConnectionPill({ app }: { app: AppSide }) {
  const [report, setReport] = useState<ConnectionReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const root = useRef<HTMLDivElement>(null);
  const running = useRef(false);

  const check = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setChecking(true);
    try {
      setReport(await rpc<ConnectionReport>("connection_check"));
      setFailure("");
    } catch (error) {
      setFailure(String(error));
    } finally {
      running.current = false;
      setChecking(false);
    }
  }, []);

  const ping = useCallback(async () => {
    if (running.current) return;
    try {
      const probe = await rpc<Probe>("connection_ping");
      setReport(
        (current) =>
          current && {
            ...current,
            probes: current.probes.map((old) =>
              old.id === probe.id ? probe : old,
            ),
          },
      );
    } catch {
      // The next full check reports why.
    }
  }, []);

  // A minimised window skips its pings. Each ping waits for the last, so a
  // slow server never stacks requests.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let live = true;
    const next = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") await ping();
        if (live) next();
      }, PING_MS);
    };
    next();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ping]);

  useEffect(() => {
    const first = setTimeout(() => void check(), 4000);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, RECHECK_MS);
    const up = () => {
      setOnline(true);
      void check();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, [check]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const state = overall(report, app, online);
  const lyssnaDown = online && serversDown(report);

  useEffect(() => {
    if (!lyssnaDown) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, DOWN_RECHECK_MS);
    return () => clearInterval(timer);
  }, [lyssnaDown, check]);

  const rows = appRows(app);
  const api = report?.probes.find((probe) => probe.id === "lyssna_api");
  const latency = api?.latency_ms;
  const server = api?.pop ? popName(api.pop) : "";
  const rateLimited = report?.probes.some((probe) =>
    probe.detail.startsWith("Rate limited"),
  );
  const label = !online
    ? "Offline"
    : lyssnaDown
      ? "Down"
      : state === "degraded" && rateLimited
        ? "Rate limited"
        : state === "ok" && latency != null
          ? `${latency} ms`
          : LABEL[state];

  const issues =
    (report?.probes ?? []).filter((probe) => wrong(probe.health)).length +
    rows.filter((row) => wrong(row.health)).length;
  const headline = !online
    ? "You're offline"
    : lyssnaDown
      ? "Lyssna's servers are down"
      : state === "checking"
        ? "Checking connection…"
        : state === "ok"
          ? "Everything's working"
          : rateLimited && issues === 1
            ? "Rate limited"
            : state === "down"
              ? "Connection problem"
              : `${issues} ${issues === 1 ? "issue" : "issues"} found`;

  return (
    <div className="connection-root" ref={root}>
      <button
        className={`connection-pill ${state}${open ? " open" : ""}`}
        aria-label={`Connection status: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          state === "ok" && latency != null
            ? `Connected, Lyssna API ping ${latency} ms${server ? ` (${server})` : ""}`
            : "Connection status"
        }
        onClick={() => {
          setOpen((value) => !value);
          if (!open) void check();
        }}
      >
        <Dot />
        <span className="connection-label">{label}</span>
      </button>
      {open && (
        <div
          className="connection-panel"
          role="dialog"
          aria-label="Connection status"
        >
          <div className={`connection-head ${online ? state : "down"}`}>
            <Dot size={12} />
            <div className="connection-summary">
              <strong>{headline}</strong>
              <span>
                {!lyssnaDown &&
                  latency != null &&
                  `Lyssna API ${latency} ms · `}
                {!lyssnaDown && server && (
                  <span title={api?.pop}>{server} · </span>
                )}
                {report
                  ? `Checked ${time(report.checked_at)}`
                  : "Not checked yet"}
              </span>
            </div>
            <button
              className="icon-button"
              title="Check again"
              aria-label="Check again"
              disabled={checking}
              onClick={() => void check()}
            >
              <RefreshCw size={16} className={checking ? "spinning" : ""} />
            </button>
          </div>
          {failure && <p className="connection-failure">{failure}</p>}
          <h4>Services</h4>
          <ul className="connection-group">
            {(report?.probes ?? []).map((probe) => (
              <li
                key={probe.id}
                className={probe.health}
                title={
                  [probe.status && `HTTP ${probe.status}`, probe.pop]
                    .filter(Boolean)
                    .join(" · ") || undefined
                }
              >
                <Dot />
                <span className="connection-text">
                  <span className="connection-name">{probe.label}</span>
                  {(probe.detail || probe.pop) && (
                    <span className="connection-detail">
                      {[probe.detail, probe.pop && popName(probe.pop)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </span>
                <Latency ms={probe.latency_ms} />
              </li>
            ))}
            {!report && (
              <li className="skipped">
                <Dot />
                <span className="connection-text">
                  <span className="connection-name">
                    {checking ? "Checking services…" : "Not checked yet"}
                  </span>
                </span>
                <span />
              </li>
            )}
          </ul>
          <h4>This app</h4>
          <ul className="connection-group">
            {rows.map((row) => (
              <li key={row.label} className={row.health}>
                <Dot />
                <span className="connection-text">
                  <span className="connection-name">{row.label}</span>
                  <span className="connection-detail">{row.detail}</span>
                </span>
                <span />
              </li>
            ))}
          </ul>
          <div className="connection-foot">
            <span>
              {report ? `Lyssna ${report.version} · ${osName(report.os)}` : ""}
            </span>
            <button
              className="connection-copy"
              onClick={() => {
                void navigator.clipboard
                  .writeText(diagnosticsText(report, app, online))
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
              }}
            >
              <Copy size={13} />
              <span>{copied ? "Copied" : "Copy diagnostics"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
