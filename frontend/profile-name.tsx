import type { ReactNode } from "react";
import { rpc } from "./bridge";

export function ProfileName({
  user,
  children,
}: {
  user: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="profile-name"
      title={`Open @${user}'s profile`}
      onClick={() =>
        void rpc("open_profile_page", { user }).catch(() => undefined)
      }
    >
      {children}
    </button>
  );
}
