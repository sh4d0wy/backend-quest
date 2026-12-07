"use client";

import { useEffect, useId, useState } from "react";

let ready: Promise<typeof import("mermaid").default> | undefined;
function loadMermaid() {
  return (ready ??= import("mermaid").then(({ default: m }) => {
    m.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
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

  if (failed)
    return <pre className="overflow-x-auto rounded-lg bg-zinc-900 p-4 text-sm text-zinc-400">{code}</pre>;
  if (!svg) return <div className="my-4 h-40 animate-pulse rounded-lg bg-zinc-900" aria-label="Loading diagram" />;
  // svg comes from mermaid with securityLevel "strict" (sanitized).
  return <div className="my-4 flex justify-center overflow-x-auto rounded-lg bg-zinc-900 p-4" dangerouslySetInnerHTML={{ __html: svg }} />;
}
