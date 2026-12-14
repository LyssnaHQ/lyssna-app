import { useEffect, useState } from "react";
import { ExternalLink, LogIn, LogOut, UserPlus, UserRound } from "lucide-react";
import { rpc, subscribe } from "./bridge";
import type { Account } from "./lyssna-account";
import { SettingRow } from "./setting-row";
import { askSignIn } from "./sign-in-request";

function useCreatorAccount() {
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    const check = () =>
      void rpc<Account | null>("lyssna_account")
        .then((found) => live && setAccount(found ?? null))
        .catch(() => live && setAccount(null))
        .finally(() => live && setLoading(false));
    check();
    const stop = subscribe((event) => {
      if (event.type === "lyssna_account") check();
    });
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  return { account, loading };
}

/** The header's account button, as in Lyssna's own settings. */
export function CreatorAccountButton({ onOpen }: { onOpen: () => void }) {
  const { account, loading } = useCreatorAccount();
  const [failed, setFailed] = useState<string>();
  const avatar = account?.avatar_url ?? undefined;
  return (
    <button
      type="button"
      className="lyrics-settings-account"
      aria-label={
        account
          ? `Lyssna account, ${account.username || "signed in"}`
          : "Sign in to Lyssna"
      }
      onClick={() => {
        onOpen();
        if (!account && !loading) askSignIn();
      }}
    >
      {avatar && avatar !== failed ? (
        <img src={avatar} alt="" onError={() => setFailed(avatar)} />
      ) : (
        <UserRound size={16} aria-hidden="true" />
      )}
      <span>
        {account
          ? account.username || "Account"
          : loading
            ? "Account"
            : "Sign in"}
      </span>
    </button>
  );
}

/** The website's creator: the lyssna.org account it shares cookies with. */
export function CreatorAccount() {
  const { account, loading } = useCreatorAccount();
  const role =
    account && account.role !== "user"
      ? `${account.role[0].toUpperCase()}${account.role.slice(1)} · `
      : "";
  return (
    <SettingRow
      label={account ? account.username : "Lyssna account"}
      help={
        loading
          ? "Checking…"
          : account
            ? `${role}${account.tier_name} · ${account.reputation} reputation`
            : "Free. Needed for lyrics from Genius and for uploading to Lyssna. Timing and saving files work without one."
      }
      keywords="lyssna account profile sign in log in register create account sign out genius upload"
    >
      {account ? (
        <div className="inline-actions">
          <a
            className="pill outline"
            href="/account"
            target="_blank"
            rel="noopener"
          >
            Profile
            <ExternalLink size={13} />
          </a>
          <button
            type="button"
            className="pill outline"
            onClick={() => void rpc("lyssna_sign_out")}
          >
            <LogOut size={14} />
            Sign out
          </button>
        </div>
      ) : (
        <div className="inline-actions">
          <button
            type="button"
            className="pill outline"
            disabled={loading}
            onClick={() => askSignIn("register")}
          >
            <UserPlus size={14} />
            Create account
          </button>
          <button
            type="button"
            className="pill"
            disabled={loading}
            onClick={() => askSignIn()}
          >
            <LogIn size={14} />
            Sign in
          </button>
        </div>
      )}
    </SettingRow>
  );
}
