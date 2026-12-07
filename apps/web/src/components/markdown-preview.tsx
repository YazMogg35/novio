import { Fragment, type ReactNode } from 'react';

type Inline = (text: string) => ReactNode[];

/** **bold**, *italic*, `code`; `extra` handles other tokens (citations…) in plain runs. */
export function renderInline(text: string, extra?: Inline): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return <strong key={i}>{renderInline(part.slice(2, -2), extra)}</strong>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2)
      return <em key={i}>{renderInline(part.slice(1, -1), extra)}</em>;
    return <Fragment key={i}>{extra ? extra(part) : part}</Fragment>;
  });
}

/**
 * Light Markdown rendering of AI output (headings, lists, quotes, emphasis): enough to read a
 * streamed answer, which is inserted in the document by the editor's own Markdown parser.
 */
export function MarkdownPreview({ text, inline }: { text: string; inline?: Inline }) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (!para.length) return;
    const content = para;
    blocks.push(
      <p key={blocks.length}>
        {content.map((line, j) => (
          <Fragment key={j}>
            {renderInline(line, inline)}
            {j < content.length - 1 && <br />}
          </Fragment>
        ))}
      </p>,
    );
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const { ordered, items } = list;
    const Tag = ordered ? 'ol' : 'ul';
    blocks.push(
      <Tag key={blocks.length} className={ordered ? 'list-decimal pl-5' : 'list-disc pl-5'}>
        {items.map((item, j) => (
          <li key={j}>{renderInline(item, inline)}</li>
        ))}
      </Tag>,
    );
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      const level = heading[1]!.length;
      blocks.push(
        <p
          key={blocks.length}
          className={level <= 2 ? 'text-base font-semibold' : 'font-semibold'}
          role="heading"
          aria-level={level}
        >
          {renderInline(heading[2]!, inline)}
        </p>,
      );
    } else if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered && !bullet);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else if (/^>\s?/.test(line)) {
      flushPara();
      flushList();
      blocks.push(
        <blockquote key={blocks.length} className="border-l-2 pl-3 text-muted-foreground">
          {renderInline(line.replace(/^>\s?/, ''), inline)}
        </blockquote>,
      );
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <div className="space-y-2 leading-relaxed">{blocks}</div>;
}
