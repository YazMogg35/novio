import type { AiSource } from '@novio/shared';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { MarkdownPreview } from './markdown-preview';

/** Renders the answer (light Markdown) with [n] citations as links to the source pages. */
export function Answer({
  text,
  sources,
  workspaceId,
  onNavigate,
  openPage,
}: {
  text: string;
  sources: AiSource[];
  workspaceId: string;
  onNavigate: () => void;
  /** Opens a cited page (default: link in the current tab). */
  openPage?: (pageId: string) => void;
}) {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const citations = (run: string): ReactNode[] =>
    run.split(/(\[\d+\])/g).map((part, i) => {
      const cite = /^\[(\d+)\]$/.exec(part);
      const source = cite && byN.get(Number(cite[1]));
      return source ? (
        <Link
          key={i}
          to={`/w/${workspaceId}/p/${source.pageId}`}
          onClick={(e) => {
            if (openPage && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
              e.preventDefault();
              openPage(source.pageId);
            }
            onNavigate();
          }}
          className="mx-0.5 rounded bg-accent px-1 text-xs font-medium text-accent-foreground no-underline hover:underline"
          title={source.title}
        >
          {source.n}
        </Link>
      ) : (
        <Fragment key={i}>{part}</Fragment>
      );
    });
  return (
    <div className="text-sm" data-testid="ask-answer">
      <MarkdownPreview text={text} inline={citations} />
    </div>
  );
}
