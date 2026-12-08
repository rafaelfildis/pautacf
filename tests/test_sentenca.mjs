import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classificarSentenca, contemPalavras, pareceSentenca } from '../assets/js/teses/sentenca.js';

const r = (t) => classificarSentenca(t);

test('parcial com dano moral julgado improcedente (Juazeiro do Norte)', () => {
  const t = `Relatório dispensado. Requer indenização por danos morais no valor de R$ 10.000,00. Embora tenha sido reconhecida a inexigibilidade do débito, o pedido de indenização por danos morais deve ser julgado improcedente.
    Diante do exposto, JULGO PARCIALMENTE PROCEDENTES os pedidos formulados na inicial (art. 487, I, do CPC) para: a) DECLARAR a inexistência do débito sob a rubrica "tarifa de comunicação digital", sob pena de multa diária de R$ 300,00 (trezentos reais) até o limite de R$ 3.000,00; b) CONDENAR a parte requerida BANCO AGIBANK S.A a título de danos materiais, à restituição dos valores descontados, em dobro; c) Improcedência do pedido de danos morais pelas razões acima expostas. Sem custas e honorários.`;
  const s = r(t);
  assert.equal(s.resultado, 'parcial');
  assert.equal(s.danoMoral, false);
});

test('procedente com dano moral e valor', () => {
  const s = r(`Ante o exposto, JULGO PROCEDENTE o pedido para declarar inexistente o débito da tarifa de comunicação digital,
    condenar o réu à restituição em dobro de R$ 286,80 e ao pagamento de indenização por danos morais de R$ 3.000,00, corrigidos.`);
  assert.equal(s.resultado, 'procedente');
  assert.equal(s.danoMoral, true);
  assert.equal(s.valorDanoMoral, 3000);
});

test('parcial com dano moral fixado no valor de', () => {
  const s = r(`Isto posto, julgo parcialmente procedentes os pedidos para condenar o banco à repetição em dobro e fixar
    a indenização por dano moral no valor de R$ 5.000,00 (cinco mil reais).`);
  assert.equal(s.resultado, 'parcial');
  assert.equal(s.danoMoral, true);
  assert.equal(s.valorDanoMoral, 5000);
});

test('improcedente', () => {
  const s = r('Pelo exposto, JULGO IMPROCEDENTES os pedidos formulados na inicial, com resolução do mérito, nos termos do art. 487, I, do CPC.');
  assert.equal(s.resultado, 'improcedente');
  assert.equal(s.danoMoral, false);
});

test('procedente um pedido e improcedente outro = parcial', () => {
  const s = r('Ante o exposto, julgo procedente o pedido de restituição em dobro e improcedente o pedido de danos morais.');
  assert.equal(s.resultado, 'parcial');
  assert.equal(s.danoMoral, false);
});

test('extinção sem mérito', () => {
  const s = r('Diante do exposto, EXTINGO O PROCESSO SEM RESOLUÇÃO DO MÉRITO, com fundamento no art. 485, VIII, do CPC, homologando a desistência.');
  assert.equal(s.resultado, 'extinto');
  assert.equal(s.danoMoral, null);
});

test('acordo homologado', () => {
  const s = r('Isto posto, HOMOLOGO o acordo celebrado entre as partes para que surta seus efeitos e julgo extinto o processo com resolução do mérito (art. 487, III, b).');
  assert.equal(s.resultado, 'acordo');
});

test('projeto de juiz leigo homologado: vale o dispositivo do projeto', () => {
  const s = r(`PROJETO DE SENTENÇA. Ante o exposto, OPINO por JULGAR PROCEDENTE o pedido para condenar o réu ao pagamento de
    R$ 2.000,00 a título de danos morais. Homologo o projeto de sentença, nos termos do art. 40 da Lei 9.099/95.`);
  assert.equal(s.resultado, 'procedente');
  assert.equal(s.danoMoral, true);
  assert.equal(s.valorDanoMoral, 2000);
});

test('palavras-chave: todas as palavras ou a frase exata', () => {
  const t = 'Descontos sob a rubrica Tarifa Comunicação Digital na conta do autor';
  assert.ok(contemPalavras(t, 'tarifa comunicação digital'));
  assert.ok(contemPalavras(t, '"tarifa comunicacao digital"'));
  assert.ok(!contemPalavras(t, '"tarifa de comunicação digital"'));
  assert.ok(!contemPalavras(t, 'débito seguro'));
});

test('publicação de sentença identificada pelo tipo ou pelo dispositivo', () => {
  assert.ok(pareceSentenca({ tipoDocumento: 'Sentença', texto: '' }));
  assert.ok(pareceSentenca({ tipoDocumento: 'Intimação', texto: 'Ante o exposto, julgo improcedentes os pedidos.' }));
  assert.ok(!pareceSentenca({ tipoDocumento: 'Despacho', texto: 'Intime-se a parte autora.' }));
});

import { classificarAcordao } from '../assets/js/teses/sentenca.js';

test('acórdão que nega provimento (súmula de julgamento)', () => {
  const a = classificarAcordao('SÚMULA DE JULGAMENTO. RECURSO CONHECIDO E IMPROVIDO. Acordam os membros da Segunda Turma Recursal, por unanimidade, conhecer do recurso, negando-lhe provimento, mantendo a sentença.');
  assert.equal(a.recurso, 'negado');
});

test('decisão monocrática que nega seguimento', () => {
  const a = classificarAcordao('Ante o exposto, NEGO SEGUIMENTO AO RECURSO INOMINADO, nos termos do Enunciado 177/FONAJE, mantendo a sentença.');
  assert.equal(a.recurso, 'negado');
});

test('acórdão que dá provimento e que dá parcial provimento', () => {
  assert.equal(classificarAcordao('Acordam os juízes, por unanimidade, em conhecer do recurso e dar-lhe provimento para julgar procedente o pedido.').recurso, 'provido');
  assert.equal(classificarAcordao('Diante do exposto, CONHEÇO DO RECURSO e DOU-LHE PARCIAL PROVIMENTO para fixar danos morais de R$ 2.000,00.').recurso, 'parcial');
});

import { alternativas } from '../assets/js/teses/sentenca.js';
import { mesesEntre, porMes } from '../assets/js/teses/mensal.js';

test('várias teses separadas por vírgula: basta uma delas', () => {
  const q = 'TARIFA DE COMUNICAÇÃO DIGITAL, DEBITO SEGURO, AGI+, AGI PROTEGE';
  assert.deepEqual(alternativas(q), ['TARIFA DE COMUNICAÇÃO DIGITAL', 'DEBITO SEGURO', 'AGI+', 'AGI PROTEGE']);
  assert.ok(contemPalavras('descontos sob a rubrica Débito de Seguro', q));
  assert.ok(contemPalavras('Programa de Benefícios – Agi+', q));
  assert.ok(contemPalavras('serviço Agi Protege', q));
  assert.ok(!contemPalavras('Banco Agibank: tarifa de pacote de serviços', q));
});

test('procedências com dano moral mês a mês, com líder do mês', () => {
  assert.deepEqual(mesesEntre('2025-11-15', '2026-02-01'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  const r = (tribunal, data, resultado, danoMoral, orgao = 'JEC') => ({ tribunal, data, resultado, danoMoral, orgao, valor: danoMoral ? 3000 : null });
  const lista = [
    r('TJBA', '2026-01-10', 'procedente', true), r('TJBA', '2026-01-20', 'parcial', true, 'JEC 2'), r('TJES', '2026-01-05', 'parcial', true),
    r('TJES', '2026-02-03', 'procedente', true), r('TJBA', '2026-02-04', 'improcedente', false), r('TJCE', '2026-02-09', 'parcial', false),
    { ...r('TJBA', '2026-02-10', 'procedente', true), acordao: true },
  ];
  const { linhas, totais, ranking } = porMes(lista, ['TJBA', 'TJES', 'TJCE'], '2026-01-01', '2026-03-31');
  assert.equal(linhas.length, 3);
  assert.deepEqual(linhas[0].lideres, ['TJBA']);
  assert.equal(linhas[0].celulas.TJBA.dm, 2);
  assert.deepEqual(linhas[1].lideres, ['TJES']);
  assert.equal(linhas[1].celulas.TJBA.merito, 1);
  assert.deepEqual(linhas[2].lideres, []);
  assert.equal(totais.TJBA.dm, 2);
  assert.equal(totais.TJES.liderancas, 1);
  assert.equal(ranking[0], 'TJBA');
});
