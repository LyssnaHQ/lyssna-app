import { Check, LoaderCircle } from "lucide-react";
import { useLayoutEffect, useState, type CSSProperties } from "react";
import {
  DeviceIcon,
  type DeviceKind as Kind,
  type Platform,
} from "./device-icons";
import { rpc } from "./bridge";
import { LevelBars } from "./level-bars";
import { IS_MAC } from "./platform";
import type { Device } from "./types";

// The native list sends Lyssna's own kinds; the Web API sends Spotify's
// device type names.
const KINDS: Record<string, Kind> = {
  smartphone: "phone",
  stb: "tv",
  castvideo: "tv",
  avr: "receiver",
  gameconsole: "console",
  automobile: "car",
  carthing: "car",
  smartwatch: "watch",
  castaudio: "cast",
  audiodongle: "cast",
};

export function deviceKind(device: Pick<Device, "name" | "kind">): Kind {
  const kind = (device.kind ?? "").toLowerCase();
  if (kind === "alexa" || /\b(echo|alexa)\b/i.test(device.name)) return "alexa";
  if (KINDS[kind]) return KINDS[kind];
  const known: Kind[] = [
    "computer",
    "desktop",
    "phone",
    "tablet",
    "tv",
    "receiver",
    "console",
    "car",
    "watch",
    "cast",
    "group",
  ];
  return known.includes(kind as Kind) ? (kind as Kind) : "speaker";
}

const PLATFORMS: Platform[] = [
  "windows",
  "mac",
  "linux",
  "android",
  "playstation",
  "xbox",
];

export function devicePlatform(device: Pick<Device, "platform">): Platform {
  const platform = (device.platform ?? "") as Platform;
  return PLATFORMS.includes(platform) ? platform : "";
}

const LOCAL_PLATFORM: Platform = IS_MAC
  ? "mac"
  : __APP_PLATFORM__ === "linux"
    ? "linux"
    : "windows";

const LABELS: Record<Kind, string> = {
  computer: "Computer",
  desktop: "Computer",
  phone: "Phone",
  tablet: "Tablet",
  tv: "TV",
  receiver: "AV receiver",
  console: "Game console",
  car: "Car",
  watch: "Watch",
  cast: "Cast speaker",
  alexa: "Alexa speaker",
  group: "Speaker group",
  speaker: "Speaker",
};

const HELP = [
  [
    "Don't see your device?",
    "https://support.spotify.com/article/spotify-connect/",
  ],
  ["What can I connect to?", "https://www.spotify.com/connect"],
] as const;

interface Row {
  key: string;
  name: string;
  kind: Kind;
  platform: Platform;
  status: string;
  standby?: boolean;
  pick: () => void;
}

export function DeviceMenu({
  devices,
  isLocal,
  localDesktop,
  target,
  moving,
  nativeStatus,
  playing,
  onPick,
}: {
  devices: Device[];
  isLocal: (device: Device) => boolean;
  localDesktop?: boolean;
  target: string;
  /** The device playback is moving to, until Spotify confirms it. */
  moving?: string;
  nativeStatus: string;
  playing: boolean;
  onPick: (target: string) => void;
}) {
  const local: Row = {
    key: "native",
    name: "This computer",
    kind: localDesktop ? "desktop" : "computer",
    platform: LOCAL_PLATFORM,
    status: nativeStatus,
    pick: () => onPick("native"),
  };
  const remote: Row[] = devices
    .filter((device) => !isLocal(device))
    .map((device) => {
      const kind = deviceKind(device);
      return {
        key: device.id || device.name,
        name: device.name,
        kind,
        platform: devicePlatform(device),
        standby: !device.is_active && !!device.is_offline,
        status: device.is_active
          ? "Active device"
          : device.is_offline
            ? "Standby"
            : LABELS[kind],
        pick: () => onPick(device.id || "native"),
      };
    });
  const anchor = useDevicesButton();
  const rows = [local, ...remote];
  const current = rows.find((row) => row.key === target) ?? local;
  const others = rows.filter((row) => row !== current);

  return (
    <>
      <div
        className="device-menu popover"
        role="dialog"
        aria-labelledby="device-menu-title"
        aria-busy={!!moving}
        style={anchor?.menu}
      >
        <h3 id="device-menu-title">Connect to a device</h3>
        <button
          className="device-row current selected"
          disabled={!!moving}
          onClick={current.pick}
        >
          <DeviceIcon
            kind={current.kind}
            platform={current.platform}
            size={26}
          />
          <div>
            <small>Current device</small>
            <strong>{current.name}</strong>
          </div>
          {playing ? (
            <LevelBars
              className="device-bars"
              live={current === local || current.key === "ytm"}
            />
          ) : (
            <Check size={18} />
          )}
        </button>
        <h4 className="device-section">Select another device</h4>
        {others.map((row) => (
          <button
            key={row.key}
            className={`device-row${row.standby ? " standby" : ""}`}
            title={
              row.standby ? "Start Spotify on the speaker first" : undefined
            }
            disabled={!!moving}
            onClick={row.pick}
          >
            <DeviceIcon kind={row.kind} platform={row.platform} size={22} />
            <div>
              <strong>{row.name}</strong>
              <small>{moving === row.key ? "Connecting…" : row.status}</small>
            </div>
            {moving === row.key && (
              <LoaderCircle size={18} className="spin" aria-hidden="true" />
            )}
          </button>
        ))}
        {others.length === 0 && (
          <p className="device-empty">
            Open Spotify on a phone, speaker or TV signed in to this account and
            it will show up here.
          </p>
        )}
        <div className="device-help">
          {HELP.map(([label, url]) => (
            <button
              key={url}
              type="button"
              className="text-link"
              onClick={() => void rpc("open_link", { url }).catch(() => {})}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {anchor && (
        <span className="device-menu-arrow" style={anchor.arrow} aria-hidden />
      )}
    </>
  );
}

const MENU_WIDTH = 320;
const GAP = 18;

/** Places the menu over the player bar's Devices button, as Spotify does,
 *  with an arrow pointing at it. */
function useDevicesButton() {
  const [anchor, setAnchor] = useState<{
    menu: CSSProperties;
    arrow: CSSProperties;
  }>();
  useLayoutEffect(() => {
    const place = () => {
      const button = document.querySelector<HTMLElement>(
        ".player-bar .devices-button",
      );
      const box = button?.getBoundingClientRect();
      if (!box?.width) return setAnchor(undefined);
      const centre = box.left + box.width / 2;
      const left = Math.min(
        Math.max(centre - MENU_WIDTH / 2, 8),
        window.innerWidth - MENU_WIDTH - 8,
      );
      const bottom = window.innerHeight - box.top + GAP;
      setAnchor({
        menu: {
          left,
          right: "auto",
          bottom,
          "--arrow-x": `${centre - left}px`,
        } as CSSProperties,
        arrow: { left: centre, bottom: bottom - 10 },
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, []);
  return anchor;
}
