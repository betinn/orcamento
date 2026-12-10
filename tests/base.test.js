import test from 'node:test';
import assert from 'node:assert/strict';
import { valorPorExtenso } from '../js/extenso.js';
import { brCode, crc16, chaveNormalizada } from '../js/pix.js';
import { qrcode } from '../js/qr.js';
import { brl, centavosDe, totais, codigo, quantidadeDe } from '../js/formato.js';

test('valor por extenso', () => {
  const casos = {
    1: 'um centavo', 100: 'um real', 150: 'um real e cinquenta centavos', 10000: 'cem reais',
    10100: 'cento e um reais', 100000: 'mil reais', 123456: 'mil duzentos e trinta e quatro reais e cinquenta e seis centavos',
    150000: 'mil e quinhentos reais', 200100: 'dois mil e um reais', 100000000: 'um milhão de reais',
    250000000: 'dois milhões e quinhentos mil reais', 2100: 'vinte e um reais', 99: 'noventa e nove centavos',
    110000: 'mil e cem reais', 112000: 'mil cento e vinte reais',
  };
  for (const [c, texto] of Object.entries(casos)) assert.equal(valorPorExtenso(Number(c)), texto);
});

test('formato', () => {
  assert.equal(brl(123456), 'R$ 1.234,56');
  assert.equal(centavosDe('1.234,56'), 123456);
  assert.equal(centavosDe('80'), 8000);
  assert.equal(quantidadeDe('1,5'), 1.5);
  assert.equal(codigo('ORC', 7), 'ORC-0007');
  assert.deepEqual(totais({ itens: [{ quantidade: 2, valor: 1050 }, { quantidade: 1.5, valor: 1000 }], desconto: 600 }),
    { subtotal: 3600, desconto: 600, total: 3000 });
});

test('crc16 do pix', () => {
  assert.equal(crc16('123456789'), '29B1');
  // exemplo do manual do BR Code do Banco Central
  const exemplo = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304';
  assert.equal(crc16(exemplo), '1D3D');
});

test('br code', () => {
  const codigoPix = brCode({ tipo: 'celular', chave: '(11) 91234-5678', nome: 'João da Silva Serviços Elétricos Ltda', cidade: 'São Paulo', centavos: 123456, identificador: 'ORC-0001' });
  assert.match(codigoPix, /^000201/);
  assert.ok(codigoPix.includes('0114+5511912345678'));
  assert.ok(codigoPix.includes('54071234.56'));
  assert.ok(codigoPix.includes('5925JOAO DA SILVA SERVICOS EL'));
  assert.ok(codigoPix.includes('6009SAO PAULO'));
  assert.ok(codigoPix.includes('0507ORC0001'));
  assert.equal(crc16(codigoPix.slice(0, -4)), codigoPix.slice(-4));
  assert.equal(brCode({ tipo: 'cpfcnpj', chave: '', nome: 'x', cidade: 'y', centavos: 100 }), '');
  assert.equal(chaveNormalizada('cpfcnpj', '123.456.789-09'), '12345678909');
  assert.equal(chaveNormalizada('email', ' Fulano@Exemplo.com '), 'fulano@exemplo.com');
  assert.equal(chaveNormalizada('celular', '123'), '');
});

test('qr code tem o tamanho da versão', () => {
  const q = qrcode('a'.repeat(150));
  assert.equal(q.tamanho, q.versao * 4 + 17);
  assert.equal(q.modulos.length, q.tamanho ** 2);
});
