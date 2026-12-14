"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Splitter, useStoredNumber } from "./Splitter";

/** Content width from which Agent Flow and Agent Timeline sit side by side. */
const WIDE_PX = 1480;
const SPLIT_DEFAULT = 0.6;

const WideContext = createContext(false);
/** True when the flow graph should fill its column's height (side-by-side layout). */
export const useWideLayout = () => useContext(WideContext);

/**
 * Session detail layout. Narrow: flow, ledger, timeline stacked. Wide: flow and
 * timeline side by side (resizable, remembered), ledger below in more columns.
 */
export function DetailLayout({ flow, ledger, timeline }: { flow: React.ReactNode; ledger: React.ReactNode; timeline: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [split, setSplit] = useStoredNumber("agent-dashboard.split", SPLIT_DEFAULT, 0.35, 0.78);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const wide = width >= WIDE_PX;

  // One element tree for both layouts (only the grid changes), so the graph never remounts.
  return (
    <div
      ref={ref}
      className="grid gap-y-6"
      style={
        wide
          ? {
              gridTemplateColumns: `minmax(0, ${split}fr) 0.75rem minmax(0, ${1 - split}fr)`,
              gridTemplateAreas: '"flow split timeline" "ledger ledger ledger"',
              gridTemplateRows: "max(560px, calc(100vh - 10rem)) auto",
            }
          : { gridTemplateColumns: "minmax(0, 1fr)", gridTemplateAreas: '"flow" "ledger" "timeline"' }
      }
    >
      <WideContext value={wide}>
        <div className={wide ? "flex min-h-0 flex-col" : ""} style={{ gridArea: "flow" }}>
          {flow}
        </div>
      </WideContext>
      {wide && (
        <div style={{ gridArea: "split" }} className="h-full">
        <Splitter
          label="Width of Agent Flow and Agent Timeline"
          value={split}
          min={0.35}
          max={0.78}
          step={0.02}
          valueText={`Graph ${Math.round(split * 100)} %`}
          onChange={(v) => setSplit(v)}
          onReset={() => setSplit(null)}
          toValue={(start, dx) => start + dx / Math.max(1, width)}
          className="h-full cursor-col-resize"
        />
        </div>
      )}
      <div style={{ gridArea: "ledger" }}>{ledger}</div>
      <div
        className={wide ? "min-h-0 overflow-y-auto overscroll-contain pr-1" : ""}
        style={{ gridArea: "timeline" }}
        data-timeline-column={wide ? "" : undefined}
      >
        {timeline}
      </div>
    </div>
  );
}
