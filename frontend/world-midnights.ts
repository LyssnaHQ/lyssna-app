import {
  AE,
  AF,
  AS,
  AU,
  BD,
  BR,
  CA,
  CN,
  CV,
  CZ,
  DE,
  EG,
  FJ,
  FR,
  GB,
  GL,
  GR,
  ID,
  IN,
  IR,
  JP,
  KI,
  KR,
  MM,
  MX,
  NP,
  NU,
  NZ,
  PF,
  PK,
  PT,
  RU,
  SG,
  TH,
  TR,
  US,
  VE,
} from "country-flag-icons/react/3x2";

type Place = { name: string; Flag?: typeof US };
const hour = 3_600_000;

// Resolve the offset on New Year's Day so southern summer time is included.
const cities: [string, string, typeof US][] = [
  ["Pacific/Kiritimati", "Kiritimati", KI],
  ["Pacific/Chatham", "Chatham Islands", NZ],
  ["Pacific/Auckland", "Auckland", NZ],
  ["Pacific/Fiji", "Suva", FJ],
  ["Australia/Sydney", "Sydney", AU],
  ["Australia/Melbourne", "Melbourne", AU],
  ["Australia/Adelaide", "Adelaide", AU],
  ["Australia/Brisbane", "Brisbane", AU],
  ["Australia/Darwin", "Darwin", AU],
  ["Asia/Tokyo", "Tokyo", JP],
  ["Asia/Seoul", "Seoul", KR],
  ["Australia/Eucla", "Eucla", AU],
  ["Asia/Shanghai", "Shanghai", CN],
  ["Asia/Singapore", "Singapore", SG],
  ["Asia/Bangkok", "Bangkok", TH],
  ["Asia/Jakarta", "Jakarta", ID],
  ["Asia/Yangon", "Yangon", MM],
  ["Asia/Dhaka", "Dhaka", BD],
  ["Asia/Kathmandu", "Kathmandu", NP],
  ["Asia/Kolkata", "Mumbai, Delhi", IN],
  ["Asia/Karachi", "Karachi", PK],
  ["Asia/Kabul", "Kabul", AF],
  ["Asia/Dubai", "Dubai", AE],
  ["Asia/Tehran", "Tehran", IR],
  ["Europe/Moscow", "Moscow", RU],
  ["Europe/Istanbul", "Istanbul", TR],
  ["Africa/Cairo", "Cairo", EG],
  ["Europe/Athens", "Athens", GR],
  ["Europe/Prague", "Prague", CZ],
  ["Europe/Paris", "Paris", FR],
  ["Europe/Berlin", "Berlin", DE],
  ["Europe/London", "London", GB],
  ["Europe/Lisbon", "Lisbon", PT],
  ["Atlantic/Azores", "Ponta Delgada", PT],
  ["Atlantic/Cape_Verde", "Praia", CV],
  ["America/Nuuk", "Nuuk", GL],
  ["America/Noronha", "Fernando de Noronha", BR],
  ["America/Sao_Paulo", "São Paulo, Rio", BR],
  ["America/St_Johns", "St. John's", CA],
  ["America/Caracas", "Caracas", VE],
  ["America/Halifax", "Halifax", CA],
  ["America/New_York", "New York", US],
  ["America/Toronto", "Toronto", CA],
  ["America/Chicago", "Chicago", US],
  ["America/Mexico_City", "Mexico City", MX],
  ["America/Denver", "Denver", US],
  ["America/Phoenix", "Phoenix", US],
  ["America/Los_Angeles", "Los Angeles", US],
  ["America/Vancouver", "Vancouver", CA],
  ["America/Anchorage", "Anchorage", US],
  ["Pacific/Marquesas", "Taiohae", PF],
  ["Pacific/Honolulu", "Honolulu", US],
  ["Pacific/Pago_Pago", "Pago Pago", AS],
  ["Pacific/Niue", "Alofi", NU],
  ["Etc/GMT+12", "Baker, Howland", US],
];

export function worldMidnights(year: number, utc: number) {
  if (!utc) return [];
  const groups = new Map<number, Place[]>();
  for (const [timeZone, name, Flag] of cities) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        timeZoneName: "longOffset",
      }).formatToParts(Date.UTC(year, 0, 1));
      const offset = parts.find((part) => part.type === "timeZoneName")?.value;
      if (!offset) continue;
      const instant = Date.parse(
        year + "-01-01T00:00:00" + (offset.slice(3) || "Z"),
      );
      if (!Number.isFinite(instant)) continue;
      const time = utc + (instant - Date.UTC(year, 0, 1));
      const places = groups.get(time) ?? [];
      const country = places.find((place) => place.Flag === Flag);
      if (country) country.name += ", " + name;
      else places.push({ name, Flag });
      groups.set(time, places);
    } catch {
      // Older Spotify runtimes may lack an individual IANA zone.
    }
  }
  // Preserve hourly celebrations even if the runtime lacks a zone.
  for (let offset = 14; offset >= -12; offset--) {
    const time = utc - offset * hour;
    if (!groups.has(time))
      groups.set(time, [{ name: "UTC" + (offset >= 0 ? "+" : "") + offset }]);
  }
  return [...groups]
    .sort(([a], [b]) => a - b)
    .map(([time, places]) => ({ time, places }));
}
