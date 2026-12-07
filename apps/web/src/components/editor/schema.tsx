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
import { Link } from 'react-router';
import { canonicalCodeLanguage, type PageSummary } from '@novio/shared';
import { PageIcon } from '@/components/page-icon';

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
            language: canonicalCodeLanguage(props.language, languages, props.language),
          }
        );
      },
      render(
        this: ThisParameterType<CodeBlockRender>,
        block: Parameters<CodeBlockRender>[0],
        editor: Parameters<CodeBlockRender>[1],
      ) {
        const language = canonicalCodeLanguage(block.props.language, languages, 'text');
        return render.call(this, { ...block, props: { ...block.props, language } }, editor);
      },
    },
  } as typeof spec;
}

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: codeBlock(),
    callout: createCallout(),
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, pageMention, userMention },
});

export type NovioEditor = typeof schema.BlockNoteEditor;
