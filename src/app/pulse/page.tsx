import type { Metadata } from "next";
import { Suspense } from "react";
import { PulseScreen } from "@/components/pulse/PulseScreen";

export const metadata: Metadata = {
  title: "Agent Pulse · javamark agent dashboard",
  description: "Second-screen view of your coding agents: live sessions as glowing cores, files in orbit, tests and health at a glance.",
};

type SearchParams = PageProps<"/pulse">["searchParams"];

async function Pulse({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const str = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);
  return <PulseScreen project={str(sp.project)} pinned={str(sp.s)} />;
}

/** `/pulse?project=<path|name|all>&s=<session id>` */
export default function PulsePage({ searchParams }: PageProps<"/pulse">) {
  return (
    <Suspense fallback={<div className="h-screen w-screen bg-[#05050a]" />}>
      <Pulse searchParams={searchParams} />
    </Suspense>
  );
}
