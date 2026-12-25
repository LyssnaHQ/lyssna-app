import { RefreshCw } from "lucide-react";
import { useActingAs } from "./acting-as";
import {
  setCloudSettings,
  syncSettingsNow,
  useCloudSettings,
} from "./cloud-settings";
import { SettingRow, Toggle } from "./setting-row";

export function CloudSettingsRow({ account }: { account: string }) {
  const sync = useCloudSettings();
  const acting = useActingAs();
  const on = sync.account === account;
  const choose = on ? sync.choose : undefined;
  return (
    <SettingRow
      settingId="cloud-settings"
      label="Sync settings"
      keywords="cloud account devices preferences creator backup"
      stacked={!!choose}
      help={
        choose ? (
          <span role="status">
            {sync.message} Which should this device use?
          </span>
        ) : (
          <span role="status">
            {on && sync.message
              ? `${sync.message} The Lyrics Creator updates when reopened.`
              : "Keeps your settings the same in every Lyssna app."}
          </span>
        )
      }
    >
      {choose ? (
        <div
          className="inline-actions"
          role="group"
          aria-label="Settings to keep"
        >
          <button className="pill" onClick={() => choose("cloud")}>
            <span>Use cloud settings</span>
          </button>
          <button className="pill outline" onClick={() => choose("device")}>
            <span>Replace cloud with this device</span>
          </button>
          <button
            className="pill outline"
            onClick={() => setCloudSettings(account, false)}
          >
            <span>Cancel</span>
          </button>
        </div>
      ) : (
        <>
          {on && (
            <button
              className="pill outline"
              disabled={sync.busy || !!acting}
              onClick={syncSettingsNow}
            >
              <RefreshCw size={14} />
              <span>Sync now</span>
            </button>
          )}
          <Toggle
            label="Sync settings"
            checked={on}
            disabled={!!acting}
            onChange={(next) => setCloudSettings(account, next)}
          />
        </>
      )}
    </SettingRow>
  );
}
