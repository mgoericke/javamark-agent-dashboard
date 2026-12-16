import { toolName } from "@/lib/format";

/** Tool name with the MCP server, if any, quietly behind it. */
export function ToolName({ raw, className = "" }: { raw: string; className?: string }) {
  const { name, server } = toolName(raw);
  return (
    <span className={className} title={raw}>
      {name}
      {server && <span className="font-normal text-zinc-400"> · {server}</span>}
    </span>
  );
}

/** A path on one line; when space runs out it is cut at the front, so the file name stays readable. */
export function PathText({ path, className = "" }: { path: string; className?: string }) {
  return (
    <span dir="rtl" className={`truncate text-left ${className}`} title={path}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  );
}
