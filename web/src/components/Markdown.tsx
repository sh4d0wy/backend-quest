import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { chapterSlug, TermLink } from "./Glossary";
import { Mermaid } from "./Mermaid";

/** Chapter/problem Markdown per "Chapter content format": GFM, no raw HTML, client-side Mermaid.
 * `h3Level`: heading level announced for `###` when the text sits deeper in a page than a chapter does. */
export function Markdown({ children, h3Level }: { children: string; h3Level?: number }) {
  return (
    <div className="prose-quest">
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
          p({ node, children }) {
            // A paragraph that is only an *italic* line is a figure caption (contracts.md: one after each diagram).
            const kids = node?.children.filter((c) => !(c.type === "text" && !c.value.trim())) ?? [];
            const caption = kids.length === 1 && kids[0].type === "element" && kids[0].tagName === "em";
            return <p className={caption ? "caption" : undefined}>{children}</p>;
          },
          a({ href = "", children }) {
            const slug = chapterSlug(href); // chapter links open the glossary drawer (contracts.md)
            if (slug) return <TermLink slug={slug} href={href}>{children}</TermLink>;
            if (href.startsWith("/")) return <Link href={href}>{children}</Link>;
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          h3: ({ children }) => <h3 aria-level={h3Level}>{children}</h3>,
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
