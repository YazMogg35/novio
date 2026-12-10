import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { diagramText } from './drawio-text';

const model = (...labels: string[]) =>
  `<mxGraphModel><root>${labels.map((l, i) => `<mxCell id="${i}" value="${l}" vertex="1"/>`).join('')}</root></mxGraphModel>`;
/** How draw.io stores a compressed page: URI-encoded, deflated, in base64. */
const compressed = (xml: string) =>
  deflateRawSync(Buffer.from(encodeURIComponent(xml))).toString('base64');

describe('diagramText', () => {
  it('reads every page, plain or compressed, once per text', async () => {
    const file = `<mxfile host="test">
      <diagram id="p1" name="Réseau">${model('Serveur web', 'Base de données')}</diagram>
      <diagram id="p2" name="Flux">${compressed(model('Pare-feu', 'Serveur web'))}</diagram>
    </mxfile>`;
    expect(await diagramText(file)).toBe('Serveur web\nBase de données\nPare-feu');
  });

  it('gives nothing for something that is not a diagram', async () => {
    expect(await diagramText('<diagram id="x">%%% pas du base64 %%%</diagram>')).toBe('');
    expect(await diagramText('')).toBe('');
  });
});
