import { Children, isValidElement, useMemo, useState, type ReactNode } from "react";
import hljs from "highlight.js";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { Icon } from "./icons";

const MENTION = /(@[A-Za-z][A-Za-z0-9_-]{0,63})/g;

export function MarkdownBody({
  body,
  muted = false,
  onCardLink,
}: {
  body: string;
  muted?: boolean;
  onCardLink?: (cardId: string) => void;
}) {
  return (
    <div className={`markdown-body ${muted ? "muted" : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          a: ({ href, children }) => {
            const cardId = cardIdFromHref(href);
            if (cardId) {
              return (
                <button type="button" className="card-action-pill" onClick={() => onCardLink?.(cardId)}>
                  {children}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer" className="text-info underline decoration-info/40 underline-offset-2">
                {children}
              </a>
            );
          },
          p: ({ children }) => <p className="my-1.5 whitespace-pre-wrap">{withMentions(children)}</p>,
          li: ({ children }) => <li className="my-0.5">{withMentions(children)}</li>,
          h1: ({ children }) => <h1 className="mt-3 mb-1 text-lg font-semibold">{withMentions(children)}</h1>,
          h2: ({ children }) => <h2 className="mt-3 mb-1 text-base font-semibold">{withMentions(children)}</h2>,
          h3: ({ children }) => <h3 className="mt-2 mb-1 text-sm font-semibold">{withMentions(children)}</h3>,
          blockquote: ({ children }) => <blockquote className="my-2 border-l-2 border-line pl-3 text-muted">{children}</blockquote>,
          ul: ({ children }) => <ul className="my-1.5 list-disc pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="my-1.5 list-decimal pl-5">{children}</ol>,
          table: ({ children }) => (
            <div className="my-2 overflow-auto rounded border border-line">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => <th className="border-b border-line bg-panel-2 px-2 py-1 font-medium">{children}</th>,
          td: ({ children }) => <td className="border-b border-line px-2 py-1">{children}</td>,
          hr: () => <hr className="my-3 border-line" />,
          input: ({ checked }) => <input type="checkbox" checked={Boolean(checked)} readOnly className="mr-1 accent-signal" />,
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const text = String(children).replace(/\n$/, "");
            const language = /language-([\w.:/-]+)/.exec(className ?? "")?.[1];
            const block = Boolean(language) || text.includes("\n");
            if (!block) {
              return <code className="rounded bg-panel-2 px-1 py-0.5 font-mono text-[12px] text-signal">{text}</code>;
            }
            const filename = language && /[./]/.test(language) ? language : null;
            const lang = filename ? languageFromName(filename) : language ?? "text";
            return <CodeBlock language={lang} filename={filename} code={text} />;
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}

function CodeBlock({ language, filename, code }: { language: string; filename: string | null; code: string }) {
  const [copied, setCopied] = useState(false);
  const html = useMemo(() => {
    try {
      if (language !== "text" && hljs.getLanguage(language)) {
        return hljs.highlight(code, { language }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return escapeHtml(code);
    }
  }, [code, language]);

  return (
    <div className="snippet">
      <div className="snippethead">
        <span>
          <Icon name="code" size={12} />
          {filename ?? language}
        </span>
        <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
          {prettyLang(language)}
          <button
            type="button"
            aria-label="Copy code"
            style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}
            onClick={() => {
              void navigator.clipboard.writeText(code).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1200);
              });
            }}
          >
            {copied ? "Copied" : <Icon name="copy" size={11} />}
          </button>
        </span>
      </div>
      <pre>
        <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

function withMentions(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") return splitMentions(child);
    if (isValidElement(child)) return child;
    return child;
  });
}

function splitMentions(text: string): ReactNode {
  const parts = text.split(MENTION);
  return parts.map((part, index) =>
    part.startsWith("@") ? (
      <span key={`${part}-${index}`} className="mention">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cardIdFromHref(href: string | undefined): string | null {
  if (!href) return null;
  const match = /^(?:viocode:\/\/card\/|#card\/)([A-Za-z0-9_]+)$/.exec(href);
  return match?.[1] ?? null;
}

function languageFromName(name: string): string {
  if (name.endsWith(".ts") || name.endsWith(".tsx")) return "typescript";
  if (name.endsWith(".js") || name.endsWith(".jsx")) return "javascript";
  if (name.endsWith(".yml") || name.endsWith(".yaml")) return "yaml";
  if (name.endsWith(".json")) return "json";
  if (name.endsWith(".md")) return "markdown";
  return "text";
}

function prettyLang(language: string): string {
  if (language === "typescript" || language === "ts") return "TypeScript";
  if (language === "javascript" || language === "js") return "JavaScript";
  if (language === "yaml" || language === "yml") return "YAML";
  return language;
}
