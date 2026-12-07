import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Mermaid } from "./Mermaid";

const prose =
  "max-w-none leading-7 text-zinc-300 " +
  "[&_h2]:mt-10 [&_h2]:mb-4 [&_h2]:border-b [&_h2]:border-zinc-800 [&_h2]:pb-2 [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:text-zinc-50 " +
  "[&_h3]:mt-8 [&_h3]:mb-3 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-zinc-100 " +
  "[&_p]:my-4 [&_strong]:text-zinc-100 [&_a]:text-violet-400 [&_a]:underline hover:[&_a]:text-violet-300 " +
  "[&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 " +
  "[&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-violet-500 [&_blockquote]:bg-violet-500/5 [&_blockquote]:px-4 [&_blockquote]:py-1 " +
  "[&_table]:my-6 [&_table]:block [&_table]:overflow-x-auto [&_table]:text-sm [&_th]:border [&_th]:border-zinc-700 [&_th]:bg-zinc-900 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left " +
  "[&_td]:border [&_td]:border-zinc-800 [&_td]:px-3 [&_td]:py-2 [&_td]:align-top " +
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-zinc-800 [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-[0.9em] [&_:not(pre)>code]:text-amber-200 " +
  "[&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-zinc-800 [&_pre]:bg-zinc-900 [&_pre]:p-4 [&_pre]:text-sm " +
  "[&_hr]:my-8 [&_hr]:border-zinc-800 [&_img]:mx-auto [&_img]:my-4 [&_img]:rounded-lg [&_em]:text-zinc-400";

/** Chapter/problem Markdown per "Chapter content format": GFM, no raw HTML, client-side Mermaid. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className={prose}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          pre({ node, children }) {
            const code = node?.children[0];
            const cls = code?.type === "element" ? code.properties.className : undefined;
            if (Array.isArray(cls) && cls.includes("language-mermaid") && code?.type === "element") {
              const text = code.children.map((c) => (c.type === "text" ? c.value : "")).join("");
              return <Mermaid code={text.trimEnd()} />;
            }
            return <pre>{children}</pre>;
          },
          a({ href = "", children }) {
            if (href.startsWith("/")) return <Link href={href}>{children}</Link>;
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          img({ src, alt }) {
            // Content assets are static files of unknown size; next/image would need dimensions.
            // eslint-disable-next-line @next/next/no-img-element
            return <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" />;
          },
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
