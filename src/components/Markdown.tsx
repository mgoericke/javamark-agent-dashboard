import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const heading = "font-semibold text-zinc-100";
const COMPONENTS: Components = {
  h1: ({ children }) => <p className={`${heading} text-base`}>{children}</p>,
  h2: ({ children }) => <p className={`${heading} text-base`}>{children}</p>,
  h3: ({ children }) => <p className={heading}>{children}</p>,
  h4: ({ children }) => <p className={heading}>{children}</p>,
  h5: ({ children }) => <p className={heading}>{children}</p>,
  h6: ({ children }) => <p className={heading}>{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-zinc-100">{children}</strong>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5 marker:text-zinc-500">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-5 marker:text-zinc-400">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => <blockquote className="space-y-2 border-l-2 border-zinc-700 pl-3 text-zinc-400">{children}</blockquote>,
  hr: () => <hr className="border-zinc-800" />,
  code: ({ children }) => <code className="break-words rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[0.85em] text-zinc-200">{children}</code>,
  pre: ({ children }) => (
    <pre className="max-h-80 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-zinc-300 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-xs">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="border-collapse text-left">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-zinc-800 px-2 py-1 font-semibold text-zinc-200">{children}</th>,
  td: ({ children }) => <td className="border border-zinc-800 px-2 py-1 align-top">{children}</td>,
  // Agents link files relative to the project; those links lead nowhere in the dashboard.
  a: ({ href, children }) =>
    href && /^https?:\/\//.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer" className="text-violet-300 underline decoration-violet-500/40 underline-offset-4 hover:decoration-violet-300">
        {children}
      </a>
    ) : (
      <span className="text-zinc-100" title={href}>
        {children}
      </span>
    ),
  // Never load images from a transcript: that would contact other servers.
  img: ({ alt, src }) => <span className="text-zinc-400">[image: {alt || (typeof src === "string" ? src : "")}]</span>,
};

/** Agent replies are Markdown. Raw HTML in them is not rendered. */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`space-y-2 break-words ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
