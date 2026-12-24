import { rpc } from "./bridge";
import { showUpdateNotes } from "./release-notes";

const open = (url: string) => void rpc("open_link", { url }).catch(() => {});

export function LegalLinks() {
  return (
    <>
      <button
        type="button"
        className="text-link"
        onClick={() => open("https://lyssna.org/terms")}
      >
        Terms of Service
      </button>
      <button
        type="button"
        className="text-link"
        onClick={() => open("https://lyssna.org/privacy")}
      >
        Privacy Policy
      </button>
    </>
  );
}

/** Update notes, terms and privacy, wherever the app describes itself. */
export function AppLinks({ onNotes }: { onNotes?: () => void }) {
  return (
    <div className="legal-links">
      <button
        type="button"
        className="text-link"
        onClick={() => {
          onNotes?.();
          showUpdateNotes();
        }}
      >
        Update notes
      </button>
      <LegalLinks />
    </div>
  );
}
