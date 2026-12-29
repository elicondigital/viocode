import { useEffect, useState } from "react";
import { api, type AuthSessionInfo, type AuthStatus } from "../api";

export function LoginView({
  onAuthed,
  onCancel,
  initialMode = "login",
}: {
  onAuthed: (session: AuthSessionInfo) => void;
  onCancel?: () => void;
  initialMode?: "login" | "register";
}) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [allowSignup, setAllowSignup] = useState(true);

  useEffect(() => {
    void api<AuthStatus>("/api/auth/status")
      .then((status) => {
        setAllowSignup(status.allowSignup);
        if (!status.allowSignup) setMode("login");
      })
      .catch(() => undefined);
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const session =
        mode === "login"
          ? await api<AuthSessionInfo>("/api/auth/login", {
              method: "POST",
              body: JSON.stringify({ email, password }),
            })
          : await api<AuthSessionInfo>("/api/auth/register", {
              method: "POST",
              body: JSON.stringify({ email, password, displayName }),
            });
      onAuthed(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-stage">
      <form
        className="w-full max-w-sm rounded-lg border border-line bg-panel p-6"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="mb-4 flex items-center gap-2">
          <span className="inline-block h-3 w-3 rotate-45 bg-signal" aria-hidden="true" />
          <div>
            <div className="text-sm font-semibold">Viocode</div>
            <div className="font-mono text-[11px] text-muted">{mode === "login" ? "Sign in" : "Create an account"}</div>
          </div>
        </div>
        {mode === "register" ? (
          <label className="mb-3 block text-xs text-muted">
            Display name
            <input
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
              required
            />
          </label>
        ) : null}
        <label className="mb-3 block text-xs text-muted">
          Email
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
            required
          />
        </label>
        <label className="mb-4 block text-xs text-muted">
          Password
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
            required
            minLength={mode === "register" ? 8 : 1}
          />
        </label>
        {error ? <p className="mb-3 text-sm text-deny">{error}</p> : null}
        <button type="submit" disabled={busy} className="w-full rounded bg-signal px-3 py-2 text-sm font-medium text-ink disabled:opacity-50">
          {mode === "login" ? "Sign in" : "Register"}
        </button>
        {allowSignup ? (
          <button
            type="button"
            className="mt-3 w-full text-xs text-muted hover:text-paper"
            onClick={() => {
              setError(null);
              const next = mode === "login" ? "register" : "login";
              setMode(next);
              window.history.replaceState({}, "", next === "register" ? "/signup" : "/login");
            }}
          >
            {mode === "login" ? "Need an account? Register" : "Already have an account? Sign in"}
          </button>
        ) : (
          <p className="mt-3 text-center text-xs text-muted">Public sign-up is closed. Ask a workspace owner for an invite.</p>
        )}
        {onCancel ? (
          <button type="button" className="mt-2 w-full text-xs text-muted hover:text-paper" onClick={onCancel}>
            Back to workspace
          </button>
        ) : null}
      </form>
    </div>
  );
}
