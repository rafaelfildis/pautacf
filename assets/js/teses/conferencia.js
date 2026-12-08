/* PAUTA CF — Conferência dos processos da aba Demandas de massa no DJEN.
 *
 * Roda no navegador de quem usa o painel (o DJEN só responde a acessos do
 * Brasil). Para cada processo pendente da aba — aguardando sentença, ou
 * procedente com dano moral não identificado, ou com resultado "a conferir" —
 * consulta o DJEN pelo número, lê a sentença e o acórdão mais recentes e
 * mostra o que mudou. O resultado é baixado num arquivo JSON, que o
 * escritório envia para atualizar a aba
 * (scripts/processos/aplicar_conferencia_djen.mjs). Nada é publicado daqui.
 */

import { consultarDjen } from './pesquisa.js';
import {
  RESULTADOS_SENTENCA, RESULTADOS_RECURSO, classificarAcordao, classificarSentenca, normalizarTexto, pareceAcordao, pareceSentenca,
} from './sentenca.js';
import { seloDano } from './selo-dano.js';

const $ = (sel) => document.querySelector(sel);
const PAUSA_MS = 700;
const fmtReal = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const RESULTADO_ABA = { procedente: 'Procedente', parcial: 'Parcialmente procedente', improcedente: 'Improcedente', extinto: 'Extinto sem mérito', aguardando: 'Aguardando sentença' };
const EQUIVALE = { procedente: 'procedente', parcial: 'parcial', improcedente: 'improcedente', extinto: 'extinto', acordo: 'extinto' };

const estado = { controle: null, resultado: null };

function el(tag, attrs = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f != null) e.append(f instanceof Node ? f : String(f));
  return e;
}
const espera = (ms, sinal) => new Promise((ok, falha) => {
  const t = setTimeout(ok, ms);
  sinal?.addEventListener('abort', () => { clearTimeout(t); falha(new DOMException('Cancelada', 'AbortError')); }, { once: true });
});
const dataBr = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
const dataDe = (item) => String(item.data_disponibilizacao || item.datadisponibilizacao || '').slice(0, 10);
const linkSeguro = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);

/** Processos da aba que precisam de conferência. */
export function pendentes(processos, escopo = 'pendentes') {
  if (escopo === 'todos') return processos;
  return processos.filter((p) => p.r === 'aguardando'
    || (['procedente', 'parcial'].includes(p.r) && p.dm == null)
    || /a conferir|conferir/i.test(p.o || ''));
}

/** Procedências de toda a carteira (base geral) cujo dano moral ainda não foi conferido. */
export function procedenciasSemDano(registros) {
  return registros
    .filter((r) => ['procedente', 'parcial'].includes(r.resultado) && r.danoMoral == null && r.numero)
    .map((r) => ({ n: r.numero, uf: r.uf || '', m: r.municipio || r.unidade || '—', t: r.tese || '', r: r.resultado, dm: null, origem: 'base' }));
}

async function procedenciasDaBase() {
  const resp = await fetch('assets/data/processos-base.json', { cache: 'no-cache' });
  return procedenciasSemDano((await resp.json()).registros || []);
}

async function publicacoes(numero, sinal) {
  const digitos = numero.replace(/\D/g, '');
  const todas = [];
  for (let pagina = 1; pagina <= 3; pagina++) {
    const { itens } = await consultarDjen({ numeroProcesso: digitos, pagina: String(pagina), itensPorPagina: '100' }, sinal);
    todas.push(...itens);
    if (itens.length < 100) break;
    await espera(PAUSA_MS, sinal);
  }
  return todas;
}

/** Sentença e acórdão mais recentes do processo, já lidos. */
export function lerProcesso(itens) {
  const ordem = (a, b) => dataDe(b).localeCompare(dataDe(a));
  const turma = (i) => /turma recursal|recursal|gabinete|julgador/i.test(i.nomeOrgao || '');
  const sentencas = itens.filter((i) => pareceSentenca(i) && !turma(i)).sort(ordem);
  const acordaos = itens.filter((i) => pareceAcordao(i)
    || (turma(i) && /provimento|seguimento|desprovid|improvid/.test(normalizarTexto(i.texto)))).sort(ordem);
  let sentenca = null;
  for (const s of sentencas) {
    const c = classificarSentenca(s.texto);
    if (c.resultado === 'nao_classificado' && sentenca) continue;
    sentenca = {
      data: dataDe(s), orgao: s.nomeOrgao || '', tipo: s.tipoDocumento || '', resultado: c.resultado,
      danoMoral: c.danoMoral, valor: c.valorDanoMoral, trecho: c.trecho, link: linkSeguro(s.link),
    };
    if (c.resultado !== 'nao_classificado') break;
  }
  let acordao = null;
  for (const a of acordaos) {
    const c = classificarAcordao(a.texto);
    if (c.recurso === 'nao_classificado') continue;
    acordao = { data: dataDe(a), orgao: a.nomeOrgao || '', recurso: c.recurso, trecho: c.trecho, link: linkSeguro(a.link) };
    break;
  }
  return { sentenca, acordao, publicacoes: itens.length };
}

function novidade(p, l) {
  const notas = [];
  if (l.sentenca && l.sentenca.resultado !== 'nao_classificado') {
    const r = EQUIVALE[l.sentenca.resultado];
    if (r && r !== p.r) notas.push(`resultado: ${RESULTADO_ABA[p.r] || p.r} → ${RESULTADOS_SENTENCA[l.sentenca.resultado]}`);
    if (['procedente', 'parcial'].includes(l.sentenca.resultado) && l.sentenca.danoMoral != null && l.sentenca.danoMoral !== p.dm) {
      notas.push(`dano moral: ${l.sentenca.danoMoral ? `sim${l.sentenca.valor ? ` (${fmtReal.format(l.sentenca.valor)})` : ''}` : 'não'}`);
    }
  }
  if (l.acordao) notas.push(`acórdão de ${dataBr(l.acordao.data)}: ${RESULTADOS_RECURSO[l.acordao.recurso].toLowerCase()}`);
  return notas;
}

function celulaDano(s) {
  if (!s || !['procedente', 'parcial', 'improcedente'].includes(s.resultado)) return '—';
  if (s.resultado === 'improcedente' || s.danoMoral === false) return seloDano('nao', 'Não');
  if (s.danoMoral === true) return seloDano('sim', s.valor ? fmtReal.format(s.valor) : 'Sim');
  return seloDano('indef', 'Não identificado');
}

function renderizar(linhas) {
  const tabela = $('#cTabela');
  const mudaram = linhas.filter((l) => l.notas?.length).length;
  $('#cResumo').textContent = `${linhas.length} processo${linhas.length === 1 ? '' : 's'} conferido${linhas.length === 1 ? '' : 's'} · ${mudaram} com novidade`;
  tabela.replaceChildren(
    el('thead', {}, el('tr', {}, ['Processo', 'Na aba', 'Sentença no DJEN', 'Dano moral', 'Acórdão / Turma Recursal', 'Novidade'].map((c) => el('th', { scope: 'col' }, c)))),
    el('tbody', {}, linhas.map((l) => el('tr', { class: l.notas?.length ? 'linha--novidade' : null },
      el('td', {}, el('span', { class: 'decisao__orgao' }, `${l.m} — ${l.uf}`), el('span', { class: 'decisao__processo' }, l.n)),
      el('td', {}, RESULTADO_ABA[l.aba.r] || l.aba.r),
      el('td', {}, l.erro ? el('span', { class: 'erro-texto' }, l.erro)
        : l.sentenca ? el('details', { class: 'decisao__trecho' },
          el('summary', {}, `${RESULTADOS_SENTENCA[l.sentenca.resultado]} · ${dataBr(l.sentenca.data)}`),
          el('p', {}, l.sentenca.trecho || '—'),
          l.sentenca.link ? el('a', { class: 'link-discreto', href: l.sentenca.link, target: '_blank', rel: 'noopener noreferrer' }, 'Inteiro teor') : null)
          : l.publicacoes ? `Sem sentença (${l.publicacoes} publicaç${l.publicacoes === 1 ? 'ão' : 'ões'})` : 'Nenhuma publicação no DJEN'),
      el('td', {}, celulaDano(l.sentenca)),
      el('td', {}, l.acordao ? el('details', { class: 'decisao__trecho' },
        el('summary', {}, `${RESULTADOS_RECURSO[l.acordao.recurso]} · ${dataBr(l.acordao.data)}`),
        el('p', {}, l.acordao.trecho || '—'),
        l.acordao.link ? el('a', { class: 'link-discreto', href: l.acordao.link, target: '_blank', rel: 'noopener noreferrer' }, 'Inteiro teor') : null) : '—'),
      el('td', {}, l.notas?.length ? l.notas.join(' · ') : '—')))),
  );
}

async function conferir() {
  const status = $('#cStatus');
  $('#cProgresso').hidden = false;
  estado.controle?.abort();
  estado.controle = new AbortController();
  const { signal } = estado.controle;
  $('#btnConferir').disabled = true;
  $('#btnCancelarConferir').hidden = false;
  $('#btnBaixarConferencia').disabled = true;
  const linhas = [];
  try {
    const escopo = $('#cEscopo').value;
    const lista = escopo === 'dano_base' ? await procedenciasDaBase() : pendentes((await (await fetch('assets/data/demandas-massa.json', { cache: 'no-cache' })).json()).processos, escopo);
    status.textContent = `Conferindo ${lista.length} processos no DJEN…`;
    for (const [i, p] of lista.entries()) {
      const linha = { n: p.n, uf: p.uf, m: p.m, t: p.t, aba: { r: p.r, dm: p.dm ?? null }, ...(p.origem ? { origem: p.origem } : {}) };
      try {
        Object.assign(linha, lerProcesso(await publicacoes(p.n, signal)));
        linha.notas = novidade(p, linha);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        linha.erro = e.message;
        if (e.bloqueio) { linhas.push(linha); renderizar(linhas); status.textContent = `Conferência interrompida: ${e.message}`; break; }
      }
      linhas.push(linha);
      renderizar(linhas);
      $('#cBarra').style.width = `${Math.round((100 * (i + 1)) / lista.length)}%`;
      status.textContent = `Conferidos ${i + 1} de ${lista.length}…`;
      await espera(PAUSA_MS, signal);
    }
    if (!/interrompida/.test(status.textContent)) status.textContent = `Concluída: ${linhas.length} processos conferidos. Baixe o arquivo e envie para atualizar a aba.`;
  } catch (e) {
    status.textContent = e.name === 'AbortError' ? 'Conferência cancelada. Os resultados abaixo são parciais e podem ser baixados.' : `Erro: ${e.message}`;
  } finally {
    estado.resultado = { geradoEm: new Date().toISOString(), origem: 'Análise de teses · conferência no DJEN', itens: linhas };
    $('#btnConferir').disabled = false;
    $('#btnCancelarConferir').hidden = true;
    $('#btnBaixarConferencia').disabled = !linhas.length;
  }
}

function baixar() {
  if (!estado.resultado) return;
  const blob = new Blob([JSON.stringify(estado.resultado, null, 1)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `conferencia-djen-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
}

function ligar() {
  if (!$('#btnConferir')) return;
  $('#btnConferir').addEventListener('click', conferir);
  $('#btnCancelarConferir').addEventListener('click', () => estado.controle?.abort());
  $('#btnBaixarConferencia').addEventListener('click', baixar);
}

ligar();
