import type { SessionEvent } from "@/lib/schema";
import { clipText, fullTextRef } from "@/lib/fulltext-ref";
import { promptText } from "@/lib/prompt-text";
import { FullText } from "./FullText";

/** A prompt without its technical envelope; the original stays one click away. */
export function PromptText({
  e,
  sessionId,
  limit,
  className,
}: {
  e: Extract<SessionEvent, { kind: "user_prompt" }>;
  sessionId: string;
  limit: number;
  className: string;
}) {
  const source = { sessionId, event: fullTextRef(e, "text"), field: "text" as const };
  const readable = promptText(e.text);
  if (readable === e.text) return <FullText {...clipText(e.text, limit)} limit={limit} source={source} className={className} />;
  return (
    <div className="space-y-1.5">
      <FullText text={readable} limit={limit} className={className} />
      <details className="text-xs text-zinc-400">
        <summary className="cursor-pointer hover:text-zinc-200">Original message</summary>
        <div className="mt-1.5">
          <FullText
            {...clipText(e.text, limit)}
            limit={limit}
            source={source}
            as="pre"
            className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/40 p-3 font-mono text-xs text-zinc-400"
          />
        </div>
      </details>
    </div>
  );
}
