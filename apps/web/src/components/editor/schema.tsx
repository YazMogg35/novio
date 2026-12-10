import { codeBlockOptions } from '@blocknote/code-block';
import {
  BlockNoteSchema,
  createCodeBlockSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultProps,
} from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { createContext, use } from 'react';
import i18n from '@/i18n';
import { toast } from 'sonner';
import { Link } from 'react-router';
import { canonicalCodeLanguage, type PageSummary } from '@novio/shared';
import { PageIcon } from '@/components/page-icon';
import { createDrawio } from './drawio-block';

/** Resolves page links rendered inside the editor (app pages, or public pages of a shared tree). */
export interface PageLinkContextValue {
  /** Current title / icon of a page, when known. */
  pageInfo: (pageId: string) => Pick<PageSummary, 'title' | 'icon'> | undefined;
  /** Link target, or null when the page is not reachable (deleted, not shared…). */
  hrefFor: (pageId: string) => string | null;
}
export const PageLinkContext = createContext<PageLinkContextValue | null>(null);

export const CALLOUT_EMOJIS = ['💡', '⚠️', '✅', '❗', 'ℹ️', '📌', '🔥', '❓'];

/** Notion-like callout: an emoji (click to change) next to rich text, on a tinted background. */
export const createCallout = createReactBlockSpec(
  {
    type: 'callout',
    propSchema: {
      textAlignment: defaultProps.textAlignment,
      textColor: defaultProps.textColor,
      backgroundColor: { default: 'gray' as const },
      emoji: { default: '💡' },
    },
    content: 'inline',
  },
  {
    render: ({ block, editor, contentRef }) => {
      const next = () => {
        const i = CALLOUT_EMOJIS.indexOf(block.props.emoji);
        editor.updateBlock(block, {
          props: { emoji: CALLOUT_EMOJIS[(i + 1) % CALLOUT_EMOJIS.length] },
        });
      };
      return (
        <div className="novio-callout" data-background-color={block.props.backgroundColor}>
          <button
            type="button"
            contentEditable={false}
            className="novio-callout-emoji"
            onClick={next}
            aria-label={i18n.t('common.changeIcon')}
            disabled={!editor.isEditable}
          >
            {block.props.emoji}
          </button>
          <div className="novio-callout-content" ref={contentRef} />
        </div>
      );
    },
    toExternalHTML: ({ block, contentRef }) => (
      <blockquote data-callout={block.props.emoji}>
        {block.props.emoji} <span ref={contentRef} />
      </blockquote>
    ),
  },
);

function PageMentionView({ pageId, title }: { pageId: string; title: string }) {
  const ctx = use(PageLinkContext);
  const page = ctx?.pageInfo(pageId);
  const href = ctx?.hrefFor(pageId) ?? null;
  const label = page ? page.title || 'Sans titre' : title || 'Page introuvable';
  const content = (
    <>
      <PageIcon icon={page?.icon ?? null} className="size-4 text-[0.95em]" />
      <span className="novio-mention-title">{label}</span>
    </>
  );
  if (!href) {
    return <span className="novio-mention novio-mention-missing">{content}</span>;
  }
  return (
    <Link to={href} className="novio-mention" contentEditable={false}>
      {content}
    </Link>
  );
}

/** Inline link to another page; `title` is a snapshot used for search and when the page is gone. */
export const pageMention = createReactInlineContentSpec(
  {
    type: 'pageMention',
    propSchema: { pageId: { default: '' }, title: { default: '' } },
    content: 'none',
  },
  {
    render: ({ inlineContent }) => (
      <PageMentionView pageId={inlineContent.props.pageId} title={inlineContent.props.title} />
    ),
  },
);

/** @mention of a workspace member; the server notifies them when the page is saved. */
export const userMention = createReactInlineContentSpec(
  {
    type: 'userMention',
    propSchema: { userId: { default: '' }, name: { default: '' } },
    content: 'none',
  },
  {
    render: ({ inlineContent }) => (
      <span className="novio-user-mention" data-user-id={inlineContent.props.userId}>
        @{inlineContent.props.name}
      </span>
    ),
  },
);

type CodeBlockRender = NonNullable<
  ReturnType<typeof createCodeBlockSpec>['implementation']['render']
>;

/** Code block whose language is always a key of the selector (`ts` → `typescript`): BlockNote
 * keeps the name found in Markdown / pasted HTML, and its selector throws on aliases. */
function codeBlock() {
  const spec = createCodeBlockSpec(codeBlockOptions);
  const languages = codeBlockOptions.supportedLanguages ?? {};
  const { parse } = spec.implementation;
  const render = spec.implementation.render as CodeBlockRender;
  return {
    ...spec,
    implementation: {
      ...spec.implementation,
      parse: (el: HTMLElement) => {
        const props = parse?.(el);
        return (
          props && {
            ...props,
            // A fence without language is plain text (not the editor's default, JavaScript).
            language: canonicalCodeLanguage(props.language, languages, props.language ?? 'text'),
          }
        );
      },
      render(
        this: ThisParameterType<CodeBlockRender>,
        block: Parameters<CodeBlockRender>[0],
        editor: Parameters<CodeBlockRender>[1],
      ) {
        const language = canonicalCodeLanguage(block.props.language, languages, 'text');
        const rendered = render.call(
          this,
          { ...block, props: { ...block.props, language } },
          editor,
        );
        addCopyButton(rendered);
        return rendered;
      },
    },
  } as typeof spec;
}

const COPY_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

/** "Copy" button of code blocks, also in read-only and public pages. */
function addCopyButton(rendered: ReturnType<CodeBlockRender>) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'novio-code-copy';
  button.contentEditable = 'false';
  button.title = i18n.t('editor.copyCode');
  button.setAttribute('aria-label', i18n.t('editor.copyCode'));
  button.innerHTML = COPY_ICON;
  // Keeps the cursor where it is; the feedback is a toast, the block's DOM is left untouched
  // (ProseMirror would redraw the node on a mutation).
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', () => {
    const code = rendered.contentDOM?.textContent ?? '';
    navigator.clipboard.writeText(code).then(
      () => toast.success(i18n.t('editor.codeCopied')),
      () => toast.error(i18n.t('editor.codeCopyFailed')),
    );
  });
  rendered.dom.appendChild(button);
}

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: codeBlock(),
    callout: createCallout(),
    drawio: createDrawio(),
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, pageMention, userMention },
});

export type NovioEditor = typeof schema.BlockNoteEditor;
