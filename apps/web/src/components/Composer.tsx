import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { mediaUrl, uploadFile, type MessageAttachment } from "../api";
import { Icon } from "./icons";

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov";

export function Composer({
  roomId,
  placeholder,
  submitLabel = "Send",
  hideMention = false,
  onSend,
}: {
  roomId: string;
  placeholder: string;
  submitLabel?: string;
  hideMention?: boolean;
  onSend: (body: string, attachmentIds: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<MessageAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);

  async function addFiles(files: FileList | File[]) {
    const list = [...files];
    if (list.length === 0) return;
    setError(null);
    try {
      const uploaded: MessageAttachment[] = [];
      for (const file of list) {
        const form = new FormData();
        form.set("roomId", roomId);
        form.set("file", file);
        uploaded.push(await uploadFile("/api/uploads", form));
      }
      setPending((current) => [...current, ...uploaded]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not upload the file");
    }
  }

  async function send() {
    const body = draft.trim();
    if (!body && pending.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onSend(body, pending.map((item) => item.id));
      setDraft("");
      setPending([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  function onDrop(event: DragEvent<HTMLFormElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) void addFiles(event.dataTransfer.files);
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  }

  return (
    <form
      className="composerwrap"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {error ? <p className="mb-2 text-xs text-deny">{error}</p> : null}
      {pending.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {pending.map((item) => (
            <div key={item.id} className="relative overflow-hidden rounded-lg border border-line bg-ink">
              {item.mimeType.startsWith("image/") ? (
                <img src={mediaUrl(item.url)} alt={item.filename} className="h-16 w-16 object-cover" />
              ) : (
                <div className="flex h-16 w-28 items-center justify-center px-2 font-mono text-[10px] text-muted">{item.filename}</div>
              )}
              <button
                type="button"
                aria-label={`Remove ${item.filename}`}
                className="absolute top-1 right-1 rounded bg-ink/80 px-1 text-[10px] text-paper"
                onClick={() => setPending((current) => current.filter((row) => row.id !== item.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="composer" style={dragging ? { borderColor: "#d6ff4a" } : undefined}>
        <textarea
          ref={area}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={2}
          placeholder={placeholder}
          aria-label="Message"
        />
        <div className="composerbar">
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(event) => {
              if (event.target.files) void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <button type="button" className="tool" onClick={() => fileInput.current?.click()} aria-label="Attach">
            <Icon name="paperclip" />
          </button>
          {hideMention ? null : (
          <button
            type="button"
            className="tool mentiontool"
            onClick={() => {
              setDraft((value) => `${value}${value && !value.endsWith(" ") ? " " : ""}@`);
              area.current?.focus();
            }}
          >
            <Icon name="at" />
            @mention
          </button>
          )}
          <button type="button" className="tool" onClick={() => fileInput.current?.click()} aria-label="Attach image">
            <Icon name="image" />
          </button>
          <button
            type="button"
            className="tool"
            aria-label="Insert code"
            onClick={() => {
              setDraft((value) => `${value}${value ? "\n" : ""}\`\`\`\n\n\`\`\``);
              area.current?.focus();
            }}
          >
            <Icon name="code" />
          </button>
          <button type="submit" disabled={busy} className="send">
            {submitLabel} <Icon name="send" size={13} />
          </button>
        </div>
      </div>
    </form>
  );
}
