import { describe, expect, it } from 'vitest';
import {
  ImportResolver,
  normalizePath,
  planImport,
  resolveRelative,
  stripNotionId,
  stripPropertyLines,
} from './import-plan';

const file = (path: string) => ({ path, data: new Uint8Array() });
const summary = (plan: ReturnType<typeof planImport>) =>
  plan.pages.map((p) => [
    p.title,
    p.parentKey ? plan.pages.find((x) => x.key === p.parentKey)!.title : null,
  ]);

describe('import plan', () => {
  it('rejects unsafe or irrelevant paths', () => {
    expect(normalizePath('../etc/passwd')).toBeNull();
    expect(normalizePath('vault/.obsidian/app.json')).toBeNull();
    expect(normalizePath('__MACOSX/a.md')).toBeNull();
    expect(normalizePath('./a\\b.md')).toBe('a/b.md');
  });

  it('understands Notion exports (ids, page + sub-page folder, wrapper folder)', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const plan = planImport([
      file(`Export-1234-abcd/Projets ${id}.md`),
      file(`Export-1234-abcd/Projets ${id}/Roadmap ${id}.md`),
      file(`Export-1234-abcd/Projets ${id}/schema.png`),
      file(`Export-1234-abcd/Tâches ${id}.csv`),
    ]);
    expect(stripNotionId(`Projets ${id}`)).toBe('Projets');
    expect(summary(plan)).toEqual([
      ['Projets', null],
      ['Tâches', null],
      ['Roadmap', 'Projets'],
    ]);
    expect([...plan.assets.keys()]).toEqual([`Projets ${id}/schema.png`]);
    expect(plan.pages.find((p) => p.title === 'Tâches')!.kind).toBe('database');
  });

  it('turns Obsidian folders into pages (or uses the folder note)', () => {
    const plan = planImport([
      file('Vault/Journal/2024-01-02.md'),
      file('Vault/Journal/2024-01-10.md'),
      file('Vault/Projets/Projets.md'),
      file('Vault/Projets/Novio.md'),
      file('Vault/Accueil.md'),
    ]);
    expect(summary(plan)).toEqual([
      ['Vault', null],
      ['Accueil', 'Vault'],
      ['Journal', 'Vault'],
      ['Projets', 'Vault'],
      ['2024-01-02', 'Journal'],
      ['2024-01-10', 'Journal'],
      ['Novio', 'Projets'],
    ]);
  });

  it('resolves relative links, wikilinks and attachments', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const plan = planImport([
      file(`Notes/Accueil ${id}.md`),
      file(`Notes/Accueil ${id}/Détails ${id}.md`),
      file('Notes/img/photo de vacances.png'),
    ]);
    const r = new ImportResolver(plan);
    const from = `Notes/Accueil ${id}.md`;
    expect(r.pageForLink(from, `Accueil%20${id}/D%C3%A9tails%20${id}.md`)).toBe(
      `Notes/Accueil ${id}/Détails ${id}.md`,
    );
    expect(r.pageForLink(from, 'https://example.com/x.md')).toBeNull();
    expect(r.pageForWikilink('Détails#Section')).toBe(`Notes/Accueil ${id}/Détails ${id}.md`);
    expect(r.assetFor(from, 'img/photo%20de%20vacances.png')).toBe(
      'Notes/img/photo de vacances.png',
    );
    expect(r.assetFor(`Notes/Accueil ${id}/Détails ${id}.md`, 'photo de vacances.png')).toBe(
      'Notes/img/photo de vacances.png',
    );
    expect(resolveRelative('a/b.md', '../c.md')).toBe('c.md');
  });
});

describe('databases', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it('turns a Notion CSV export into a database whose folder holds the rows', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const plan = planImport([
      { path: `Export-1/Wiki ${id}.md`, data: enc('# Wiki') },
      { path: `Export-1/Wiki ${id}/Tâches ${id}.csv`, data: enc('Name,Status\nA,Done') },
      {
        path: `Export-1/Wiki ${id}/Tâches ${id}_all.csv`,
        data: enc('Name,Status\nA,Done\nB,Todo'),
      },
      {
        path: `Export-1/Wiki ${id}/Tâches ${id}/A ${id}.md`,
        data: enc('# A\n\nStatus: Done\n\nTexte'),
      },
    ]);
    const db = plan.pages.find((p) => p.title === 'Tâches')!;
    expect(db.kind).toBe('database');
    expect(db.csvPath).toMatch(/_all\.csv$/);
    expect(plan.pages.find((p) => p.key === db.parentKey)!.title).toBe('Wiki');
    const row = plan.pages.find((p) => p.title === 'A')!;
    expect(row.kind).toBe('db_row');
    expect(row.parentKey).toBe(db.key);
    expect(plan.csv.size).toBe(1);
    expect(plan.skipped).toEqual([]);
  });

  it('merges a CSV with the page of the same name (Novio export)', () => {
    const plan = planImport([
      { path: 'Projets.md', data: enc('# Projets') },
      { path: 'Projets.csv', data: enc('Nom,Statut\nSite,En cours') },
      { path: 'Projets/Site.md', data: enc('# Site') },
    ]);
    expect(plan.pages).toHaveLength(2);
    expect(plan.pages[0]).toMatchObject({
      key: 'Projets.md',
      kind: 'database',
      csvPath: 'Projets.csv',
    });
    expect(plan.pages[1]).toMatchObject({
      key: 'Projets/Site.md',
      kind: 'db_row',
      parentKey: 'Projets.md',
    });
  });

  it('removes Notion property lines from row documents', () => {
    expect(
      stripPropertyLines('# A\n\nStatus: Done\nTags: x, y\n\nNote: libre', ['Status', 'Tags']),
    ).toBe('# A\n\n\nNote: libre');
    expect(stripPropertyLines('Texte: libre', ['Status'])).toBe('Texte: libre');
  });
});

describe('folders', () => {
  it('keeps empty directories as folders', () => {
    const plan = planImport([
      { path: 'Notes/', data: new Uint8Array() },
      { path: 'Notes/Vide/', data: new Uint8Array() },
      { path: 'Notes/Idée.md', data: new TextEncoder().encode('Texte') },
    ]);
    expect(plan.pages.map((p) => [p.title, p.markdownPath === null])).toEqual([
      ['Notes', true],
      ['Idée', false],
      ['Vide', true],
    ]);
  });
});
