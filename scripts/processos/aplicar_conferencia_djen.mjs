/* Aplica à aba Demandas de massa o arquivo gerado pelo botão "Conferir no DJEN"
 * da página Análise de teses.
 *
 *   node scripts/processos/aplicar_conferencia_djen.mjs <conferencia-djen-AAAA-MM-DD.json>
 *
 * Regras (conservadoras: a leitura automática não apaga conferência humana):
 * - Processo "aguardando": recebe o resultado da sentença lida no DJEN.
 * - Procedência com dano moral não identificado: recebe o dano moral lido.
 * - Resultado já lançado e diferente do DJEN: não é alterado; vai para a lista
 *   de divergências impressa no final, para revisão.
 * - Acórdão de Turma Recursal: resumido em Observações (sem mudar o resultado).
 * Nas Observações entra só texto gerado aqui (data, resultado, valor), nunca o
 * trecho da publicação, que pode conter nomes de partes.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ARQ = resolve(RAIZ, 'assets', 'data', 'demandas-massa.json');

const arquivo = process.argv[2];
if (!arquivo) {
  console.error('Uso: node scripts/processos/aplicar_conferencia_djen.mjs <conferencia-djen.json>');
  process.exit(1);
}

const conferencia = JSON.parse(readFileSync(arquivo, 'utf-8'));
const base = JSON.parse(readFileSync(ARQ, 'utf-8'));
const porNumero = new Map(base.processos.map((p) => [p.n, p]));

const br = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const real = (v) => `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const RES = { procedente: 'procedente', parcial: 'parcial', improcedente: 'improcedente', extinto: 'extinto', acordo: 'extinto' };
const TXT = {
  procedente: 'julgou procedente o pedido', parcial: 'julgou parcialmente procedente o pedido', improcedente: 'julgou improcedente o pedido',
  extinto: 'extinguiu o processo sem resolução do mérito', acordo: 'homologou acordo',
};
const REC = { provido: 'deu provimento ao recurso', parcial: 'deu parcial provimento ao recurso', negado: 'negou provimento ao recurso', nao_conhecido: 'não conheceu do recurso' };

const log = { resultado: [], dano: [], acordao: [], divergencia: [], semNada: 0, ausentes: [] };
for (const item of conferencia.itens || []) {
  const p = porNumero.get(item.n);
  if (!p) { log.ausentes.push(item.n); continue; }
  const s = item.sentenca;
  const notas = [];
  if (s && RES[s.resultado]) {
    const novo = RES[s.resultado];
    if (p.r === 'aguardando') {
      p.r = novo;
      if (s.resultado === 'acordo') p.ext = 'acordo homologado';
      p.dm = novo === 'improcedente' ? false : ['procedente', 'parcial'].includes(novo) ? (s.danoMoral ?? null) : false;
      log.resultado.push(`${p.n} ${p.m}/${p.uf}: aguardando → ${novo}${p.dm === true ? ' com dano moral' : ''}`);
    } else if (novo !== p.r) {
      log.divergencia.push(`${p.n} ${p.m}/${p.uf}: aba ${p.r} × DJEN ${s.resultado} (${br(s.data)})`);
    } else if (['procedente', 'parcial'].includes(p.r) && p.dm == null && s.danoMoral != null) {
      p.dm = s.danoMoral;
      log.dano.push(`${p.n} ${p.m}/${p.uf}: dano moral ${s.danoMoral ? 'sim' : 'não'}`);
    }
    if (p.r === novo) {
      // Dano moral não lido no texto do DJEN: vale o que a aba já tem conferido.
      const danoMoral = s.danoMoral ?? p.dm ?? null;
      const dm = ['procedente', 'parcial'].includes(novo)
        ? (danoMoral === true ? `, com dano moral${s.valor ? ` de ${real(s.valor)}` : ''}` : danoMoral === false ? ', sem dano moral' : '; dano moral a conferir')
        : '';
      notas.push(`DJEN: sentença publicada em ${br(s.data)} ${TXT[s.resultado]}${dm}.`);
    }
  }
  const a = item.acordao;
  if (a && REC[a.recurso]) {
    notas.push(`DJEN: decisão da Turma Recursal publicada em ${br(a.data)} ${REC[a.recurso]}.`);
    log.acordao.push(`${p.n} ${p.m}/${p.uf}: ${a.recurso} (${br(a.data)})`);
  }
  // Avisos de pendência que a conferência resolveu.
  if (p.r !== 'aguardando') {
    p.o = (p.o || '').replace(/(Sentença publicada em [^.;]*; resultado a conferir[^.]*\.|Decisão do juiz leigo [^.;]*; resultado a conferir[^.]*\.|PJe \(\d{2}\/\d{2}\/\d{4}\): sem sentença\.)\s*/g, '').trim();
  }
  if (p.dm != null) p.o = (p.o || '').replace(/\s*Dano moral a conferir[^.]*\./g, '').trim();
  const novas = notas.filter((nt) => !(p.o || '').includes(nt.slice(0, 40)));
  if (novas.length) p.o = `${novas.join(' ')} ${p.o || ''}`.trim();
  else if (!notas.length) log.semNada += 1;
}

base.geradoEm = new Date().toISOString().slice(0, 10);
if (!/conferência no DJEN/.test(base.fonte)) base.fonte += '; conferência no DJEN pela página Análise de teses';
writeFileSync(ARQ, `${JSON.stringify(base)}\n`);

const secao = (titulo, lista) => console.log(`${titulo} (${lista.length})${lista.length ? `:\n  ${lista.join('\n  ')}` : ''}`);
secao('Resultados preenchidos', log.resultado);
secao('Dano moral preenchido', log.dano);
secao('Acórdãos resumidos', log.acordao);
secao('Divergências para revisão (não alteradas)', log.divergencia);
console.log(`Sem sentença nem acórdão novo: ${log.semNada}${log.ausentes.length ? ` · fora da aba: ${log.ausentes.join(', ')}` : ''}`);
