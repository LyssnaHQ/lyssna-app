import { Play, X } from "lucide-react";
import { endWrapped, useWrappedLeft } from "./wrapped-session";

export function WrappedResume({
  account,
  onResume,
}: {
  account?: string;
  onResume: () => void;
}) {
  if (!useWrappedLeft(account)) return null;
  return (
    <div className="wrapped-resume" role="group" aria-label="Your Wrapped">
      <button onClick={onResume}>
        <Play size={14} fill="currentColor" aria-hidden />
        <span>Resume Wrapped</span>
      </button>
      <button
        className="end"
        aria-label="Close Wrapped"
        title="Close Wrapped"
        onClick={endWrapped}
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}
