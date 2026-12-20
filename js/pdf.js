// PDF mínimo de uma página com a imagem do documento (JPEG) ocupando a largura de uma folha A4.

const A4_LARGURA = 595.28;
const A4_ALTURA = 841.89;

export async function pdfDoCanvas(canvas, titulo) {
  const jpeg = new Uint8Array(await (await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92))).arrayBuffer());
  const alturaDaImagem = (A4_LARGURA * canvas.height) / canvas.width;
  const alturaDaPagina = Math.max(A4_ALTURA, alturaDaImagem);
  const n = (v) => v.toFixed(2);
  const conteudo = `q ${n(A4_LARGURA)} 0 0 ${n(alturaDaImagem)} 0 ${n(alturaDaPagina - alturaDaImagem)} cm /Im0 Do Q`;
  // O rodapé de divulgação, quando existe, também abre o site.
  const escala = A4_LARGURA / canvas.width;
  const [lx, ly, lw, lh] = (canvas.linkDoRodape || [0, 0, 0, 0]).map((v) => v * escala);
  const links = canvas.linkDoRodape
    ? ` /Annots [<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${n(lx)} ${n(alturaDaPagina - ly - lh)} ${n(lx + lw)} ${n(alturaDaPagina - ly)}]`
      + ' /A << /S /URI /URI (https://orcamento.rascunhos.app/) >> >>]'
    : '';
  const tituloSeguro = String(titulo).replace(/[^A-Za-z0-9 .-]/g, '');

  const texto = new TextEncoder();
  const partes = [];
  const posicoes = [];
  let tamanho = 0;
  const poe = (dado) => { const b = typeof dado === 'string' ? texto.encode(dado) : dado; partes.push(b); tamanho += b.length; };
  const objeto = (num, corpo, fluxo) => {
    posicoes[num] = tamanho;
    poe(`${num} 0 obj\n${corpo}\n`);
    if (fluxo) { poe('stream\n'); poe(fluxo); poe('\nendstream\n'); }
    poe('endobj\n');
  };

  poe('%PDF-1.4\n%âãÏÓ\n');
  objeto(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objeto(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objeto(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(A4_LARGURA)} ${n(alturaDaPagina)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R${links} >>`);
  objeto(4, `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  objeto(5, `<< /Length ${conteudo.length} >>`, conteudo);
  objeto(6, `<< /Title (${tituloSeguro}) /Producer (orcamento.rascunhos.app) >>`);

  const inicioDaTabela = tamanho;
  let tabela = 'xref\n0 7\n0000000000 65535 f \n';
  for (let i = 1; i <= 6; i++) tabela += String(posicoes[i]).padStart(10, '0') + ' 00000 n \n';
  poe(tabela + `trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${inicioDaTabela}\n%%EOF\n`);

  return new Blob(partes, { type: 'application/pdf' });
}
