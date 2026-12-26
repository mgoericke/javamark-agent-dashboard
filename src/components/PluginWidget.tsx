"use client";

import { useEffect, useRef, useState } from "react";

export const MARKETPLACE = "https://plugins.jetbrains.com/plugin/37593-agent-sandbox";
const origin = "https://plugins.jetbrains.com";

/**
 * JetBrains' install button. mp-widget.js would only add this frame, but with access to
 * the dashboard and its API. So the frame is embedded directly: its own origin keeps it out.
 */
export function PluginWidget({ hidden }: { hidden: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<"waiting" | "link" | "ide">("waiting");
  useEffect(() => {
    function receive({ source, origin: from, data }: MessageEvent) {
      if (from !== origin || !frame.current || source !== frame.current.contentWindow) return;
      // Sent once the button is drawn. With a running IDE the button installs the plugin itself.
      if (data?.type === "marketplace/post_ide") setState(data.payload ? "ide" : "link");
      else if (data?.type === "marketplace/post_plugin") setState((s) => (s === "waiting" ? "link" : s));
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (
    <section className="sb-panel sb-plugin" hidden={hidden} aria-labelledby="sb-plugin-title">
      <div>
        <h2 id="sb-plugin-title">Agent Sandbox for IntelliJ</h2>
        <p>Start sandboxes from your IDE and give agents filtered access to it. The button is loaded from JetBrains.</p>
      </div>
      <div className="sb-widget" data-state={state}>
        <iframe
          ref={frame}
          src={`${origin}/embeddable/install/37593`}
          title="Install Agent Sandbox from JetBrains Marketplace"
          sandbox="allow-scripts allow-same-origin allow-popups"
          referrerPolicy="no-referrer"
          tabIndex={state === "ide" ? undefined : -1}
          aria-hidden={state !== "ide"}
        />
        {state !== "ide" && (
          <a href={MARKETPLACE} target="_blank" rel="noopener noreferrer">
            <span>Get from Marketplace ↗</span>
          </a>
        )}
      </div>
    </section>
  );
}
