"use client";

import { useEffect, useId, useState } from "react";

// Mermaid derives colours from hex values only, so the palette from globals.css is repeated here.
const ink = { void: "#07090d", 900: "#0c1017", 850: "#121721", 800: "#1a2130", 700: "#263044", 400: "#8a97ad", 300: "#b4bfd0", 100: "#e7ecf3" };
const signal = "#c6f432";
const gold = "#ffc53d";

let ready: Promise<typeof import("mermaid").default> | undefined;
function loadMermaid() {
  return (ready ??= import("mermaid").then(({ default: m }) => {
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: "var(--font-plex), ui-sans-serif, sans-serif",
      themeVariables: {
        darkMode: true,
        fontSize: "15px",
        background: ink[900],
        textColor: ink[100],
        // flowchart
        primaryColor: ink[800],
        primaryTextColor: ink[100],
        primaryBorderColor: signal,
        secondaryColor: "#2a2412",
        secondaryTextColor: ink[100],
        secondaryBorderColor: gold,
        tertiaryColor: ink[850],
        tertiaryTextColor: ink[100],
        tertiaryBorderColor: ink[400],
        mainBkg: ink[800],
        nodeBorder: signal,
        nodeTextColor: ink[100],
        lineColor: ink[300],
        edgeLabelBackground: ink[850],
        clusterBkg: ink[850],
        clusterBorder: ink[700],
        titleColor: ink[100],
        // sequence diagrams
        actorBkg: ink[800],
        actorBorder: signal,
        actorTextColor: ink[100],
        actorLineColor: ink[400],
        signalColor: ink[300],
        signalTextColor: ink[100],
        labelBoxBkgColor: ink[800],
        labelBoxBorderColor: gold,
        labelTextColor: ink[100],
        loopTextColor: ink[100],
        noteBkgColor: "#2a2412",
        noteBorderColor: gold,
        noteTextColor: ink[100],
        activationBkgColor: ink[700],
        activationBorderColor: signal,
        sequenceNumberColor: ink.void,
      },
    });
    return m;
  }));
}

/** Renders a fenced `mermaid` block client-side; falls back to the source if it fails to parse. */
export function Mermaid({ code }: { code: string }) {
  const id = "mmd" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [svg, setSvg] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    loadMermaid()
      .then((m) => m.render(id, code))
      .then((r) => live && setSvg(r.svg))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [id, code]);

  const frame = "my-6 rounded-xl border border-ink-700 bg-ink-900 p-4 sm:p-6";
  if (failed) return <pre className={`${frame} overflow-x-auto font-mono text-sm text-ink-400`}>{code}</pre>;
  if (!svg)
    return (
      <div className={`${frame} relative h-48 overflow-hidden`} role="status" aria-label="Loading diagram">
        <div className="scan absolute inset-x-0 top-0 h-0.5 overflow-hidden" />
      </div>
    );
  // svg comes from mermaid with securityLevel "strict" (sanitized).
  return (
    <div
      className={`${frame} flex justify-center overflow-x-auto bg-[radial-gradient(circle_at_1px_1px,var(--ink-800)_1px,transparent_0)] bg-[size:20px_20px]`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
