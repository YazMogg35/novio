import { SideMenuExtension } from '@blocknote/core/extensions';
import { createReactBlockSpec } from '@blocknote/react';
import { Shapes, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { useDrawioUrl } from '@/lib/drawio';
import { dataUrlBytes } from '@/lib/data-url';
import { diagramText } from '@/lib/drawio-text';

/**
 * draw.io diagram, as in BookStack: the page shows a PNG that also holds the diagram itself
 * (`xmlpng` export of draw.io), stored as a Novio file (`url` = `/api/files/<id>`). Clicking it
 * opens the draw.io editor (DRAWIO_URL, another origin) in a frame over the page; saving stores a
 * new PNG. One person edits a diagram at a time: the last save wins. Double-click opens it (a
 * single click selects it, a press and drag moves it like any other block).
 */
/**
 * Diagrams inserted on this screen, opened in draw.io at once. Never a diagram added by someone
 * else on the same page, nor an empty diagram found when opening a page.
 */
const justInserted = new Set<string>();
export const openWhenShown = (blockId: string) => justInserted.add(blockId);

export const createDrawio = createReactBlockSpec(
  {
    type: 'drawio',
    propSchema: { url: { default: '' }, caption: { default: '' }, text: { default: '' } },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <DrawioView
        blockId={block.id}
        url={block.props.url}
        caption={block.props.caption}
        editable={editor.isEditable}
        resolve={(url) => editor.resolveFileUrl?.(url) ?? Promise.resolve(url)}
        upload={async (file) => {
          const stored = await editor.uploadFile?.(file, block.id);
          if (typeof stored !== 'string') throw new Error('upload');
          return stored;
        }}
        onSaved={(url, text) => editor.updateBlock(block, { props: { url, text } })}
        // Selected, like an image: Delete / Backspace removes it, arrows move around it.
        onSelect={() => {
          editor.setTextCursorPosition(block);
          editor.focus();
        }}
        onDragStart={(event) => {
          // What the drag handle does (block selected, its content in the drag data), then the
          // move itself, which the editor otherwise prepares for drags that start outside it.
          editor.getExtension(SideMenuExtension)?.blockDragStart(event, block);
          const view = editor.prosemirrorView;
          if (view) view.dragging = { slice: view.state.selection.content(), move: true };
        }}
        onDragEnd={() => editor.getExtension(SideMenuExtension)?.blockDragEnd()}
      />
    ),
    toExternalHTML: ({ block }) => (
      <img src={block.props.url} alt={block.props.caption || i18n.t('editor.drawio')} />
    ),
  },
);

interface ViewProps {
  blockId: string;
  url: string;
  caption: string;
  editable: boolean;
  resolve: (url: string) => Promise<string>;
  upload: (file: File) => Promise<string>;
  /** New picture of the diagram, and its texts (search, AI). */
  onSaved: (url: string, text: string) => void;
  onSelect: () => void;
  /** Moves the block, as the drag handle next to it does. */
  onDragStart: (event: globalThis.DragEvent) => void;
  onDragEnd: () => void;
}

function DrawioView(props: ViewProps) {
  const { blockId, url, caption, editable, resolve, upload, onSaved, onSelect } = props;
  const { onDragStart, onDragEnd } = props;
  const drawioUrl = useDrawioUrl();
  const [src, setSrc] = useState<string | null>(null);
  // A diagram just inserted here opens the editor at once.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (editable && drawioUrl && justInserted.delete(blockId)) setOpen(true);
  }, [blockId, editable, drawioUrl]);
  useEffect(() => {
    let cancelled = false;
    if (url)
      void resolve(url).then(
        (resolved) => !cancelled && setSrc(resolved),
        () => {},
      );
    else setSrc(null);
    return () => {
      cancelled = true;
    };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pressing the diagram and dragging moves the block, exactly as the drag handle next to it
  // does. Listened to on the element itself: the editor would otherwise take the gesture first
  // (and copy the block instead of moving it).
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef({ onDragStart, onDragEnd });
  drag.current = { onDragStart, onDragEnd };
  useEffect(() => {
    const element = root.current;
    if (!element || !editable) return;
    const start = (event: globalThis.DragEvent) => {
      event.stopPropagation();
      drag.current.onDragStart(event);
      // Once dropped, the diagram has moved and its element is gone: the end of the drag never
      // reaches the page. The drop (or a drag ended elsewhere) closes it instead.
      const finish = () => {
        document.removeEventListener('drop', finish, true);
        document.removeEventListener('dragend', finish, true);
        setTimeout(() => drag.current.onDragEnd(), 0);
      };
      document.addEventListener('drop', finish, true);
      document.addEventListener('dragend', finish, true);
    };
    // The editor handles a press inside it as the start of a selection, which cancels the drag;
    // its own drag start would copy the current selection instead of moving the diagram.
    const press = (event: MouseEvent) => event.stopPropagation();
    element.addEventListener('mousedown', press);
    element.addEventListener('dragstart', start);
    return () => {
      element.removeEventListener('mousedown', press);
      element.removeEventListener('dragstart', start);
    };
  }, [editable]);

  const canEdit = editable && Boolean(drawioUrl);
  return (
    <div ref={root} className="novio-drawio" contentEditable={false} draggable={editable}>
      {src ? (
        <div
          role="button"
          tabIndex={canEdit ? 0 : -1}
          aria-disabled={!canEdit}
          className="novio-drawio-image"
          title={canEdit ? i18n.t('editor.drawioEdit') : undefined}
          onClick={() => editable && onSelect()}
          onDoubleClick={() => canEdit && setOpen(true)}
          onKeyDown={(event) => {
            if (canEdit && event.key === 'Enter') setOpen(true);
          }}
        >
          <img src={src} alt={caption || i18n.t('editor.drawio')} draggable={false} />
        </div>
      ) : (
        <button
          type="button"
          className="novio-drawio-empty"
          disabled={!canEdit}
          onClick={() => setOpen(true)}
        >
          <Shapes size={18} />
          {canEdit ? i18n.t('editor.drawioEmpty') : i18n.t('editor.drawio')}
        </button>
      )}
      {open &&
        drawioUrl &&
        createPortal(
          <DrawioEditor
            drawioUrl={drawioUrl}
            current={src}
            upload={upload}
            onSaved={onSaved}
            onClose={() => setOpen(false)}
          />,
          document.body,
        )}
    </div>
  );
}

interface EditorProps {
  drawioUrl: string;
  /** Signed address of the current PNG (diagram inside), null for a new diagram. */
  current: string | null;
  upload: (file: File) => Promise<string>;
  onSaved: (url: string, text: string) => void;
  onClose: () => void;
}

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('read'));
    reader.readAsDataURL(blob);
  });

/** draw.io in "embed" mode (JSON messages): load, save as PNG + diagram, exit. */
function DrawioEditor({ drawioUrl, current, upload, onSaved, onClose }: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const exitAfterSave = useRef(false);
  // draw.io announces itself once loaded; no word from it means it is unreachable or refused.
  const [ready, setReady] = useState(false);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setSilent(true), 20_000);
    return () => clearTimeout(timer);
  }, [ready]);
  const origin = new URL(drawioUrl).origin;
  const params = new URLSearchParams({
    embed: '1',
    proto: 'json',
    spin: '1',
    ui: 'atlas',
    libraries: '1',
    saveAndExit: '1',
    noExitBtn: '0',
    lang: i18n.language.startsWith('en') ? 'en' : 'fr',
  });
  const src = `${drawioUrl.replace(/\/+$/, '')}/?${params}`;

  const post = (message: object) =>
    frame.current?.contentWindow?.postMessage(JSON.stringify(message), origin);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // Only the draw.io frame of this editor talks here.
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      let message: { event?: string; exit?: boolean; data?: string; xml?: string };
      try {
        message = JSON.parse(String(event.data)) as typeof message;
      } catch {
        return;
      }
      switch (message.event) {
        case 'init':
          setReady(true);
          setSilent(false);
          if (!current) {
            post({ action: 'load', xml: '', autosave: 0 });
            break;
          }
          void fetch(current)
            .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
            .then(toDataUrl)
            .then((xmlpng) => post({ action: 'load', xmlpng, autosave: 0 }))
            .catch(() => {
              toast.error(i18n.t('editor.drawioLoadFailed'));
              post({ action: 'load', xml: '', autosave: 0 });
            });
          break;
        case 'save':
          exitAfterSave.current = Boolean(message.exit);
          post({ action: 'export', format: 'xmlpng', spinKey: 'saving' });
          break;
        case 'export':
          if (!message.data) break;
          void Promise.all([
            upload(
              new File([dataUrlBytes(message.data)], 'schema.drawio.png', { type: 'image/png' }),
            ),
            diagramText(message.xml ?? '').catch(() => ''),
          ])
            .then(([url, text]) => {
              onSaved(url, text);
              post({ action: 'status', modified: false });
              if (exitAfterSave.current) onClose();
            })
            .catch(() => toast.error(i18n.t('editor.drawioSaveFailed')));
          break;
        case 'exit':
          onClose();
          break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A diagram made elsewhere (.drawio file): opened in the editor, saved here as usual.
  const importFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void file.text().then((xml) => post({ action: 'load', xml, autosave: 0, modified: true }));
  };

  return (
    <div className="novio-drawio-editor" role="dialog" aria-label={i18n.t('editor.drawio')}>
      <div className="novio-drawio-bar">
        {silent && <p className="novio-drawio-silent">{i18n.t('editor.drawioUnreachable')}</p>}
        {ready && (
          <label className="novio-drawio-import">
            <Upload size={14} />
            {i18n.t('editor.drawioImport')}
            <input type="file" accept=".drawio,.xml,.dio" onChange={importFile} hidden />
          </label>
        )}
        {/* draw.io has its own "Exit" button; this one also works when draw.io does not load. */}
        <button type="button" className="novio-drawio-import" onClick={onClose}>
          <X size={14} />
          {i18n.t('common.close')}
        </button>
      </div>
      <iframe ref={frame} src={src} title={i18n.t('editor.drawio')} />
    </div>
  );
}
