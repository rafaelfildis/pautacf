/* Aplica à base a planilha de sentenças e acórdãos conferidos pelo escritório
 * (processos-agibank-sentenca-acordao.csv).
 *
 *   node scripts/processos/aplicar_planilha_decisoes.mjs <planilha.csv> [AAAA-MM-DD]
 *
 * A planilha é conferência humana: prevalece sobre o que já estava lançado.
 * - Aba Demandas de massa (assets/data/demandas-massa.json): resultado, dano
 *   moral e observação gerada (data da sentença, resultado, valor do dano
 *   moral, desfecho na Turma Recursal).
 * - Base geral (assets/data/processos-base.json): resultado conferido nos
 *   autos (fonteResultado "autos", que o gerar_base --herdar preserva) e dano moral.
 * Linhas com resultado "não identificado" não alteram nada.
 * Nunca se copia texto livre da planilha (autor, resultado, observação), que
 * pode conter nomes de partes: as observações são montadas aqui.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ARQ_MASSA = resolve(RAIZ, 'assets', 'data', 'demandas-massa.json');
const ARQ_BASE = resolve(RAIZ, 'assets', 'data', 'processos-base.json');

const [arquivo, dataPlanilha = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
if (!arquivo) {
  console.error('Uso: node scripts/processos/aplicar_planilha_decisoes.mjs <planilha.csv> [AAAA-MM-DD]');
  process.exit(1);
}

/** CSV (RFC 4180) com separador detectado na primeira linha. */
function lerCsv(texto) {
  const t = texto.replace(/^﻿/, '');
  const sep = (t.split('\n', 1)[0].match(/;/g) || []).length > (t.split('\n', 1)[0].match(/,/g) || []).length ? ';' : ',';
  const linhas = [];
  let linha = [];
  let campo = '';
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; } else if (c === '"') aspas = false; else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      if (linha.some((x) => x !== '')) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((x) => x !== '')) linhas.push(linha);
  const [cab, ...resto] = linhas;
  return resto.map((l) => Object.fromEntries(cab.map((k, i) => [k.trim(), (l[i] ?? '').trim()])));
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const real = (v) => `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const br = (iso) => iso.split('-').reverse().join('/');

const RESULTADO = {
  procedente: 'procedente', 'parcialmente procedente': 'parcial', improcedente: 'improcedente',
  'extinto sem merito': 'extinto', 'extinto com resolucao do merito (decadencia)': 'improcedente',
};
const NA_BASE = { procedente: 'procedente', parcial: 'parcial', improcedente: 'improcedente', extinto: 'sem_merito' };
const TXT = {
  procedente: 'julgou procedente o pedido', parcial: 'julgou parcialmente procedente o pedido',
  improcedente: 'julgou improcedente o pedido', extinto: 'extinguiu o processo sem resolução do mérito',
};
const FINAL = { procedente: 'procedente', parcial: 'parcialmente procedente', improcedente: 'improcedente', extinto: 'extinto sem mérito' };
const ROTULO = { procedente: 'procedente', parcial: 'parcial', improcedente: 'improcedente', extinto: 'extinto', aguardando: 'aguardando' };

function resultadoDe(l) {
  const c = norm(l.resultado_categoria);
  if (c === 'extinto com resolucao do merito (decadencia)') return { r: 'improcedente', decadencia: true };
  return RESULTADO[c] ? { r: RESULTADO[c] } : null;
}

function danoDe(l, r) {
  if (r === 'improcedente' || r === 'extinto') return { dm: false };
  const d = norm(l.dano_moral);
  if (d.startsWith('sim')) return { dm: true, valor: Number(String(l.valor_dano_moral).replace(',', '.')) || null };
  if (d.startsWith('nao') && !d.startsWith('nao identificado')) return { dm: false };
  return { dm: null };
}

const dataDe = (s) => (String(s).match(/\d{2}\/\d{2}\/\d{4}/) || [])[0];

/** Desfecho na Turma Recursal, só a partir de palavras-chave (nada é copiado). */
function recursoDe(l, dano) {
  const t = norm(`${l.tipo_decisao} ${l.decisao_recursal}`);
  if (!/turma|recurs|\bri\b|acordao/.test(t)) return null;
  const resumo = norm(`${l.resultado} ${l.decisao_recursal}`);
  const transito = (norm(l.decisao_recursal).match(/transito em julgado (?:em )?(\d{2}\/\d{2}\/\d{4})/) || [])[1];
  const reforma = /reformou|havia julgado/.test(resumo);
  let desfecho;
  if (/nao conhecido/.test(resumo)) desfecho = 'não conheceu do recurso';
  else if (dano.dm === true && /dano moral r\$/.test(resumo)) desfecho = 'reformou a sentença para fixar o dano moral';
  else if (/parcial provimento|reformou em parte/.test(resumo)) desfecho = 'deu parcial provimento ao recurso';
  else if (reforma) desfecho = 'reformou a sentença';
  else if (/improvido|desprovido|negou provimento|manteve/.test(resumo)) desfecho = 'negou provimento ao recurso';
  else desfecho = 'registrou o recurso, sem resultado identificado';
  return { data: dataDe(l.decisao_recursal), desfecho, transito, reforma };
}

function nota(l, r, dano, decadencia, anterior = '') {
  const dataSent = /^\d{2}\/\d{2}\/\d{4}$/.test(l.data_decisao) ? l.data_decisao : null;
  const dm = ['procedente', 'parcial'].includes(r)
    ? (dano.dm === true ? `, com dano moral${dano.valor ? ` de ${real(dano.valor)}` : ''}` : dano.dm === false ? ', sem dano moral' : '; dano moral a conferir')
    : '';
  const sentenca = /senten/.test(norm(l.tipo_decisao).split(';')[0]);
  let rec = recursoDe(l, dano);
  // Recurso sem desfecho na planilha, mas já resumido numa nota anterior: não repete.
  if (rec && /sem resultado/.test(rec.desfecho) && /Turma Recursal[^.]*(provimento|seguimento)/.test(anterior)) rec = null;
  const fim = rec?.transito ? ` Trânsito em julgado em ${rec.transito}.` : '';
  const quando = (d) => (d ? ` (${d})` : '');
  if (rec?.reforma) {
    return `Conferência de ${br(dataPlanilha)}: resultado final ${FINAL[r]}${dm}, depois que a Turma Recursal${quando(rec.data)} ${rec.desfecho}`
      + `${dataSent && sentenca ? `; sentença de ${dataSent}` : ''}.${fim}`;
  }
  const ato = `sentença${dataSent && sentenca ? ` de ${dataSent}` : ''}`;
  const base = `Conferência de ${br(dataPlanilha)}: ${ato} ${decadencia ? 'reconheceu a decadência (improcedência)' : TXT[r]}${dm}.`;
  return rec ? `${base} Turma Recursal${quando(rec.data)}: ${rec.desfecho}.${fim}` : base;
}

const linhas = lerCsv(readFileSync(arquivo, 'utf-8'));
const massa = JSON.parse(readFileSync(ARQ_MASSA, 'utf-8'));
const base = JSON.parse(readFileSync(ARQ_BASE, 'utf-8'));
const porMassa = new Map(massa.processos.map((p) => [p.n, p]));
const porBase = new Map(base.registros.map((r) => [r.numero, r]));

const log = { preenchidos: [], alterados: [], dano: [], base: [], semResultado: [], ausentes: [] };
const LIMPAR = /\s*(Sentença publicada em [^.;]*; resultado a conferir[^.]*\.|Decisão do juiz leigo [^.;]*; resultado a conferir[^.]*\.|PJe \(\d{2}\/\d{2}\/\d{4}\): sem sentença\.|Dano moral a conferir[^.]*\.|Conferência de \d{2}\/\d{2}\/\d{4}: (?:[^.]|\.(?=\d))*\.(?: Turma Recursal[^:]*: (?:[^.]|\.(?=\d))*\.)?(?: Trânsito em julgado em \d{2}\/\d{2}\/\d{4}\.)?)/g;

for (const l of linhas) {
  const n = l.numero_processo;
  const res = resultadoDe(l);
  if (!res) { log.semResultado.push(n); continue; }
  const { r, decadencia } = res;
  const dano = danoDe(l, r);
  // Dano moral "não identificado" na planilha não apaga o que já estava conferido
  // para o mesmo resultado (aba ou base).
  if (dano.dm === null) {
    const pm = porMassa.get(n);
    const pb = porBase.get(n);
    const conhecido = pm ? (pm.r === r ? pm.dm ?? null : null) : (pb?.resultado === NA_BASE[r] ? pb.danoMoral ?? null : null);
    if (conhecido !== null) {
      dano.dm = conhecido;
      const v = (pm?.o || '').match(/com dano moral de R\$ ([\d.]+,\d{2})/);
      if (conhecido && v) dano.valor = Number(v[1].replace(/\./g, '').replace(',', '.'));
    }
  }

  const p = porMassa.get(n);
  if (p) {
    const antes = { r: p.r, dm: p.dm ?? null };
    if (p.r !== r) {
      (p.r === 'aguardando' ? log.preenchidos : log.alterados)
        .push(`${n} ${p.m}/${p.uf}: ${ROTULO[p.r]}${antes.dm === true ? ' c/ DM' : ''} → ${ROTULO[r]}${dano.dm === true ? ' c/ DM' : ''}`);
      p.r = r;
      p.dm = dano.dm;
      delete p.ext;
    } else if (dano.dm !== null && dano.dm !== antes.dm) {
      if (['procedente', 'parcial'].includes(r)) log.dano.push(`${n} ${p.m}/${p.uf}: dano moral ${antes.dm == null ? 'a conferir' : antes.dm ? 'sim' : 'não'} → ${dano.dm ? 'sim' : 'não'}`);
      p.dm = dano.dm;
    }
    // Resultado ou dano moral mudou: as notas antigas ficariam contraditórias e
    // saem; fica só o aviso de tese a confirmar, se houver.
    const mudou = p.r !== antes.r || (p.dm ?? null) !== antes.dm;
    const resto = mudou
      ? ((p.o || '').match(/Tese não conferida na inicial[^.]*\.(?:[^.]*confirmar\.)?/) || [''])[0]
      : (p.o || '').replace(LIMPAR, ' ');
    p.o = `${nota(l, r, dano, decadencia, resto)} ${resto.replace(/\s+/g, ' ').trim()}`.trim();
  }

  const b = porBase.get(n);
  if (!b) { log.ausentes.push(n); continue; }
  const novo = NA_BASE[r];
  if (b.resultado !== novo || b.fonteResultado !== (p ? 'conferencia' : 'autos')) {
    if (b.resultado !== novo) log.base.push(`${n} ${b.municipio}: ${b.resultado} → ${novo}`);
    b.resultado = novo;
    b.fonteResultado = p ? 'conferencia' : 'autos';
  }
  if (b.situacao === 'em_andamento') b.situacao = 'sentenciado';
  if (!b.dataSentenca && /^\d{2}\/\d{2}\/\d{4}$/.test(l.data_decisao) && /senten/.test(norm(l.tipo_decisao))) {
    b.dataSentenca = l.data_decisao.split('/').reverse().join('-');
  }
  b.danoMoral = dano.dm;
  if (dano.dm === true && dano.valor) b.valorDanoMoral = dano.valor;
  else if (dano.dm !== true) delete b.valorDanoMoral;
}

massa.geradoEm = dataPlanilha;
if (!/conferência das sentenças e acórdãos/.test(massa.fonte)) massa.fonte += '; conferência das sentenças e acórdãos pelo escritório';
base.geradoEm = dataPlanilha;
if (!/conferência das sentenças e acórdãos/.test(base.fonte)) base.fonte += ' + conferência das sentenças e acórdãos pelo escritório';
writeFileSync(ARQ_MASSA, `${JSON.stringify(massa)}\n`);
writeFileSync(ARQ_BASE, `${JSON.stringify(base)}\n`);

const secao = (titulo, lista) => console.log(`${titulo} (${lista.length})${lista.length ? `:\n  ${lista.join('\n  ')}` : ''}`);
secao('Aba: aguardando → resultado', log.preenchidos);
secao('Aba: resultado corrigido pela planilha', log.alterados);
secao('Aba: dano moral corrigido', log.dano);
secao('Base geral: resultado alterado', log.base);
secao('Sem resultado identificado (nada alterado)', log.semResultado);
if (log.ausentes.length) secao('Fora da base', log.ausentes);
