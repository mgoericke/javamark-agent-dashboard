import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "javamark agent dashboard",
  description: "What is my coding agent doing? Sessions, tokens, tools and replay for Claude Code, Codex and OpenCode.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased font-sans`}
    >
      <body className="h-full overflow-hidden">
        {/* Apply stored appearance before the dashboard paints. Pulse uses its own palette. */}
        <script dangerouslySetInnerHTML={{ __html: `
          try {
            if (location.pathname === "/") {
              const prefs = JSON.parse(localStorage.getItem("javamark.dashboard.preferences"));
              const data = document.documentElement.dataset;
              if (prefs?.light === true) data.theme = "light";
              if (prefs?.expanded === true) data.initialWide = "true";
              if (prefs?.list === false) data.initialHidden = "true";
            }
          } catch {}
        ` }} />
        {children}
      </body>
    </html>
  );
}
