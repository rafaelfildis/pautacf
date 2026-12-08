/* PAUTA CF — Procedências com dano moral mês a mês, por tribunal.
 *
 * Funções puras (sem DOM), usadas pela Pesquisa nacional e pelos testes.
 * Conta as sentenças procedentes ou parcialmente procedentes com dano moral
 * pela data de disponibilização no DJEN.
 */

const NOMES_MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export const rotuloMes = (am) => `${NOMES_MES[Number(am.slice(5, 7)) - 1]}/${am.slice(0, 4)}`;

/** Meses (AAAA-MM) entre duas datas ISO, inclusive. */
export function mesesEntre(inicio, fim) {
  const lista = [];
  let [a, m] = inicio.slice(0, 7).split('-').map(Number);
  const [af, mf] = fim.slice(0, 7).split('-').map(Number);
  while (a < af || (a === af && m <= mf)) {
    lista.push(`${a}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; a += 1; }
  }
  return lista;
}

const procedente = (r) => r.resultado === 'procedente' || r.resultado === 'parcial';
const merito = (r) => procedente(r) || r.resultado === 'improcedente';

/**
 * @param lista registros da pesquisa ({tribunal, orgao, data, resultado, danoMoral, valor, acordao})
 * @param tribunais colunas, na ordem desejada
 * @param inicio, fim período da pesquisa (ISO)
 */
export function porMes(lista, tribunais, inicio, fim) {
  const meses = mesesEntre(inicio, fim);
  const vazio = () => ({ dm: 0, procedentes: 0, merito: 0, valores: [] });
  const linhas = meses.map((mes) => ({ mes, celulas: Object.fromEntries(tribunais.map((t) => [t, vazio()])), orgaos: new Map() }));
  const indice = new Map(linhas.map((l) => [l.mes, l]));
  const totais = Object.fromEntries(tribunais.map((t) => [t, { ...vazio(), liderancas: 0 }]));
  for (const r of lista) {
    if (r.acordao || !merito(r)) continue;
    const linha = indice.get(String(r.data || '').slice(0, 7));
    const c = linha?.celulas[r.tribunal];
    if (!c) continue;
    const t = totais[r.tribunal];
    for (const g of [c, t]) {
      g.merito += 1;
      if (procedente(r)) g.procedentes += 1;
      if (procedente(r) && r.danoMoral === true) { g.dm += 1; if (r.valor) g.valores.push(r.valor); }
    }
    if (procedente(r) && r.danoMoral === true) {
      const k = `${r.orgao}|${r.tribunal}`;
      linha.orgaos.set(k, (linha.orgaos.get(k) || 0) + 1);
    }
  }
  for (const l of linhas) {
    l.total = tribunais.reduce((s, t) => s + l.celulas[t].dm, 0);
    const max = Math.max(0, ...tribunais.map((t) => l.celulas[t].dm));
    l.lideres = max ? tribunais.filter((t) => l.celulas[t].dm === max) : [];
    for (const t of l.lideres) totais[t].liderancas += 1;
    const [orgao] = [...l.orgaos.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    l.orgaoLider = orgao ? { orgao: orgao[0].split('|')[0], tribunal: orgao[0].split('|')[1], dm: orgao[1] } : null;
    delete l.orgaos;
  }
  const ranking = [...tribunais].sort((a, b) => totais[b].dm - totais[a].dm || totais[b].liderancas - totais[a].liderancas);
  return { linhas, totais, ranking };
}
