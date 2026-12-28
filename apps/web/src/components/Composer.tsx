import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { mediaUrl, uploadFile, type MessageAttachment } from "../api";

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.mov";

export function Composer({
  roomId,
  placeholder,
  submitLabel = "Send",
  onSend,
}: {
  roomId: string;
  placeholder: string;
  submitLabel?: string;
  onSend: (body: string, attachmentIds: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<MessageAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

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
      className={`border-t border-line p-3 ${dragging ? "bg-panel-2" : ""}`}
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
      <textarea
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
        className="w-full resize-none rounded-lg border border-line bg-ink px-3 py-2 text-sm outline-none focus:border-muted"
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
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
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="rounded-md border border-line px-2 py-1 text-xs text-muted hover:border-muted hover:text-paper"
          >
            Attach
          </button>
          <p className="hidden font-mono text-[11px] text-muted sm:block">Drop files or paste an image</p>
        </div>
        <button type="submit" disabled={busy} className="rounded-md bg-signal px-3 py-1.5 text-sm font-medium text-ink disabled:opacity-50">
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
