import { useEffect, useState } from "react";
import { dismissOnBackdrop } from "./backdrop";
import { rpc, subscribe } from "./bridge";

const REQUEST_FORM = "https://lyssna.org/spicy-email-request-generate";
const dismissalKey = (account: string) =>
  `lyssna.pulled-syncs-notice.${account}`;

function dismissed(account: string) {
  try {
    return localStorage.getItem(dismissalKey(account)) === "1";
  } catch {
    return false;
  }
}

/** Tells authors whose syncs were pulled how to ask for copies, once per account. */
export function PulledSyncsNotice() {
  const [account, setAccount] = useState<string>();
  useEffect(() => {
    let live = true;
    const check = () => {
      if (document.hidden) return;
      void rpc<string | null>("lyssna_pulled_syncs")
        .then((id) => live && setAccount(id && !dismissed(id) ? id : undefined))
        .catch(() => {});
    };
    check();
    const stop = subscribe((event) => {
      if (event.type === "lyssna_account") check();
    });
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  if (!account) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(dismissalKey(account), "1");
    } catch {
      // Stays hidden until Lyssna restarts.
    }
    setAccount(undefined);
  };
  const profile = `https://lyssna.org/${encodeURIComponent(account)}`;
  const open = (url: string) => void rpc("open_link", { url }).catch(() => {});
  return (
    <div className="modal-backdrop pulled-syncs-backdrop" {...dismissOnBackdrop(dismiss)}>
      <section
        className="dialog pulled-syncs-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="pulled-syncs-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          dismiss();
        }}
      >
        <h2 id="pulled-syncs-title">
          Request copies of your Spicy Lyrics syncs
        </h2>
        <p>
          Some TTML syncs on your Lyssna profile were pulled at the request of
          Spicy Lyrics. Use the request form to prepare an email asking for
          copies of the TTML files you contributed there.
        </p>
        <p>
          You can also use <strong>Download my data</strong> on{" "}
          <a
            href={profile}
            onClick={(event) => {
              event.preventDefault();
              open(profile);
            }}
          >
            your Lyssna profile
          </a>{" "}
          to export your Lyssna data and TTML files.
        </p>
        <div className="inline-actions">
          <button className="pill" onClick={dismiss}>
            Dismiss
          </button>
          <button
            className="pill primary"
            autoFocus
            onClick={() => {
              dismiss();
              open(REQUEST_FORM);
            }}
          >
            Open request form
          </button>
        </div>
      </section>
    </div>
  );
}
