import { parse as parseYaml } from 'yaml';
import type { ImportResolver } from './import-plan';
import { getConverter } from './schema';

/* Conversion of one imported Markdown file into editor blocks (links, images, wikilinks). */

type Json = Record<string, unknown>;
// Blocks are plain JSON here: we rewrite them before handing them to the editor.
type Block = Json & { type: string; props?: Json; content?: unknown; children?: Block[] };
type Inline = Json & { type: string };

export interface FileContext {
  /** Path of the Markdown file being converted. */
  from: string;
  resolver: ImportResolver;
  /** Page id + title for a planned page key (pages are created before contents). */
  page(key: string): { id: string; title: string } | undefined;
  /** Uploads (once) an attachment of the archive and returns its file id. */
  upload(path: string): Promise<{ id: string; name: string; isImage: boolean }>;
  warn(message: string): void;
}

// Markers survive the Markdown parser, which drops links with unknown URL schemes:
// an anchor for wikilinks and a relative path for embedded attachments.
const WIKI = '#__novio_wiki__';
const ASSET = '__novio_asset__/';
const FENCE = /^(```|~~~)/;

export function splitFrontmatter(markdown: string): { data: Json | null; body: string } {
  const text = markdown.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!match) return { data: null, body: text };
  try {
    const parsed: unknown = parseYaml(match[1]!);
    const data =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (JSON.parse(JSON.stringify(parsed)) as Json)
        : null;
    return { data, body: text.slice(match[0].length) };
  } catch {
    return { data: null, body: text };
  }
}

/** Rewrites Obsidian syntax outside fenced code blocks: `![[file]]` and `[[Note|alias]]`. */
export function preprocessWikilinks(body: string): string {
  let inFence = false;
  return body
    .split('\n')
    .map((line) => {
      if (FENCE.test(line.trim())) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line
        .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_m, target: string) => {
          const t = target.trim();
          return /\.(md|markdown)$/i.test(t) || !/\.[a-z0-9]{2,5}$/i.test(t)
            ? `[${t}](${WIKI}${encodeURIComponent(t)})` // embedded note: link to it
            : `![${t}](${ASSET}${encodeURIComponent(t)})`;
        })
        .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => {
          const label = (alias ?? target.split('#')[0]!).trim() || target.trim();
          return `[${label.replace(/[[\]]/g, '')}](${WIKI}${encodeURIComponent(target.trim())})`;
        });
    })
    .join('\n');
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((n: Inline) => (typeof n.text === 'string' ? n.text : textOf(n.content))).join('')
    : '';

/** Converts a Markdown file to editor blocks, resolving links and uploading referenced files. */
export async function markdownToBlocks(
  body: string,
  title: string,
  ctx: FileContext,
): Promise<Block[]> {
  const parsed = (await getConverter().tryParseMarkdownToBlocks(
    preprocessWikilinks(body),
  )) as unknown as Block[];
  // Notion exports start with "# <title>": the page already has it.
  const first = parsed[0];
  if (
    first?.type === 'heading' &&
    (first.props?.level ?? 1) === 1 &&
    textOf(first.content).trim().toLowerCase() === title.trim().toLowerCase()
  ) {
    parsed.shift();
  }
  return transformBlocks(parsed, ctx);
}

async function transformBlocks(blocks: Block[], ctx: FileContext): Promise<Block[]> {
  const out: Block[] = [];
  for (const block of blocks) {
    const children = block.children?.length
      ? await transformBlocks(block.children, ctx)
      : block.children;
    if (
      block.type === 'image' ||
      block.type === 'video' ||
      block.type === 'audio' ||
      block.type === 'file'
    ) {
      out.push(await transformMediaBlock({ ...block, children }, ctx));
      continue;
    }
    // A paragraph made of a single link to an attachment becomes a file block.
    if (block.type === 'paragraph' && Array.isArray(block.content) && block.content.length === 1) {
      const only = block.content[0] as Inline;
      if (only.type === 'link' && typeof only.href === 'string') {
        const asset = attachmentRef(only.href, ctx);
        if (asset) {
          try {
            const file = await ctx.upload(asset);
            out.push({
              type: file.isImage ? 'image' : 'file',
              props: { url: `/api/files/${file.id}`, name: file.name },
              children,
            });
            continue;
          } catch (err) {
            ctx.warn(`Pièce jointe « ${asset} » : ${(err as Error).message}`);
          }
        }
      }
    }
    out.push({ ...block, content: await transformContent(block.content, ctx), children });
  }
  return out;
}

/** Relative reference to a non-Markdown file of the archive, if any. */
function attachmentRef(href: string, ctx: FileContext): string | null {
  if (href.startsWith(ASSET))
    return ctx.resolver.assetFor(ctx.from, decodeURIComponent(href.slice(ASSET.length)));
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || /\.(md|markdown)(#.*)?$/i.test(href)) return null;
  return ctx.resolver.assetFor(ctx.from, href);
}

async function transformMediaBlock(block: Block, ctx: FileContext): Promise<Block> {
  const url = typeof block.props?.url === 'string' ? block.props.url : '';
  if (!url || /^(https?:|data:)/i.test(url) || url.startsWith('/api/files/')) return block;
  const asset = attachmentRef(url, ctx);
  if (!asset) {
    ctx.warn(`Fichier introuvable dans l'import : « ${decodeSafe(url.replace(ASSET, ''))} »`);
    return {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: `[fichier manquant : ${decodeSafe(url.replace(ASSET, ''))}]`,
          styles: { italic: true },
        },
      ],
      children: block.children,
    };
  }
  const file = await ctx.upload(asset);
  return {
    ...block,
    props: { ...block.props, url: `/api/files/${file.id}`, name: block.props?.name || file.name },
  };
}

const decodeSafe = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

async function transformContent(content: unknown, ctx: FileContext): Promise<unknown> {
  if (Array.isArray(content)) return transformInline(content as Inline[], ctx);
  if (content && typeof content === 'object' && (content as Json).type === 'tableContent') {
    const table = content as Json & { rows: { cells: unknown[] }[] };
    const rows = [];
    for (const row of table.rows) {
      const cells = [];
      for (const cell of row.cells) {
        if (Array.isArray(cell)) cells.push(await transformInline(cell as Inline[], ctx));
        else if (cell && typeof cell === 'object') {
          const c = cell as Json;
          cells.push({ ...c, content: await transformInline((c.content as Inline[]) ?? [], ctx) });
        } else cells.push(cell);
      }
      rows.push({ ...row, cells });
    }
    return { ...table, rows };
  }
  return content;
}

async function transformInline(nodes: Inline[], ctx: FileContext): Promise<Inline[]> {
  const out: Inline[] = [];
  for (const node of nodes) {
    if (node.type !== 'link' || typeof node.href !== 'string') {
      out.push(node);
      continue;
    }
    const href = node.href;
    const pageKey = href.startsWith(WIKI)
      ? ctx.resolver.pageForWikilink(decodeURIComponent(href.slice(WIKI.length)))
      : ctx.resolver.pageForLink(ctx.from, href);
    const page = pageKey ? ctx.page(pageKey) : undefined;
    if (page) {
      out.push({ type: 'pageMention', props: { pageId: page.id, title: page.title } });
      continue;
    }
    if (href.startsWith(WIKI)) {
      ctx.warn(
        `Lien vers une note absente de l'import : [[${decodeURIComponent(href.slice(WIKI.length))}]]`,
      );
      out.push(...((node.content as Inline[]) ?? []));
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) {
      out.push(node); // external link or anchor: keep
      continue;
    }
    const asset = attachmentRef(href, ctx);
    if (asset)
      ctx.warn(
        `Lien vers « ${asset} » remplacé par son texte (pièce jointe au milieu d'un paragraphe)`,
      );
    else ctx.warn(`Lien relatif non résolu : « ${decodeSafe(href)} »`);
    out.push(...((node.content as Inline[]) ?? []));
  }
  return out;
}
