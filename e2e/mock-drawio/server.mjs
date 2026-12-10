// Stand-in for the draw.io editor in the end-to-end tests (online draw.io refuses automated
// browsers). Speaks the "embed" protocol Novio uses: init, load, save, export, exit.
import { createServer } from 'node:http';

// A real PNG (8×8), what draw.io sends back: the picture with the diagram inside it.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQSzmBFTEMLQkAEihSgcW67YAAAAAASUVORK5CYII=';

const page = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>draw.io (test)</title></head>
<body>
<p>Éditeur draw.io de test</p>
<p>Chargé : <output id="loaded">rien</output></p>
<button id="add">Ajouter « Serveur web »</button>
<button id="save">Enregistrer et quitter</button>
<button id="exit">Quitter</button>
<script>
const labels = [];
const send = (message) => parent.postMessage(JSON.stringify(message), '*');
const model = () => '<mxfile><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/>' +
  labels.map((l, i) => '<mxCell id="c' + i + '" value="' + l + '" vertex="1"/>').join('') +
  '</root></mxGraphModel></diagram></mxfile>';
window.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.action === 'load') {
    document.getElementById('loaded').textContent = message.xmlpng
      ? 'image ' + message.xmlpng.length
      : message.xml ? 'fichier ' + (message.xml.match(/value="([^"]*)"/) || [])[1] : 'vide';
  }
  if (message.action === 'export')
    send({ event: 'export', format: 'xmlpng', data: ${JSON.stringify(PNG)}, xml: model() });
});
document.getElementById('add').onclick = () => labels.push('Serveur web');
document.getElementById('save').onclick = () => send({ event: 'save', exit: true, xml: model() });
document.getElementById('exit').onclick = () => send({ event: 'exit' });
send({ event: 'init' });
</script></body></html>`;

createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
}).listen(8080);
