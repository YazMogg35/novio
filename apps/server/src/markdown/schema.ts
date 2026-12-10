import { codeBlockOptions } from '@blocknote/code-block';
import {
  BlockNoteSchema,
  createBlockSpec,
  createCodeBlockSpec,
  createInlineContentSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultProps,
} from '@blocknote/core';
import { CommentsExtension, DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { getDocument } from '@blocknote/server-util/dom';
import { canonicalCodeLanguage, normalizeLineEndings } from '@novio/shared';
import * as Y from 'yjs';

/*
 * Server-side twin of the editor schema (apps/web/src/components/editor/schema.tsx).
 * Block / inline types and prop schemas MUST stay identical, otherwise documents written here
 * would not open correctly in the editor (and vice versa).
 */

/** jsdom document used by the headless editor and by the render functions below. */
const domDocument = getDocument();
const doc = () => domDocument;

const callout = createBlockSpec(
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
    render: (block) => {
      const dom = doc().createElement('blockquote');
      dom.setAttribute('data-callout', block.props.emoji);
      const contentDOM = doc().createElement('span');
      dom.append(`${block.props.emoji} `, contentDOM);
      return { dom, contentDOM };
    },
  },
);

/** draw.io diagram: a PNG holding the diagram itself (`url` = `/api/files/<id>`), shown as an image. */
const drawio = createBlockSpec(
  {
    type: 'drawio',
    propSchema: { url: { default: '' }, caption: { default: '' }, text: { default: '' } },
    content: 'none',
  },
  {
    render: (block) => {
      const dom = doc().createElement('img');
      dom.setAttribute('src', block.props.url);
      dom.setAttribute('alt', block.props.caption || 'Schéma draw.io');
      return { dom };
    },
  },
);

const pageMention = createInlineContentSpec(
  {
    type: 'pageMention',
    propSchema: { pageId: { default: '' }, title: { default: '' } },
    content: 'none',
  },
  {
    render: (ic) => {
      const dom = doc().createElement('a');
      dom.setAttribute('href', `novio-page:${ic.props.pageId}`);
      dom.textContent = ic.props.title;
      return { dom };
    },
  },
);

const userMention = createInlineContentSpec(
  {
    type: 'userMention',
    propSchema: { userId: { default: '' }, name: { default: '' } },
    content: 'none',
  },
  {
    render: (ic) => {
      const dom = doc().createElement('span');
      dom.textContent = `@${ic.props.name}`;
      return { dom };
    },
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
        return render.call(this, { ...block, props: { ...block.props, language } }, editor);
      },
    },
  } as typeof spec;
}

export const serverSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: codeBlock(),
    callout: callout(),
    drawio: drawio(),
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, pageMention, userMention },
});

export type ServerEditor = ServerBlockNoteEditor<
  typeof serverSchema.blockSchema,
  typeof serverSchema.inlineContentSchema,
  typeof serverSchema.styleSchema
>;

let editor: ServerEditor | null = null;

/** Headless editor used for Markdown ⇄ blocks ⇄ Yjs conversions (created once per process). */
export function getConverter(): ServerEditor {
  if (editor) return editor;
  editor = ServerBlockNoteEditor.create(
    {
      schema: serverSchema,
      // Understands the comment marks present in documents (threads themselves are not converted).
      extensions: [
        CommentsExtension({
          threadStore: new YjsThreadStore(
            'server',
            new Y.Doc().getMap('threads'),
            new DefaultThreadStoreAuth('server', 'comment'),
          ),
          resolveUsers: async (ids) => ids.map((id) => ({ id, username: '', avatarUrl: '' })),
        }),
      ],
    },
    domDocument,
  ) as ServerEditor;
  // Files and text from Windows end lines with CRLF: normalized for every caller (imports, API).
  const parse = editor.tryParseMarkdownToBlocks.bind(editor);
  editor.tryParseMarkdownToBlocks = (markdown: string) => parse(normalizeLineEndings(markdown));
  return editor;
}
