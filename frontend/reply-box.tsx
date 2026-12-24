import { SendHorizontal } from "lucide-react";
import { EmojiField } from "./emoji-field";
import { NOTE_LIMIT } from "./review-draft-storage";
import "./lyssna-sidebar.css";

/** One message to the other side. Enter sends, Shift+Enter starts a line. */
export function ReplyBox({
  label,
  placeholder,
  value,
  sending,
  onChange,
  onSend,
}: {
  label: string;
  placeholder: string;
  value: string;
  sending: boolean;
  onChange: (text: string) => void;
  onSend: () => void;
}) {
  return (
    <div className="reply-box">
      <EmojiField
        aria-label={label}
        placeholder={placeholder}
        rows={1}
        maxLength={NOTE_LIMIT}
        value={value}
        readOnly={sending}
        onText={onChange}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          onSend();
        }}
      />
      <button
        type="button"
        title="Send"
        aria-label="Send"
        aria-busy={sending}
        disabled={sending || !value.trim()}
        onClick={onSend}
      >
        <SendHorizontal size={16} />
      </button>
    </div>
  );
}
