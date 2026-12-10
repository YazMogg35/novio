import { describe, expect, it } from 'vitest';
import { drawioLabels } from './drawio';

describe('drawioLabels', () => {
  it('reads plain and formatted labels, once each', () => {
    const model = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="a" value="Serveur web" style="rounded=1" vertex="1" parent="1"/>
      <mxCell id="b" value="&lt;div&gt;&lt;b&gt;Base&lt;/b&gt; de&amp;nbsp;données&lt;/div&gt;" vertex="1"/>
      <mxCell id="c" value="SQL" edge="1" source="a" target="b"/>
      <UserObject label="Pare-feu &amp;amp; VPN" id="d"><mxCell vertex="1"/></UserObject>
      <mxCell id="e" value="Serveur web" vertex="1"/>
      <mxCell id="f" value="" vertex="1"/></root></mxGraphModel>`;
    expect(drawioLabels(model)).toEqual([
      'Serveur web',
      'Base de données',
      'SQL',
      'Pare-feu & VPN',
    ]);
  });
});
