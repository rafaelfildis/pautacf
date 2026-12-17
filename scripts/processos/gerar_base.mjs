/* Gera a base publicada do Painel de Processos a partir da exportação do Astrea.
 *
 *   node scripts/processos/gerar_base.mjs <Processos.xlsx> [--datajud data/saida/datajud.json]
 *        [--conferencia <Carteira_por_tribunal.xlsx>] [--herdar <processos-base.json anterior>]
 *        [--massa assets/data/demandas-massa.json] [--json-bruto <saida.json>]
 *
 * Usa exatamente o mesmo classificador da importação feita no navegador
 * (assets/js/processos/classificar.js) e grava assets/data/processos-base.json.
 * O repositório é público: vai para ele o número do processo (publicado por
 * decisão do escritório), mas nunca nome de cliente, CPF, texto de andamento,
 * valor da causa ou data exata.
 *
 * --conferencia lê a planilha da carteira organizada por tribunal (abas com
 * "Nº do processo", "Procedente/Improcedente", "Com Dano Moral / Sem Dano
 * Moral" e "Tese"). Dela vêm a tese refinada e o dano moral de cada processo;
 * o resultado só é substituído quando a linha foi conferida nos autos
 * (Observações iniciadas por "PJe (dd/mm/aaaa)", "eproc (...)" ou "Projudi (...)").
 *
 * --herdar reaproveita, pelo número do processo, o que a base anterior já tinha
 * de conferência: a tese refinada, o dano moral e o resultado conferido nos
 * autos. Serve para atualizar a base com uma exportação nova sem refazer a
 * conferência. Processo que já tinha resultado não volta a "pendente" só porque
 * a fonte desta rodada (DataJud) não trouxe o julgamento.
 *
 * --manter-ausentes (junto com --herdar) mantém na base, como estavam, os
 * processos da base anterior que não vieram na exportação. Use quando a
 * exportação do Astrea for parcial (por exemplo, só processos ativos), para que
 * arquivados e sentenciados não sumam do painel.
 *
 * --massa aplica por último a base da aba Demandas de massa (a mais recente
 * conferência das teses Tarifa de Comunicação Digital e Débito Seguro):
 * tese, resultado da sentença e dano moral.
 *
 * Também atualiza assets/data/origens-cnj.json, o dicionário público de
 * unidades de origem (J.TR.OOOO → município), aprendido dos processos em que a
 * comarca veio escrita por extenso. Ele permite localizar, em importações
 * futuras, processos cuja exportação não traz foro nem vara.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lerXlsx, lerXlsxAbas, lerCsv } from '../../assets/js/processos/xlsx.js';
import {
  classificarPlanilha, criarIndiceMunicipios, paraPublicacao, origensAprendidas, lerCnj, normalizar, TESES,
} from '../../assets/js/processos/classificar.js';
import { consolidarProcesso, aplicarHistorico } from '../../assets/js/processos/movimentos.js';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DADOS = resolve(RAIZ, 'assets', 'data');

const [arquivo, ...opcoes] = process.argv.slice(2);
if (!arquivo) {
  console.error('Uso: node scripts/processos/gerar_base.mjs <Processos.xlsx> [--datajud <datajud.json>] [--conferencia <carteira.xlsx>] [--json-bruto <saida.json>]');
  process.exit(1);
}

const linhas = arquivo.toLowerCase().endsWith('.csv')
  ? lerCsv(readFileSync(arquivo, 'utf-8'))
  : await lerXlsx(readFileSync(arquivo), async (b) => inflateRawSync(b));

const municipios = JSON.parse(readFileSync(resolve(DADOS, 'municipios.json'), 'utf-8'));
const indice = criarIndiceMunicipios(municipios);
const caminhoOrigens = resolve(DADOS, 'origens-cnj.json');
let origens = {};
try { origens = JSON.parse(readFileSync(caminhoOrigens, 'utf-8')).origens || {}; } catch { /* primeira execução */ }

// Registros do tipo "Caso" não são processos judiciais e ficam fora da base.
let registros = classificarPlanilha(linhas, indice, origens).filter((r) => r.tipo !== 'caso');

// Histórico oficial do CNJ (scripts/processos/sincronizar_datajud.mjs), quando houver.
const iDatajud = opcoes.indexOf('--datajud');
let datajudEm = null;
if (iDatajud >= 0 && opcoes[iDatajud + 1]) {
  const dj = JSON.parse(readFileSync(opcoes[iDatajud + 1], 'utf-8'));
  datajudEm = dj.geradoEm?.slice(0, 10) || null;
  const porIbge = new Map(municipios.municipios.map(([ibge, nome, uf, lat, lon]) => [ibge, { ibge, nome, uf, lat, lon }]));
  registros = registros.map((r) => {
    const p = dj.processos?.[r.numero];
    return p?.fontes?.length ? aplicarHistorico(r, consolidarProcesso(p.fontes), porIbge) : { ...r, datajud: false };
  });
}

// Planilha da carteira conferida (tese, dano moral e, se conferido nos autos, resultado).
const iConf = opcoes.indexOf('--conferencia');
let conferidos = 0;
if (iConf >= 0 && opcoes[iConf + 1]) {
  const abas = await lerXlsxAbas(readFileSync(opcoes[iConf + 1]), async (b) => inflateRawSync(b));
  const tesePorRotulo = new Map(Object.entries(TESES).map(([chave, rotulo]) => [normalizar(rotulo), chave]));
  const resultadoDe = (texto) => {
    const n = normalizar(texto);
    if (/^parcial/.test(n)) return 'parcial';
    if (/^improcedente/.test(n)) return 'improcedente';
    if (/^procedente/.test(n)) return 'procedente';
    if (/^extint\w* com/.test(n)) return 'improcedente'; // decadência, prescrição
    if (/^extint/.test(n)) return 'sem_merito';
    if (/^acordo/.test(n)) return 'acordo';
    if (/^sem senten/.test(n)) return 'pendente';
    return null;
  };
  const planilha = new Map();
  for (const aba of abas) {
    const iCab = aba.linhas.findIndex((l) => l.some((c) => /n[ºo°] do processo/i.test(String(c ?? ''))));
    if (iCab < 0) continue;
    const cab = aba.linhas[iCab].map((c) => normalizar(c));
    const col = (re) => cab.findIndex((c) => re.test(c));
    const C = {
      numero: col(/do processo/), resultado: col(/procedente/), dano: col(/dano moral/),
      tese: col(/^tese$|comunicacao digital/), obs: col(/observac/),
    };
    for (const l of aba.linhas.slice(iCab + 1)) {
      const cnj = lerCnj(String(l[C.numero] ?? ''));
      if (cnj) planilha.set(cnj.formatado, { resultado: l[C.resultado], dano: l[C.dano], tese: l[C.tese], obs: String(l[C.obs] ?? '') });
    }
  }
  const INVERTER = { procedente: 'improcedente', improcedente: 'procedente' };
  registros = registros.map((r) => {
    const p = planilha.get(r.numero);
    if (!p) return r;
    const novo = { ...r };
    const tese = tesePorRotulo.get(normalizar(String(p.tese || '').replace(/ e debito seguro$/i, '')));
    if (tese) novo.tese = tese;
    const dano = normalizar(p.dano);
    novo.danoMoral = /^com dano/.test(dano) ? true : /^sem dano/.test(dano) ? false : null;
    const nosAutos = /(^|\.\s)(PJe|eproc|Projudi|PJe\/eproc) \(\d{2}\/\d{2}\/\d{4}\)/.test(p.obs);
    const resultado = resultadoDe(p.resultado);
    // Acórdão já registrado no CNJ que reformou a sentença continua valendo.
    const reformada = r.fonteResultado === 'datajud' && ['provido', 'parcial'].includes(r.recurso);
    if (nosAutos && resultado && !reformada) {
      novo.resultado = r.clienteReu && INVERTER[resultado] ? INVERTER[resultado] : resultado;
      novo.fonteResultado = resultado === 'pendente' ? null : 'autos';
      if (resultado !== 'pendente' && novo.situacao === 'em_andamento') novo.situacao = 'sentenciado';
      conferidos += 1;
    }
    return novo;
  });
}

// Conferência herdada da base publicada anterior.
const iHerdar = opcoes.indexOf('--herdar');
let herdados = 0;
let preservados = 0;
let registrosAnteriores = [];
if (iHerdar >= 0 && opcoes[iHerdar + 1]) {
  registrosAnteriores = JSON.parse(readFileSync(opcoes[iHerdar + 1], 'utf-8')).registros;
  const anterior = new Map(registrosAnteriores.map((r) => [r.numero, r]));
  registros = registros.map((r) => {
    const a = anterior.get(r.numero);
    if (!a) return r;
    herdados += 1;
    const novo = { ...r, tese: a.tese || r.tese };
    if (a.danoMoral !== undefined) novo.danoMoral = a.danoMoral;
    const reformada = r.fonteResultado === 'datajud' && ['provido', 'parcial'].includes(r.recurso) && !a.recurso;
    if (a.fonteResultado === 'autos' && !reformada) {
      Object.assign(novo, { resultado: a.resultado, fonteResultado: 'autos' });
      if (novo.situacao === 'em_andamento' && a.resultado !== 'pendente') novo.situacao = 'sentenciado';
    } else if (novo.resultado === 'pendente' && a.resultado && a.resultado !== 'pendente') {
      // Sentença não "desaparece": se a fonte desta rodada não trouxe o julgamento
      // (DataJud incompleto ou fora do ar), fica o resultado já apurado.
      Object.assign(novo, { resultado: a.resultado, sentenca: novo.sentenca ?? a.sentenca, fonteResultado: a.fonteResultado });
      if (novo.recurso == null && a.recurso != null) novo.recurso = a.recurso;
      if (novo.situacao === 'em_andamento') novo.situacao = a.situacao === 'em_andamento' ? 'sentenciado' : a.situacao;
      preservados += 1;
    }
    return novo;
  });
}

// Base da aba Demandas de massa: a conferência mais recente das duas teses.
const iMassa = opcoes.indexOf('--massa');
let daMassa = 0;
let aplicarMassa = (r) => r;
if (iMassa >= 0 && opcoes[iMassa + 1]) {
  const massa = new Map(JSON.parse(readFileSync(opcoes[iMassa + 1], 'utf-8')).processos.map((p) => [p.n, p]));
  const TESE = { tcd: 'tarifa_comunicacao_digital', seguro: 'debito_seguro' };
  const RESULTADO = { procedente: 'procedente', parcial: 'parcial', improcedente: 'improcedente', extinto: 'sem_merito', acordo: 'acordo', aguardando: 'pendente' };
  aplicarMassa = (r) => {
    const p = massa.get(r.numero);
    if (!p) return r;
    daMassa += 1;
    const resultado = RESULTADO[p.r] || r.resultado;
    const novo = { ...r, tese: TESE[p.t] || r.tese, danoMoral: p.dm ?? null };
    if (resultado !== r.resultado) {
      Object.assign(novo, { resultado, fonteResultado: resultado === 'pendente' ? null : 'conferencia' });
      if (novo.situacao === 'em_andamento' && resultado !== 'pendente') novo.situacao = 'sentenciado';
    }
    return novo;
  };
  registros = registros.map(aplicarMassa);
}

// Processos da base anterior fora desta exportação (exportação parcial): seguem como estavam.
let mantidos = [];
if (opcoes.includes('--manter-ausentes')) {
  if (!registrosAnteriores.length) {
    console.error('--manter-ausentes exige --herdar <processos-base.json anterior>.');
    process.exit(1);
  }
  const exportados = new Set(registros.map((r) => r.numero));
  // A aba Demandas de massa vale também para eles (conferência mais recente).
  mantidos = registrosAnteriores.filter((r) => !exportados.has(r.numero)).map(aplicarMassa);
}

// Dicionário de origens: só entra o que veio do texto do foro/vara, sem conflito.
const aprendidas = { ...origens };
for (const [origem, r] of origensAprendidas(registros)) aprendidas[origem] ??= r.municipio;
const ordenadas = Object.fromEntries(Object.entries(aprendidas).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(caminhoOrigens, `${JSON.stringify({
  descricao: 'Unidade de origem do número CNJ (J.TR.OOOO) → município-sede. Dado público de organização judiciária.',
  origens: ordenadas,
}, null, 1)}\n`);

const datas = registros.map((r) => r.ultimoAndamento).filter(Boolean).sort();
const publicados = [...registros.map(paraPublicacao), ...mantidos].map((r, i) => ({ ...r, id: i + 1 }));
const base = {
  versao: 1,
  geradoEm: new Date().toISOString().slice(0, 10),
  referencia: datas.at(-1) || null,
  fonte: (datajudEm
    ? `Exportação de processos do Astrea + histórico do DataJud/CNJ (consultado em ${datajudEm})`
    : 'Exportação de processos do Astrea — sem nome de cliente')
    + (conferidos ? ` + conferência nos autos (${conferidos} processos)` : '')
    + (herdados ? ` + conferência herdada da base anterior (${herdados} processos)` : '')
    + (daMassa ? ` + Demandas de massa (${daMassa} processos)` : '')
    + (mantidos.length ? ` + ${mantidos.length} processos mantidos da base anterior (fora da exportação)` : ''),
  datajud: datajudEm,
  total: publicados.length,
  registros: publicados,
};
writeFileSync(resolve(DADOS, 'processos-base.json'), `${JSON.stringify(base)}\n`);

const iBruto = opcoes.indexOf('--json-bruto');
if (iBruto >= 0 && opcoes[iBruto + 1]) {
  writeFileSync(opcoes[iBruto + 1], JSON.stringify(registros, null, 1));
}

const semLocal = registros.filter((r) => !r.municipio);
const contagem = (campo) => Object.entries(registros.reduce((acc, r) => ({ ...acc, [r[campo]]: (acc[r[campo]] || 0) + 1 }), {}))
  .sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(' · ');
console.log(`${registros.length} processos classificados${conferidos ? ` · ${conferidos} com resultado conferido nos autos` : ''}.`);
if (herdados || daMassa) console.log(`Herdados da base anterior: ${herdados} · aplicados da aba Demandas de massa: ${daMassa}`);
if (preservados) console.log(`Resultado mantido da base anterior (fonte desta rodada sem o julgamento): ${preservados}`);
if (mantidos.length) console.log(`Mantidos da base anterior (fora da exportação): ${mantidos.length} · total publicado: ${publicados.length}`);
console.log(`Tese — ${contagem('tese')}`);
console.log(`Dano moral — ${contagem('danoMoral')}`);
console.log(`Resultado — ${contagem('resultado')}`);
console.log(`UF — ${contagem('uf')}`);
console.log(`Sem município (${semLocal.length}): ${semLocal.map((r) => `${r.uf}/${r.unidade}`).join(', ')}`);
